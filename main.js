// deepseek-harness-desktop 主进程
// 前后台通信约定:
//   - 前台 -> 后台: ipcRenderer.send('send-to-bgsys', {type, data})
//   - 后台 -> 前台: webContents.send('send-to-web', {type, data})

const { app, BrowserWindow, Menu, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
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
//   - 安装版若目录只读(Program Files / AppImage 挂载点等): 回退到用户数据目录的 var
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
    // 说明: cwd 只读, 不写回 —— 默认工作目录始终取实时计算的 var 目录,
    // 仅当用户在设置中显式选择时才持久化覆盖值(见 SaveConfig / choose-workspace)。
    const saved = g_conf.GetRoot().server || {};
    return {
        port: saved.port || g_sys_params.default_port,
        cwd: saved.cwd || g_sys_params.default_cwd,
        autoStart: saved.autoStart !== false,   // 默认 true
        healthTimeoutMs: saved.healthTimeoutMs || 180000,
    };
}

function SaveConfig(cfg) {
    g_conf.Set('port', Number(cfg.port) || g_sys_params.default_port, 'server');
    // cwd 等于默认(var 目录)时清空存储, 保证默认值随应用位置动态计算
    const new_cwd = (cfg.cwd && cfg.cwd !== g_sys_params.default_cwd) ? cfg.cwd : '';
    g_conf.Set('cwd', new_cwd, 'server');
    g_conf.Set('autoStart', !!cfg.autoStart, 'server');
    g_conf.Set('healthTimeoutMs', Number(cfg.healthTimeoutMs) || 180000, 'server');
}

// ============================================================ 菜单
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
                { label: '打开工作目录', click: () => CallWeb('menu-open-workspace') },
                { label: '选择工作目录', click: () => CallWeb('menu-choose-workspace') },
                { type: 'separator' },
                { label: '打开配置目录', click: () => shell.openPath(g_sys_params.local_data_dir) },
            ]
        },
        {
            label: '帮助',
            submenu: [
                { label: '使用说明', click: () => CallWeb('modal-to-web', ReadFileSync(path.join(__dirname, 'help/help.html'))) },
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

// ============================================================ 初始化
async function Init() {
    g_sys_params.local_data_dir = path.join(app.getPath('userData'), 'dsh-desktop.local');
    g_sys_params.log_file_base = path.join(g_sys_params.local_data_dir, 'logs', 'dsh-desktop');

    MyLog.Init(g_sys_params.log_file_base, !app.isPackaged);

    // 工作目录默认: 应用目录下 var/(不可写时回退用户数据目录)
    g_var_dir = ResolveVarDir();
    g_sys_params.default_cwd = g_var_dir;

    g_conf = new MyConf(path.join(g_sys_params.local_data_dir, g_sys_params.config_file_name), {
        server: { port: 3080, cwd: g_var_dir, autoStart: true, healthTimeoutMs: 180000 }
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
    MyLog.Info(`启动 dsh 服务: port=${cfg.port} cwd=${cfg.cwd}`);
    return await g_runner.Start({
        port: cfg.port,
        cwd: cfg.cwd,
        healthTimeoutMs: cfg.healthTimeoutMs,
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
};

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
                const st = await g_runner.Restart({
                    port: LoadConfig().port,
                    cwd: LoadConfig().cwd,
                    healthTimeoutMs: LoadConfig().healthTimeoutMs,
                });
                SendToWeb('server-status', st);
                // 重启成功后刷新内嵌页面, 避免仍显示旧会话/旧状态
                if (st.state === 'running') {
                    CallWeb('do-reload-webview');
                    MyLog.Info('重启完成, 已刷新内嵌 Web UI');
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

            // ---- 配置 ----
            "get-config": function (v) {
                CallWeb('config-loaded', LoadConfig());
                CallWeb('runtime-info', GetRuntimeInfo());
            },
            "set-config": function (v) {
                SaveConfig(v);
                SendInfoToWeb('配置已保存, 重启服务后生效');
                CallWeb('config-loaded', LoadConfig());
            },
            "choose-workspace": async function (v) {
                const { canceled, filePaths } = await dialog.showOpenDialog(G_MAIN_WINDOW, {
                    properties: ['openDirectory', 'createDirectory'],
                    title: '选择 dsh 工作目录(项目根目录)',
                });
                if (!canceled && filePaths.length > 0) {
                    g_conf.Set('cwd', filePaths[0], 'server');
                    SendInfoToWeb('工作目录已选择: ' + filePaths[0]);
                }
                CallWeb('workspace-chosen', canceled ? null : (filePaths[0] || null));
            },
            "open-workspace": function (v) {
                const cfg = LoadConfig();
                shell.openPath(cfg.cwd).catch((e) => SendErrorToWeb('打开目录失败: ' + e.message));
            },

            // ---- 其他 ----
            "open-in-browser": function (v) {
                const st = g_runner.GetStatus();
                if (st.state === 'running') {
                    shell.openExternal(st.url);
                } else {
                    SendInfoToWeb('服务未运行, 无法在浏览器打开');
                }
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
    </div>`;
}
