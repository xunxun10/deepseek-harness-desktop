// deepseek-harness-desktop 主进程
// 前后台通信约定:
//   - 前台 -> 后台: ipcRenderer.send('send-to-bgsys', {type, data})
//   - 后台 -> 前台: webContents.send('send-to-web', {type, data})

const { app, BrowserWindow, Menu, ipcMain, shell, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');
const MyConf = require('./util/my_conf');
const MyLog = require('./util/my_log');
const DshRunner = require('./util/dsh_runner');
const { MyDate } = require('./util/my_util');

const is_mac = process.platform === 'darwin';
const is_windows = process.platform === 'win32';

// ============================================================ 全局状态
var G_MAIN_WINDOW = null;
var G_INIT_DONE = false;        // 初始化是否完成
var G_PENDING_MSGS = [];        // 初始化完成前暂存的消息
var G_CREATING_WINDOW = false;  // 正在创建主窗口(用于兜底拦截意外窗口)
var g_cmd_proc = null;          // 正在执行的 dsh 命令进程(自定义命令)

var g_conf = null;
var g_runner = new DshRunner();
var g_var_dir = '';             // 应用 var 目录(默认工作目录)
var g_sys_params = {
    local_data_dir: '',          // 应用数据目录(用户配置)
    config_file_name: 'sys.conf',
    log_file_base: '',
    default_port: 3080,
    default_cwd: '',
};

// 解析应用 var 目录(便携式布局: 应用旁 var/):
//   - 开发模式:   <项目根>/var
//   - 打包便携版: <可执行文件目录>/var
//   - 便携版若解压目录只读(Program Files / AppImage 挂载点等): 回退到用户数据目录的 var
// 说明: 用 app.getAppPath() 是否指向 app.asar 判断打包状态, 比 app.isPackaged 更可靠
// (直接以 electron.exe 启动时 isPackaged 表现不一致)
function ResolveVarDir() {
    const appPath = app.getAppPath();
    const packaged = appPath.toLowerCase().endsWith(path.sep + 'app.asar');
    const base = packaged ? path.dirname(process.execPath) : path.resolve(__dirname);
    let dir = path.join(base, 'var');
    try {
        fs.mkdirSync(dir, { recursive: true });
        const probe = path.join(dir, '.write-probe');
        fs.writeFileSync(probe, '1');
        fs.rmSync(probe, { force: true });
        return dir;
    } catch (e) {
        MyLog.Warn(`应用目录不可写(${dir}), 工作目录回退到用户数据目录: ${e.message}`);
        dir = path.join(app.getPath('userData'), 'var');
        fs.mkdirSync(dir, { recursive: true });
        return dir;
    }
}

// ============================================================ 配置
function LoadConfig() {
    // 配置键均位于 server 节点下。
    // 说明: cwd 仅后台使用 —— 默认工作目录始终取实时计算的 var 目录,
    // 界面不展示也不修改(避免与 dsh Web UI 的 workspace 混淆)。
    const saved = g_conf.GetRoot().server || {};
    return {
        port: saved.port || g_sys_params.default_port,
        cwd: saved.cwd || g_sys_params.default_cwd,
        autoStart: saved.autoStart !== false,   // 默认 true
        healthTimeoutMs: saved.healthTimeoutMs || 180000,
        compactMode: !!saved.compactMode,       // 极简模式(持久化, 不随服务重启)
        perfRender: saved.perfRender || 'auto', // 长会话渲染优化: auto/full/safe/off
        arch: process.arch,                     // 只读运行时信息, 供前端判断默认策略(不持久化)
    };
}

function SaveConfig(cfg) {
    g_conf.Set('port', Number(cfg.port) || g_sys_params.default_port, 'server');
    // cwd 等于默认(var 目录)时清空存储, 保证默认值随应用位置动态计算
    const new_cwd = (cfg.cwd && cfg.cwd !== g_sys_params.default_cwd) ? cfg.cwd : '';
    g_conf.Set('cwd', new_cwd, 'server');
    g_conf.Set('autoStart', !!cfg.autoStart, 'server');
    g_conf.Set('healthTimeoutMs', Number(cfg.healthTimeoutMs) || 180000, 'server');
    // 长会话渲染优化: 白名单校验; 未传时保留原值(兼容旧前端)
    if (cfg.perfRender !== undefined) {
        const perf_render = ['auto', 'full', 'safe', 'off'].includes(cfg.perfRender) ? cfg.perfRender : 'auto';
        g_conf.Set('perfRender', perf_render, 'server');
    }
}

// ============================================================ 菜单
function OpenDshHome() {
    // dsh 配置/凭证目录: 默认 ~/.dsh, 可用 DSH_HOME 覆盖(见 README)
    const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    if (fs.existsSync(dshHome)) {
        shell.openPath(dshHome).catch((e) => SendErrorToWeb('打开 DSH 配置目录失败: ' + e.message));
    } else {
        SendInfoToWeb('DSH 配置目录不存在: ' + dshHome + ' (首次运行 dsh 后自动生成)');
    }
}

function CreateMenu() {
    return Menu.buildFromTemplate([
        {
            label: '服务',
            submenu: [
                { label: '启动 dsh 服务', click: () => CallWeb('menu-start-server') },
                { label: '停止 dsh 服务', click: () => CallWeb('menu-stop-server') },
                { label: '重启 dsh 服务', click: () => CallWeb('menu-restart-server') },
                { type: 'separator' },
                { label: '在浏览器中打开 Web UI', click: () => CallWeb('menu-open-browser') },
                { label: '刷新 Web UI 页面', click: () => CallWeb('menu-reload-webview') },
            ]
        },
        {
            label: '数据',
            submenu: [
                { label: '打开 DSH 配置目录', click: () => OpenDshHome() },
                { label: '打开配置目录', click: () => shell.openPath(g_sys_params.local_data_dir) },
            ]
        },
        {
            label: '帮助',
            submenu: [
                { label: '使用说明', click: () => CallWeb('open-help', pathToFileURL(path.join(__dirname, 'help/help.html')).href) },
                { label: '关于', click: () => CallWeb('modal-to-web', GetAboutText()) },
            ]
        },
        {
            label: '开发工具',
            submenu: [
                { label: '打开 DevTools', click: () => G_MAIN_WINDOW && G_MAIN_WINDOW.webContents.openDevTools() },
            ]
        },
    ]);
}

// ============================================================ dsh Web UI 终端交互
// 右侧终端基于 xterm.js, 页面主世界经 preload-webview.js 暴露的桥接调用以下
// IPC 读写剪贴板(复制/粘贴快捷键、选中即复制与自绘右键菜单均复用)。
function HandleTerminalClipboardWrite(event, text) {
    if (typeof text === 'string') clipboard.writeText(text);
}

function HandleTerminalClipboardRead(event) {
    event.returnValue = clipboard.readText();
}

// ============================================================ 初始化
async function Init() {
    g_sys_params.local_data_dir = path.join(app.getPath('userData'), 'dsh-desktop.local');
    g_sys_params.log_file_base = path.join(g_sys_params.local_data_dir, 'logs', 'dsh-desktop');

    MyLog.Init(g_sys_params.log_file_base, !app.isPackaged);

    // 工作目录默认: 应用目录下 var/(不可写时回退用户数据目录)
    g_var_dir = ResolveVarDir();
    g_sys_params.default_cwd = g_var_dir;

    g_conf = new MyConf(path.join(g_sys_params.local_data_dir, g_sys_params.config_file_name), {
        server: { port: 3080, cwd: g_var_dir, autoStart: true, healthTimeoutMs: 180000, perfRender: 'auto' }
    });

    // 迁移旧默认工作目录: 历史版本把默认值(用户主目录)或开发产物路径写入了配置,
    // 统一清除, 改由实时计算的 var 目录作为默认
    try {
        const saved_cwd = g_conf.Get('cwd', 'server');
        if (saved_cwd && (saved_cwd === os.homedir() ||
            String(saved_cwd).split(/[\\/]/).includes('node_modules'))) {
            g_conf.Set('cwd', '', 'server');
            MyLog.Info('旧工作目录默认值已清除, 改用应用 var 目录');
        }
    } catch (e) {
        MyLog.Warn('工作目录默认值迁移异常: ' + e.message);
    }

    // 连接 runner 事件 -> 前台
    g_runner.onLog = (entry) => SendToWeb('server-log', entry);
    g_runner.onStatus = (status) => SendToWeb('server-status', status);

    // 自动启动
    const cfg = LoadConfig();
    MyLog.Info(`配置加载完成: port=${cfg.port} autoStart=${cfg.autoStart}`);

    G_INIT_DONE = true;
    for (let pending of G_PENDING_MSGS) {
        HandleWebMsg(pending.event, pending.msg);
    }
    G_PENDING_MSGS = [];

    if (cfg.autoStart) {
        MyLog.Info('自动启动 dsh 服务 ...');
        await StartServer();
    } else {
        SendToWeb('server-status', g_runner.GetStatus());
    }
}

async function StartServer(force_cfg = null) {
    const cfg = force_cfg || LoadConfig();
    MyLog.Info(`启动 dsh 服务: port=${cfg.port} cwd=${cfg.cwd} httpLog=true`);
    return await g_runner.Start({
        port: cfg.port,
        cwd: cfg.cwd,
        healthTimeoutMs: cfg.healthTimeoutMs,
        httpLog: true,
    });
}

// ============================================================ 窗口
const createWindow = async () => {
    let icon_path = path.join(__dirname, 'res/img/dsh-desktop.png');
    if (is_windows) {
        icon_path = path.join(__dirname, 'res/img/dsh-desktop.ico');
    }

    G_CREATING_WINDOW = true;   // 标记正在创建主窗口, 兜底拦截逻辑据此放行
    G_MAIN_WINDOW = new BrowserWindow({
        width: 1280,
        height: 860,
        minWidth: 940,
        minHeight: 620,
        icon: icon_path,
        title: 'DeepSeek Harness Desktop ' + require('./package.json').version,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,       // 安全: 渲染进程禁用 Node
            contextIsolation: true,       // 安全: 预加载脚本与页面上下文隔离
            sandbox: true,                // 安全: 渲染进程沙箱化
            webSecurity: true,            // 安全: 启用同源策略
            webviewTag: true,             // 用于嵌入 dsh Web UI
        }
    });
    G_CREATING_WINDOW = false;

    G_MAIN_WINDOW.loadFile('index.html');

    // 保持窗口标题携带版本号(忽略页面自身 title)
    G_MAIN_WINDOW.on('page-title-updated', (e) => {
        e.preventDefault();
        G_MAIN_WINDOW.setTitle('DeepSeek Harness Desktop ' + require('./package.json').version);
    });

    G_MAIN_WINDOW.on('closed', () => { G_MAIN_WINDOW = null; });

    await Init();
    Menu.setApplicationMenu(CreateMenu());
    // 启动时按已持久化的极简模式状态同步菜单显隐(此时应用菜单已就绪)
    if (LoadConfig().compactMode) ApplyCompactMenu(true);
};

// ============================================================ 极简模式
// 极简模式下隐藏应用菜单栏, 恢复完整界面时重新显示
function ApplyCompactMenu(enabled) {
    if (!G_MAIN_WINDOW || G_MAIN_WINDOW.isDestroyed()) return;
    G_MAIN_WINDOW.setAutoHideMenuBar(!!enabled);
    G_MAIN_WINDOW.setMenuBarVisibility(!enabled);
}

// 保存极简模式状态到配置文件, 并同步菜单显隐(重启后通过配置恢复)
function SetCompactMode(enabled) {
    g_conf.Set('compactMode', !!enabled, 'server');
    ApplyCompactMenu(enabled);
}

// ============================================================ 发送消息给前台
function SendToWeb(name, data) {
    if (G_MAIN_WINDOW && !G_MAIN_WINDOW.isDestroyed()) {
        G_MAIN_WINDOW.webContents.send(name, data);
    }
}

function CallWeb(type, data = null) {
    if (G_MAIN_WINDOW && !G_MAIN_WINDOW.isDestroyed()) {
        SendToWeb('send-to-web', { type, data });
    }
}

function SendErrorToWeb(err_msg) {
    MyLog.Error(err_msg);
    SendToWeb('error-on-bg', err_msg);
}

function SendInfoToWeb(msg) {
    CallWeb('info-on-bg', msg);
}

// ============================================================ 处理前台消息
function HandleWebMsg(event, msg) {
    if (!G_INIT_DONE) {
        G_PENDING_MSGS.push({ event, msg });
        return;
    }
    let value = msg.data;

    MyLog.Debug('handle from web: ' + msg.type);

    try {
        var ProcessWebCall = {
            // ---- 服务器控制 ----
            "start-server": async function (v) {
                SendToWeb('server-status', await StartServer());
            },
            "stop-server": async function (v) {
                SendToWeb('server-status', await g_runner.Stop());
            },
            "restart-server": async function (v) {
                SendInfoToWeb('正在重启 dsh 服务 ...');
                try {
                    const st = await g_runner.Restart({
                        port: LoadConfig().port,
                        cwd: LoadConfig().cwd,
                        healthTimeoutMs: LoadConfig().healthTimeoutMs,
                    });
                    SendToWeb('server-status', st);
                    // 重启后 Restart 返回的是 starting(健康检查在后台进行), 需等待最终状态
                    if (st.state === 'running') {
                        FinishRestart(st);
                        return;
                    }
                    if (st.state === 'error') {
                        SendErrorToWeb('重启未就绪: ' + (st.error || st.state));
                        return;
                    }
                    // starting: 提示"重启中", 等待 running / error
                    SendInfoToWeb('重启中, 等待 Web UI 就绪 ...');
                    const final = await WaitRestartReady(60000);
                    SendToWeb('server-status', final);
                    FinishRestart(final);
                } catch (e) {
                    MyLog.Error('重启异常: ' + e.message);
                    SendErrorToWeb('重启异常: ' + e.message);
                    SendToWeb('server-status', g_runner.GetStatus());
                }
            },
            "get-server-status": function (v) {
                SendToWeb('server-status', g_runner.GetStatus());
            },
            "get-server-logs": function (v) {
                SendToWeb('server-logs', g_runner.GetLogs());
            },
            "clear-server-logs": function (v) {
                g_runner.ClearLogs();
                SendInfoToWeb('日志已清空');
            },

            // ---- 自定义命令 ----
            "run-dsh-command": function (v) { RunDshCommand(v); },
            "stop-dsh-command": function (v) {
                KillCmdProc();
                CallWeb('dsh-cmd-done', { code: null, stopped: true });
            },

            // ---- 配置 ----
            "get-config": function (v) {
                CallWeb('config-loaded', LoadConfig());
                CallWeb('runtime-info', GetRuntimeInfo());
            },
            "set-config": function (v) {
                const prev_perf = LoadConfig().perfRender;
                SaveConfig(v);
                if (v && v.perfRender !== undefined && v.perfRender !== prev_perf) {
                    SendInfoToWeb('配置已保存(渲染优化已切换, 立即生效; 端口/超时需重启服务)');
                } else {
                    SendInfoToWeb('配置已保存, 重启服务后生效');
                }
                CallWeb('config-loaded', LoadConfig());
            },
            // ---- 极简模式 ----
            "set-compact-mode": function (v) { SetCompactMode(v); },
            "apply-compact-menu": function (v) { ApplyCompactMenu(v); },
            // ---- 其他 ----
            // 前台诊断日志(长会话渲染优化等)转到主进程日志, 便于在终端查看
            "renderer-log": function (v) { MyLog.Info('renderer: ' + String(v == null ? '' : v)); },
            "open-in-browser": function (v) {
                const st = g_runner.GetStatus();
                if (st.state === 'running') {
                    shell.openExternal(st.url);
                } else {
                    SendInfoToWeb('服务未运行, 无法在浏览器打开');
                }
            },
            "open-external": function (v) {
                const url = String(v || '').trim();
                if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
            },
            "reload-webview": function (v) {
                CallWeb('do-reload-webview');
            },
            "close-app": function (v) {
                app.quit();
            },
        };
        ProcessWebCall[msg.type](value);
    } catch (error) {
        SendErrorToWeb(error.message);
    }
}

// ============================================================ 自定义 dsh 命令
// 解析命令参数字符串(支持双引号/单引号包裹含空格的参数)
function ParseCmdArgs(str) {
    const args = [];
    const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let m;
    while ((m = re.exec(str)) !== null) {
        args.push(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]));
    }
    return args;
}

// 执行自定义 dsh 命令: 用内置运行时调用 dsh CLI, 输出流式回传界面
function RunDshCommand(v) {
    const argsStr = (v && v.args) ? String(v.args).trim() : '';
    if (!argsStr) {
        SendErrorToWeb('请输入要执行的 dsh 命令参数');
        return;
    }
    if (g_cmd_proc) {
        SendErrorToWeb('已有命令正在执行, 请先停止');
        return;
    }
    const runtime = g_runner.ResolveRuntime();
    if (!runtime) {
        SendErrorToWeb('未找到可用的 Node.js 运行时, 请先运行 npm run setup');
        return;
    }

    const args = ParseCmdArgs(argsStr);
    const cfg = LoadConfig();
    const cwd = fs.existsSync(cfg.cwd) ? cfg.cwd : os.homedir();
    const env = { ...process.env };
    env.PATH = runtime.nodeDir + path.delimiter + (env.PATH || '');
    delete env.ELECTRON_RUN_AS_NODE;

    const full = [...runtime.dshArgs, ...args];
    MyLog.Info(`执行 dsh 命令: ${runtime.node} ${full.join(' ')}`);
    CallWeb('dsh-cmd-log', { stream: 'sys', line: `$ ${runtime.node} ${full.join(' ')}` });

    let proc;
    try {
        proc = spawn(runtime.node, full, {
            cwd, env,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            shell: false,
        });
    } catch (e) {
        CallWeb('dsh-cmd-log', { stream: 'sys', line: '启动进程失败: ' + e.message });
        CallWeb('dsh-cmd-done', { code: -1, stopped: false });
        return;
    }
    g_cmd_proc = proc;

    proc.stdout.on('data', (d) => OnCmdOutput('stdout', d));
    proc.stderr.on('data', (d) => OnCmdOutput('stderr', d));
    proc.on('error', (e) => {
        CallWeb('dsh-cmd-log', { stream: 'sys', line: '进程错误: ' + e.message });
    });
    proc.on('exit', (code, signal) => {
        if (g_cmd_proc === proc) g_cmd_proc = null;
        CallWeb('dsh-cmd-done', { code, signal, stopped: false });
    });
}

function OnCmdOutput(stream, data) {
    const text = data.toString('utf8').replace(/\r/g, '');
    for (const raw of text.split('\n')) {
        const line = raw.trimEnd();
        if (line) CallWeb('dsh-cmd-log', { stream, line });
    }
}

// 停止正在执行的 dsh 命令进程(含进程树, 避免残留)
function KillCmdProc() {
    if (!g_cmd_proc) return;
    const proc = g_cmd_proc;
    g_cmd_proc = null;
    MyLog.Info(`停止 dsh 命令进程 (pid=${proc.pid})`);
    if (process.platform === 'win32') {
        const taskkill = process.env.SystemRoot
            ? path.join(process.env.SystemRoot, 'System32', 'taskkill.exe')
            : 'taskkill';
        try { spawn(taskkill, ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (e) { /* 忽略 */ }
        try { proc.kill(); } catch (e) { /* 忽略 */ }
    } else {
        try { proc.kill('SIGTERM'); } catch (e) { /* 忽略 */ }
        try { spawn('pkill', ['-TERM', '-P', String(proc.pid)], { stdio: 'ignore' }); } catch (e) { /* 忽略 */ }
    }
}

// ============================================================ 生命周期

// 全局拦截所有 window.open / target=_blank 弹窗:
// 主窗口与 webview 内嵌页(dsh Web UI)打开的弹窗, 一律不允许新建窗口,
// 避免出现无法加载内容的黑框窗口。需要外开浏览器时, 通过界面按钮/菜单显式调用。
app.on('web-contents-created', (event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
        MyLog.Warn(`已拦截弹窗请求: ${url}`);
        return { action: 'deny' };
    });
});

// 兜底: 除主窗口外, 任何意外创建的窗口立即销毁
app.on('browser-window-created', (event, win) => {
    if (!G_CREATING_WINDOW && !win.isDestroyed()) {
        MyLog.Warn('拦截意外创建的窗口, 已销毁');
        win.destroy();
    }
});

// 单实例锁: 重复启动时聚焦已有主窗口, 避免出现多个应用窗口
const got_lock = app.requestSingleInstanceLock();
if (!got_lock) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (G_MAIN_WINDOW) {
            if (G_MAIN_WINDOW.isMinimized()) G_MAIN_WINDOW.restore();
            G_MAIN_WINDOW.focus();
        }
    });

    app.whenReady().then(() => {
        createWindow();

        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                createWindow();
            } else if (G_MAIN_WINDOW) {
                G_MAIN_WINDOW.show();
            }
        });

        process.on('uncaughtException', function (error) {
            SendErrorToWeb(error.message);
        });

        // 监听渲染进程 -> 主进程 事件
        ipcMain.on('send-to-bgsys', HandleWebMsg);
        // dsh Web UI 终端(preload-webview.js): 剪贴板
        ipcMain.on('dsh-terminal-clipboard-write', HandleTerminalClipboardWrite);
        ipcMain.on('dsh-terminal-clipboard-read', HandleTerminalClipboardRead);
    });
}

app.on('before-quit', () => {
    // 退出前同步清理 dsh 子进程, 避免孤儿进程
    g_runner.KillNow();
});

app.on('window-all-closed', () => {
    if (!is_mac) app.quit();
});

// ============================================================ 其他
// 等待重启后的最终状态(running / error), 超时按当前状态返回
function WaitRestartReady(timeoutMs) {
    return new Promise((resolve) => {
        const t0 = Date.now();
        const timer = setInterval(() => {
            const st = g_runner.GetStatus();
            if (st.state === 'running' || st.state === 'error' || Date.now() - t0 > timeoutMs) {
                clearInterval(timer);
                resolve(st);
            }
        }, 800);
    });
}

// 重启收尾: 就绪则刷新内嵌页面, 失败则提示
function FinishRestart(st) {
    if (st.state === 'running') {
        CallWeb('do-reload-webview');
        SendInfoToWeb('重启完成, 已刷新内嵌 Web UI');
        MyLog.Info('重启完成, 已刷新内嵌 Web UI');
    } else {
        SendErrorToWeb('重启未就绪: ' + (st.error || st.state));
    }
}

// dsh 运行时信息(顶部工具栏左侧展示)
function GetRuntimeInfo() {
    const rt = g_runner.ResolveRuntime();
    if (!rt) return { dshVersion: '-', runtimeType: '未就绪', nodeVersion: '-' };
    return {
        dshVersion: rt.dshVersion,
        runtimeType: rt.source === 'bundled' ? '内置运行时' : '系统 npx',
        nodeVersion: rt.nodeVersion || '',
    };
}

function GetAboutText() {
    const rt = g_runner.ResolveRuntime();
    const pkg = require('./package.json');
    return `<div class="ModalInfoDiv">
      <h3>DeepSeek Harness Desktop</h3>
      <p>版本: ${pkg.version}</p>
      <p>Electron: ${process.versions.electron} | Chromium: ${process.versions.chrome} | Node: ${process.versions.node}</p>
      <p>运行时: ${rt ? `${rt.source === 'bundled' ? '内置(bundled)' : '系统(npx)'}` : '未就绪'}</p>
      <p>dsh 版本: ${rt ? rt.dshVersion : '-'}</p>
      <p>平台: ${process.platform}-${process.arch}</p>
      <p>DeepSeek Harness 官方仓库: github.com/deepseek-ai/deepseek-harness (MIT)</p>
      <p>项目主页 (Gitee): gitee.com/xunxun10/deepseek-harness-desktop</p>
      <p>许可证: MIT License (见项目根 LICENSE 文件); 内置运行时遵循各自开源协议</p>
    </div>`;
}
