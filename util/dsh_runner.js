/**
 * dsh_runner.js — DeepSeek Harness(dsh) 服务器进程管理器
 *
 * 运行时解析顺序:
 *   1. 打包后:   <resources>/vendor/runtime.json  (内置 Node + dsh)
 *   2. 开发模式: <项目根>/vendor/runtime.json      (内置 Node + dsh)
 *   3. 回退:     系统 node + npx @deepseek-ai/dsh
 *
 * 职责:
 *   - 启动 / 停止 / 重启 dsh web 服务
 *   - 健康检查(轮询本地端口)
 *   - 捕获 stdout/stderr 日志并回调
 *   - 维护环形日志缓冲, 供界面拉取历史
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const http = require('http');
const { spawn, execSync } = require('child_process');
const MyLog = require('./my_log');
const { MyDate } = require('./my_util');

const APP_ROOT = path.resolve(__dirname, '..');

class DshRunner {

    constructor() {
        this.reset();
        this.buffered_logs = [];     // 环形日志: {time, stream, line}
        this.log_max = 2000;
        this.onLog = null;           // 回调(logLine)
        this.onStatus = null;        // 回调(status)
    }

    reset() {
        this.proc = null;
        this.state = 'stopped';      // stopped | starting | running | error | stopping
        this.port = 0;
        this.authUrl = '';           // dsh web 启动时打印的带 token 认证地址(浏览器会话认证)
        this.pid = 0;
        this.startTime = 0;
        this.healthTimer = null;
        this.healthTotal = 0;
        this.exitCode = null;
        this.errorMsg = '';
        this.curExe = null;
        this.curNode = null;
        this.httpLog = false;        // 后台 HTTP 请求日志过滤开关
    }

    // ============================================================ 路径解析
    /**
     * 解析运行时: 返回 { node, dshCli, dshVersion, source, nodeDir }
     * source: 'bundled' | 'npx'
     */
    ResolveRuntime() {
        // 1) 打包后的 resources/vendor
        if (process.resourcesPath) {
            const p = path.join(process.resourcesPath, 'vendor');
            const rt = this.ReadRuntimeJson(p);
            if (rt) return this.BuildBundle(rt, p);
        }
        // 2) 开发模式: 项目根/vendor
        const devVendor = path.join(APP_ROOT, 'vendor');
        const rtDev = this.ReadRuntimeJson(devVendor);
        if (rtDev) return this.BuildBundle(rtDev, devVendor);

        // 3) 回退: 系统 node + npx
        const nodeBin = this.FindSystemNode();
        if (!nodeBin) return null;
        return {
            node: nodeBin,
            dshCli: null,          // 通过 npx 调用
            dshVersion: 'npx(latest)',
            source: 'npx',
            nodeDir: path.dirname(nodeBin),
            dshArgs: ['npx', '--yes', '@deepseek-ai/dsh'],
        };
    }

    ReadRuntimeJson(vendorDir) {
        try {
            const rt = JSON.parse(fs.readFileSync(path.join(vendorDir, 'runtime.json'), 'utf8'));
            return { rt, vendorDir };
        } catch (e) { return null; }
    }

    BuildBundle({ rt, vendorDir }) {
        const nodeDir = path.join(vendorDir, 'node');
        const node = path.join(nodeDir, rt.node.bin);
        const dshDir = path.join(vendorDir, 'dsh');
        const dshCli = path.join(dshDir, rt.dsh.cli);
        if (!fs.existsSync(node) || !fs.existsSync(dshCli)) return null;
        // 读取内置 node 版本(用于界面展示)
        let nodeVersion = '';
        try {
            const meta = JSON.parse(fs.readFileSync(path.join(nodeDir, 'node.meta.json'), 'utf8'));
            nodeVersion = meta.nodeVersion || '';
        } catch (e) { /* 忽略 */ }
        return {
            node, nodeDir,
            nodeVersion,
            dshCli,
            dshVersion: rt.dsh.version,
            source: 'bundled',
            dshArgs: [dshCli],
        };
    }

    FindSystemNode() {
        const candidates = ['node', 'nodejs'];
        for (const c of candidates) {
            try {
                const r = execSync(`${c} -v`, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 });
                if (r) return c;
            } catch (e) { /* 继续 */ }
        }
        return null;
    }

    // ============================================================ 状态
    GetStatus() {
        return {
            state: this.state,
            port: this.port,
            // 优先返回 dsh web 打印的带 token 认证地址(浏览器会话认证);
            // 尚未捕获到该地址时回退到裸地址(兼容旧版本 dsh 无认证)。
            url: this.state === 'running' ? (this.authUrl || `http://127.0.0.1:${this.port}`) : '',
            pid: this.pid,
            startTime: this.startTime,
            exitCode: this.exitCode,
            error: this.errorMsg,
            runtime: this.lastRuntime ? {
                source: this.lastRuntime.source,
                node: this.lastRuntime.node,
                dshCli: this.lastRuntime.dshCli,
                dshVersion: this.lastRuntime.dshVersion,
            } : null,
        };
    }

    EmitStatus() {
        if (this.onStatus) this.onStatus(this.GetStatus());
    }

    PushLog(stream, line) {
        const entry = { time: MyDate.Now(), stream, line };
        this.buffered_logs.push(entry);
        if (this.buffered_logs.length > this.log_max) this.buffered_logs.shift();
        if (this.onLog) this.onLog(entry);
    }

    GetLogs() { return this.buffered_logs.slice(); }

    ClearLogs() { this.buffered_logs = []; }

    // ============================================================ 启动
    /**
     * 启动 dsh web 服务
     * @param {object} opts { port, cwd, healthTimeoutMs }
     */
    async Start(opts = {}) {
        if (this.state === 'starting' || this.state === 'running') {
            MyLog.Warn('dsh 已在运行中, 忽略重复启动');
            return this.GetStatus();
        }

        const port = opts.port || 3080;
        const cwd = opts.cwd || (os.homedir());
        const healthTimeout = opts.healthTimeoutMs || 180000;

        // 端口占用预检查
        const portFree = await this.CheckPortFree(port);
        if (!portFree) {
            this.state = 'error';
            this.errorMsg = `端口 ${port} 已被占用, 请更换端口或关闭占用程序`;
            this.EmitStatus();
            return this.GetStatus();
        }

        const runtime = this.ResolveRuntime();
        if (!runtime) {
            this.state = 'error';
            this.errorMsg = '未找到可用的 Node.js 运行时: 请先运行 npm run setup 生成内置运行时, 或安装 Node.js';
            this.EmitStatus();
            return this.GetStatus();
        }
        this.lastRuntime = runtime;

        if (!fs.existsSync(cwd)) {
            // 工作目录不存在时自动创建(默认工作目录为应用 var 目录)
            try {
                fs.mkdirSync(cwd, { recursive: true });
                MyLog.Warn(`工作目录不存在, 已自动创建: ${cwd}`);
            } catch (e) {
                MyLog.Warn(`工作目录创建失败, 回退到用户主目录: ${cwd} (${e.message})`);
                cwd = os.homedir();
            }
        }

        this.reset();
        this.port = port;
        this.state = 'starting';
        this.startTime = Date.now();
        this.curExe = runtime.source === 'bundled' ? runtime.node : runtime.node;
        this.curNode = runtime.node;

        // 构造启动参数: node <dshCli> web --no-open --port <port>
        // dsh 的 web 是 --profile web 的别名, --port 属于 web 应用的参数
        // --no-open: 桌面客户端内嵌 webview 展示 UI, 不再弹外部默认浏览器
        const args = [];
        if (runtime.source === 'bundled') {
            args.push(runtime.dshCli, 'web', '--no-open', '--port', String(port));
        } else {
            args.push(...runtime.dshArgs, 'web', '--no-open', '--port', String(port));
        }

        MyLog.Info(`启动 dsh: ${runtime.node} ${args.join(' ')}`);
        this.PushLog('sys', `启动命令: ${runtime.node} ${args.join(' ')}`);
        this.PushLog('sys', `工作目录: ${cwd}`);
        this.PushLog('sys', `dsh 版本: ${runtime.dshVersion} (${runtime.source})`);

        // 环境变量: 将内置 node 目录置于 PATH 最前, 使 dsh 的子进程也使用内置 node
        const env = { ...process.env };
        env.PATH = runtime.nodeDir + path.delimiter + (env.PATH || '');
        // 显式去掉 Electron 注入的变量, 避免干扰 node 子进程
        delete env.ELECTRON_RUN_AS_NODE;
        // 记录后台 HTTP 请求: 仅启用 undici(HTTP 客户端) 调试,
        // 避免 http/https 同时捕获服务端 socket 通信噪音
        env.NODE_DEBUG = [env.NODE_DEBUG, 'undici'].filter(Boolean).join(',');
        this.httpLog = true;
        this.PushLog('sys', '后台 HTTP 请求日志已开启 (NODE_DEBUG=undici)');

        try {
            this.proc = spawn(runtime.node, args, {
                cwd,
                env,
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true,
                shell: false,
            });
        } catch (e) {
            this.state = 'error';
            this.errorMsg = '启动进程失败: ' + e.message;
            MyLog.Error(this.errorMsg);
            this.EmitStatus();
            return this.GetStatus();
        }

        this.pid = this.proc.pid;

        this.proc.stdout.on('data', (d) => this.OnProcOutput('stdout', d));
        this.proc.stderr.on('data', (d) => this.OnProcOutput('stderr', d));
        this.proc.on('error', (e) => {
            this.errorMsg = '进程错误: ' + e.message;
            MyLog.Error(this.errorMsg);
            this.PushLog('sys', this.errorMsg);
        });
        this.proc.on('exit', (code, signal) => {
            MyLog.Info(`dsh 进程退出: code=${code} signal=${signal}`);
            this.PushLog('sys', `进程退出: code=${code} signal=${signal}`);
            this.exitCode = code;
            if (this.proc === null) {
                // 已被 KillNow 主动清理(应用退出场景), 不改变状态
                this.StopHealthCheck();
                return;
            }
            if (this.state !== 'stopping') {
                // 非主动停止: 标记异常退出
                this.state = 'error';
                this.errorMsg = `dsh 进程已退出 (code=${code})`;
            } else {
                this.state = 'stopped';
            }
            this.proc = null;
            this.StopHealthCheck();
            this.EmitStatus();
        });

        this.EmitStatus();

        // 健康检查
        this.healthTotal = healthTimeout;
        this.HealthCheckLoop(0);
        return this.GetStatus();
    }

    // 从 dsh web 启动输出中捕捉带 token 的认证地址(dsh ≥0.1.7 浏览器会话认证):
    //  dsh web: http://127.0.0.1:<port>/?token=<launchToken>
    // 该地址用于 Web UI 首次鉴权(签发持久 cookie), 之后普通访问即可。
    MaybeCaptureAuthUrl(line) {
        const m = line.match(/dsh web:\s*(https?:\/\/\S+)/);
        if (m && m[1] !== this.authUrl) {
            this.authUrl = m[1];
            MyLog.Info(`捕获 dsh web 认证地址: ${this.authUrl}`);
            this.EmitStatus();
        }
    }

    OnProcOutput(stream, data) {
        const text = data.toString('utf8').replace(/\r/g, '');
        const lines = text.split('\n');
        for (const raw of lines) {
            const line = raw.trimEnd();
            if (!line) continue;
            this.MaybeCaptureAuthUrl(line);
            if (this.httpLog) {
                const out = this.FormatHttpLog(line);
                if (out === null) continue;   // undici 噪音行(连接/尾帧等)丢弃
                this.PushLog(stream, out);
            } else {
                this.PushLog(stream, line);
            }
        }
    }

    // 将 undici 调试日志格式化为简洁的请求/响应记录; 非 undici 日志原样返回, 噪音返回 null
    FormatHttpLog(line) {
        const m = line.match(/^UNDICI \d+: (.+)$/);
        if (!m) return line;
        const msg = m[1];
        // 请求: "sending request to GET https://..."
        let r = msg.match(/^sending request to (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (.+)$/);
        if (r) return `→ ${r[1]} ${r[2]}`;
        // 响应: "received response to GET https://... - HTTP 503"
        r = msg.match(/^received response to (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (.+?) - HTTP (\d+)$/);
        if (r) return `← ${r[3]} ${r[1]} ${r[2]}`;
        return null;
    }

    // ============================================================ 健康检查
    HealthCheckLoop(elapsed) {
        if (!this.proc || (this.state !== 'starting' && this.state !== 'running')) return;

        this.CheckHttp(this.port).then((ok) => {
            if (!this.proc) return;
            if (ok) {
                if (this.state !== 'running') {
                    this.state = 'running';
                    this.errorMsg = '';
                    this.PushLog('sys', `Web UI 已就绪: http://127.0.0.1:${this.port}`);
                    MyLog.Info(`dsh Web UI 已就绪: http://127.0.0.1:${this.port}`);
                }
                this.EmitStatus();
                // 服务运行后仍周期性检查, 以便及时发现端口关闭
                this.healthTimer = setTimeout(() => this.HealthCheckLoop(elapsed + 500), 3000);
                return;
            }
            if (elapsed >= this.healthTotal) {
                // 超时仍未就绪
                if (this.state === 'starting') {
                    this.state = 'error';
                    this.errorMsg = `等待 Web UI 就绪超时(${Math.round(this.healthTotal / 1000)}秒), 请查看日志`;
                    MyLog.Error(this.errorMsg);
                    this.EmitStatus();
                }
                return;
            }
            if (this.state === 'running') {
                // 曾经运行, 现在探测失败 → 可能已挂
                this.state = 'starting';
                this.PushLog('sys', '端口探测失败, 等待服务恢复 ...');
                this.EmitStatus();
            }
            this.healthTimer = setTimeout(() => this.HealthCheckLoop(elapsed + 500), 500);
        });
    }

    CheckHttp(port) {
        return new Promise((resolve) => {
            const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 3000 }, (res) => {
                res.resume();
                resolve(true);   // 任意响应都说明服务已监听
            });
            req.on('timeout', () => { req.destroy(); resolve(false); });
            req.on('error', () => resolve(false));
        });
    }

    CheckPortFree(port) {
        return new Promise((resolve) => {
            const srv = net.createServer();
            srv.once('error', () => resolve(false));
            srv.listen(port, '127.0.0.1', () => { srv.close(() => resolve(true)); });
        });
    }

    StopHealthCheck() {
        if (this.healthTimer) { clearTimeout(this.healthTimer); this.healthTimer = null; }
    }

    // ============================================================ 停止 / 重启
    Stop() {
        return new Promise((resolve) => {
            if (!this.proc) {
                this.StopHealthCheck();
                this.state = 'stopped';
                this.EmitStatus();
                resolve(this.GetStatus());
                return;
            }

            this.state = 'stopping';
            this.EmitStatus();
            const proc = this.proc;
            const pid = this.pid;
            MyLog.Info(`停止 dsh 进程 (pid=${pid})`);

            let settled = false;
            const finish = (forced) => {
                if (settled) return;
                settled = true;
                clearTimeout(killTimer);
                clearTimeout(hardTimer);
                this.proc = null;
                this.StopHealthCheck();
                this.state = 'stopped';
                if (forced) MyLog.Warn(`dsh 进程未确认退出, 已强制清理 (pid=${pid})`);
                this.EmitStatus();
                resolve(this.GetStatus());
            };

            proc.once('exit', () => finish(false));

            // 8 秒后仍未退出 → 强杀; 12 秒后仍未确认 → 强制收尾(避免界面永久无响应)
            const killTimer = setTimeout(() => this.ForceKill(proc), 8000);
            const hardTimer = setTimeout(() => finish(true), 12000);

            if (process.platform === 'win32') {
                // 1) taskkill 结束整个进程树(内置 node 的孙子进程可能占用端口)
                this.KillTree(pid);
                // 2) 同时确保直接子进程被终止(不依赖外部命令)
                try { proc.kill(); } catch (e) { /* 忽略 */ }
            } else {
                // 直接向子进程发 SIGTERM; 并清理其子进程, 避免残留占用端口
                try { proc.kill('SIGTERM'); } catch (e) { this.ForceKill(proc); }
                try { spawn('pkill', ['-TERM', '-P', String(pid)], { stdio: 'ignore' }); } catch (e) { /* 忽略 */ }
            }
        });
    }

    // Windows: 结束整个进程树(taskkill, 优先绝对路径)
    KillTree(pid) {
        const taskkill = process.env.SystemRoot
            ? path.join(process.env.SystemRoot, 'System32', 'taskkill.exe')
            : 'taskkill';
        try {
            spawn(taskkill, ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        } catch (e) { /* 忽略 */ }
    }

    ForceKill(proc) {
        try {
            if (process.platform === 'win32') {
                this.KillTree(proc.pid);
                try { proc.kill(); } catch (e) { /* 忽略 */ }
            } else {
                try { proc.kill('SIGKILL'); } catch (e) { /* 忽略 */ }
                try { spawn('pkill', ['-KILL', '-P', String(proc.pid)], { stdio: 'ignore' }); } catch (e) { /* 忽略 */ }
            }
        } catch (e) { /* 忽略 */ }
    }

    /**
     * 立即强杀当前进程(用于应用退出时同步清理, 避免孤儿进程)
     */
    KillNow() {
        if (this.proc) {
            const pid = this.pid;
            this.ForceKill(this.proc);
            this.proc = null;
            // 兜底: 清理可能残留的进程树
            if (process.platform === 'win32' && pid) this.KillTree(pid);
        }
        this.StopHealthCheck();
        this.state = 'stopped';
    }

    async Restart(opts = {}) {
        await this.Stop();
        return await this.Start(opts);
    }

    /**
     * 读取 dsh 版本(安装目录 package.json)
     */
    GetDshVersion() {
        const rt = this.ResolveRuntime();
        if (!rt || rt.source !== 'bundled') return rt ? rt.dshVersion : null;
        try {
            const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(rt.dshCli), '..', 'package.json'), 'utf8'));
            return pkg.version;
        } catch (e) {
            return rt.dshVersion;
        }
    }
}

module.exports = DshRunner;
