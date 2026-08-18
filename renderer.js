// ============================================================
// renderer.js — deepseek-harness-desktop 渲染进程逻辑
// ============================================================

let g_state = {
    server: null,          // 最新服务状态
    config: null,          // 配置
    logs: [],              // 日志缓冲(全量面板)
    logCount: 0,
    lastUrl: '',           // 已加载的 webview 地址
    uptimeTimer: null,
    clockTimer: null,
};

// ------------------------------------------------------------ 基础工具
function $(id) { return document.getElementById(id); }

function Esc(str) {
    return ('' + (str == null ? '' : str))
        .replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ------------------------------------------------------------ 前后台通信
// 向后台发送消息
function CallSys(type, obj = null) {
    var msg = { type: type, data: obj };
    console.debug('send to sys: ' + type);
    if (typeof window.electronAPI != 'undefined') {
        window.electronAPI.CallSys(msg);
    }
}

// 监听后台发来的事件
if (typeof window.electronAPI != 'undefined') {
    window.electronAPI.OnBgErrorMsg((_event, value) => {
        ShowModal('错误', '<div class="ModalInfoDiv">' + Esc(value) + '</div>');
    });

    window.electronAPI.OnServerStatus((_event, status) => {
        HandleServerStatus(status);
    });

    window.electronAPI.OnServerLog((_event, entry) => {
        HandleServerLog(entry);
    });

    window.electronAPI.OnServerLogs((_event, logs) => {
        g_state.logs = logs || [];
        g_state.logCount = g_state.logs.length;
        RenderLogPanel();
        RenderMiniLog();
    });

    window.electronAPI.OnSysCall((_event, msg) => {
        let value = msg.data;
        console.debug('handle from sys: ' + msg.type);

        var ProcessSysCall = {
            // ---- 服务器状态 ----
            "server-status": function (v) { HandleServerStatus(v); },

            // ---- 日志 ----
            "server-log": function (v) { HandleServerLog(v); },
            "server-logs": function (v) {
                g_state.logs = v || [];
                g_state.logCount = g_state.logs.length;
                RenderLogPanel();
                RenderMiniLog();
            },

            // ---- 配置 ----
            "config-loaded": function (v) {
                g_state.config = v;
                FillSettingsForm(v);
            },
            "runtime-info": function (v) {
                $('tl-dsh-ver').textContent = v.dshVersion;
                $('tl-runtime').textContent = '运行时: ' + v.runtimeType +
                    (v.nodeVersion ? ' · Node ' + v.nodeVersion : '');
            },
            "workspace-chosen": function (v) {
                if (v) {
                    $('cfg-cwd').value = v;
                    $('sv-cwd').textContent = v;
                    $('sv-cwd').title = v;
                }
            },

            // ---- 菜单动作 ----
            "menu-start-server": function (v) { DoStartServer(); },
            "menu-stop-server": function (v) { DoStopServer(); },
            "menu-restart-server": function (v) { DoRestartServer(); },
            "menu-open-browser": function (v) { DoOpenBrowser(); },
            "menu-reload-webview": function (v) { DoReloadWebview(); },
            "menu-open-workspace": function (v) { CallSys('open-workspace'); },
            "menu-choose-workspace": function (v) { CallSys('choose-workspace'); },

            // ---- 通用 ----
            "info-on-bg": function (v) { SetBottomInfo(v); },
            "modal-to-web": function (v) { ShowModal('提示', v); },
            "do-reload-webview": function (v) { DoReloadWebview(); },
        };
        ProcessSysCall[msg.type](value);
    });
}

// ------------------------------------------------------------ 服务器控制
function DoStartServer() {
    SetBottomInfo('正在启动 dsh 服务 ...');
    CallSys('start-server');
}

function DoStopServer() {
    SetBottomInfo('正在停止 dsh 服务 ...');
    CallSys('stop-server');
}

function DoRestartServer() {
    SetBottomInfo('正在重启 dsh 服务 ...');
    CallSys('restart-server');
}

function DoOpenBrowser() {
    CallSys('open-in-browser');
}

function DoReloadWebview() {
    const wv = $('dsh-webview');
    if (wv && wv.getURL()) {
        wv.reload();
        SetBottomInfo('Web UI 已刷新');
    }
}

function HandleServerStatus(st) {
    g_state.server = st;
    const running = st.state === 'running';
    const starting = st.state === 'starting';

    // 状态胶囊
    const dot = $('status-dot');
    dot.className = 'status-dot ' + (st.state || 'stopped');
    $('status-text').textContent = {
        running: '运行中', starting: '启动中', stopped: '已停止',
        stopping: '停止中', error: '异常'
    }[st.state] || st.state;

    // 地址端口
    const urlText = st.url || (st.port ? 'http://127.0.0.1:' + st.port : '');
    $('status-port').textContent = urlText;
    $('status-port').title = urlText;
    $('status-port').style.display = urlText ? '' : 'none';

    // 左侧信息面板
    $('sv-state').textContent = { running: '运行中', starting: '启动中', stopped: '已停止', stopping: '停止中', error: '异常(' + (st.error || st.exitCode || '') + ')' }[st.state] || st.state;
    $('sv-state').style.color = running ? 'var(--ok)' : (st.state === 'error' ? 'var(--err)' : '');
    $('sv-url').textContent = urlText || '-';
    $('sv-port').textContent = st.port || '-';
    $('sv-pid').textContent = st.pid || '-';
    $('sv-uptime').textContent = UptimeText(st);

    if (st.runtime) {
        $('sv-dsh-ver').textContent = st.runtime.dshVersion || '-';
        $('sv-runtime').textContent = st.runtime.source === 'bundled' ? '内置(bundled)' : '系统(npx)';
        $('sv-runtime').title = st.runtime.node;
    }

    // 工作目录(配置中)
    if (g_state.config) {
        $('sv-cwd').textContent = g_state.config.cwd;
        $('sv-cwd').title = g_state.config.cwd;
    }

    // 按钮状态
    $('btn-start').disabled = running || starting;
    $('btn-stop').disabled = !running && !starting;
    $('btn-restart').disabled = running || starting;
    $('btn-start-big').style.display = running ? 'none' : '';
    $('btn-browser').disabled = !running;

    // 更新 uptime 计时
    if (g_state.uptimeTimer) { clearInterval(g_state.uptimeTimer); g_state.uptimeTimer = null; }
    if (running) {
        g_state.uptimeTimer = setInterval(() => {
            if (g_state.server && g_state.server.state === 'running') {
                $('sv-uptime').textContent = UptimeText(g_state.server);
            }
        }, 1000);
    }

    // webview 管理
    HandleWebview(st);
}

function UptimeText(st) {
    if (!st || st.state !== 'running' || !st.startTime) return '-';
    const secs = Math.floor((Date.now() - st.startTime) / 1000);
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    return (h ? h + '时' : '') + (m ? m + '分' : '') + s + '秒';
}

function HandleWebview(st) {
    const wv = $('dsh-webview');
    const ph = $('web-placeholder');

    if (st.state === 'running' && st.url) {
        ph.style.display = 'none';
        wv.style.display = 'flex';
        if (g_state.lastUrl !== st.url) {
            g_state.lastUrl = st.url;
            wv.src = st.url;
            SetBottomInfo('已加载 Web UI: ' + st.url);
        }
    } else {
        wv.style.display = 'none';
        ph.style.display = 'flex';
        if (st.state === 'starting') {
            $('placeholder-detail').textContent = '正在初始化 dsh 运行环境, 首次启动可能需要 1~3 分钟 ...';
        } else if (st.state === 'error') {
            $('placeholder-detail').textContent = (st.error || '服务异常') + ', 可点击「日志」查看详情';
        } else {
            $('placeholder-detail').textContent = '首次启动需要初始化运行环境, 请耐心等待';
        }
    }
}

// ------------------------------------------------------------ 日志
function HandleServerLog(entry) {
    g_state.logs.push(entry);
    g_state.logCount = g_state.logs.length;
    if (g_state.logCount > 10000) g_state.logs.splice(0, g_state.logCount - 10000);
    RenderMiniLog(entry);
    if (ActiveTab() === 'tab-log') {
        AppendLogLine(entry);
    } else {
        const badge = $('log-badge');
        badge.style.display = '';
        const n = parseInt(badge.textContent || '0', 10) + 1;
        badge.textContent = n > 99 ? '99+' : n;
    }
}

function RenderMiniLog() {
    const box = $('mini-log');
    const last = g_state.logs.slice(-8);
    box.innerHTML = last.length
        ? last.map((e) => `<div class="line-${e.stream}">${Esc(e.time)} ${Esc(e.line)}</div>`).join('')
        : '<div>暂无日志</div>';
}

function RenderLogPanel() {
    const panel = $('log-panel');
    if (!g_state.logs.length) {
        panel.innerHTML = '<div class="log-empty">暂无日志, 启动服务后此处将实时显示 dsh 输出</div>';
    } else {
        panel.innerHTML = g_state.logs.map(LogLineHtml).join('');
    }
    $('log-count').textContent = g_state.logs.length + ' 行';
    AutoScrollLog();
}

function AppendLogLine(entry) {
    const panel = $('log-panel');
    if (!panel.children.length || panel.querySelector('.log-empty')) {
        panel.innerHTML = '';
    }
    const div = document.createElement('div');
    div.className = 'line ' + 'line-' + entry.stream;
    div.innerHTML = `<span class="t">${Esc(entry.time)}</span>${Esc(entry.line)}`;
    panel.appendChild(div);
    $('log-count').textContent = (++g_state.logCount) + ' 行';
    AutoScrollLog();
}

function LogLineHtml(e) {
    return `<div class="line line-${e.stream}"><span class="t">${Esc(e.time)}</span>${Esc(e.line)}</div>`;
}

function AutoScrollLog() {
    if ($('chk-auto-scroll').checked) {
        const panel = $('log-panel');
        panel.scrollTop = panel.scrollHeight;
    }
}

// ------------------------------------------------------------ 选项卡
function ActiveTab() {
    return $('tab-web').classList.contains('active') ? 'tab-web' : 'tab-log';
}

function SwitchTab(tabId) {
    $('tab-web').classList.toggle('active', tabId === 'tab-web');
    $('tab-log').classList.toggle('active', tabId === 'tab-log');
    $('tab-web-content').style.display = tabId === 'tab-web' ? 'flex' : 'none';
    $('tab-log-content').style.display = tabId === 'tab-log' ? 'flex' : 'none';
    if (tabId === 'tab-log') {
        $('log-badge').style.display = 'none';
        $('log-badge').textContent = '';
        RenderLogPanel();
    } else {
        HandleWebview(g_state.server || { state: 'stopped' });
    }
}

// ------------------------------------------------------------ 设置
function FillSettingsForm(cfg) {
    if (!cfg) return;
    $('cfg-port').value = cfg.port;
    $('cfg-cwd').value = cfg.cwd || '';
    $('cfg-health-timeout').value = Math.round((cfg.healthTimeoutMs || 180000) / 1000);
    $('cfg-auto-start').checked = !!cfg.autoStart;
    $('sv-cwd').textContent = cfg.cwd || '-';
    $('sv-cwd').title = cfg.cwd || '';
}

function ShowModal(title, html) {
    $('msg-title').textContent = title || '提示';
    $('msg-body').innerHTML = typeof html === 'string' && html.indexOf('<') >= 0
        ? html
        : '<div class="ModalInfoDiv">' + Esc(html) + '</div>';
    $('msg-mask').style.display = 'flex';
}

function HideModal() {
    $('modal-mask').style.display = 'none';
}

function HideMsgModal() {
    $('msg-mask').style.display = 'none';
}

// ------------------------------------------------------------ 底部状态
function SetBottomInfo(str) {
    $('bottom-info').textContent = str;
}

function StartClock() {
    g_state.clockTimer = setInterval(() => {
        const d = new Date();
        const p = (n) => (n < 10 ? '0' : '') + n;
        $('bottom-time').textContent =
            d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
            p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    }, 1000);
}

// ------------------------------------------------------------ 事件绑定
function BindEvents() {
    $('btn-start').addEventListener('click', DoStartServer);
    $('btn-start-big').addEventListener('click', DoStartServer);
    $('btn-stop').addEventListener('click', DoStopServer);
    $('btn-restart').addEventListener('click', DoRestartServer);
    $('btn-browser').addEventListener('click', DoOpenBrowser);
    $('btn-settings').addEventListener('click', () => {
        CallSys('get-config');
        $('modal-mask').style.display = 'flex';
    });

    $('tab-web').addEventListener('click', () => SwitchTab('tab-web'));
    $('tab-log').addEventListener('click', () => SwitchTab('tab-log'));

    $('lk-workspace').addEventListener('click', () => CallSys('open-workspace'));
    $('lk-choose-ws').addEventListener('click', () => CallSys('choose-workspace'));
    $('lk-logs').addEventListener('click', () => SwitchTab('tab-log'));
    $('lk-clear-logs').addEventListener('click', () => {
        g_state.logs = [];
        g_state.logCount = 0;
        RenderLogPanel();
        RenderMiniLog();
        CallSys('clear-server-logs');
    });
    $('lk-browser').addEventListener('click', DoOpenBrowser);

    $('btn-clear-log-panel').addEventListener('click', () => {
        g_state.logs = [];
        g_state.logCount = 0;
        RenderLogPanel();
        RenderMiniLog();
    });
    $('btn-copy-log').addEventListener('click', () => {
        const text = g_state.logs.map((e) => e.time + ' ' + e.line).join('\n');
        navigator.clipboard.writeText(text).then(() => SetBottomInfo('日志已复制到剪贴板'));
    });

    // 设置弹窗
    $('modal-close').addEventListener('click', HideModal);
    $('settings-cancel').addEventListener('click', HideModal);
    $('settings-save').addEventListener('click', () => {
        const cfg = {
            port: parseInt($('cfg-port').value, 10) || 3080,
            cwd: $('cfg-cwd').value.trim(),
            healthTimeoutMs: (parseInt($('cfg-health-timeout').value, 10) || 180) * 1000,
            autoStart: $('cfg-auto-start').checked,
        };
        CallSys('set-config', cfg);
        HideModal();
    });
    $('cfg-choose-cwd').addEventListener('click', () => CallSys('choose-workspace'));
    // 弹窗只通过按钮/确定/✕ 关闭, 点击弹窗外围遮罩不关闭(避免误触丢失表单内容)

    // 消息弹窗: 确定 / ✕
    $('msg-close').addEventListener('click', HideMsgModal);
    $('msg-ok').addEventListener('click', HideMsgModal);

    // webview 事件
    const wv = $('dsh-webview');
    wv.addEventListener('did-fail-load', (e) => {
        if (e.errorCode !== -3) { // -3 = aborted
            SetBottomInfo('Web UI 加载失败: ' + e.errorDescription);
        }
    });
    wv.addEventListener('page-title-updated', (e) => {
        // 可选择性使用
    });
}

// ------------------------------------------------------------ 启动
function Init() {
    BindEvents();
    StartClock();
    SetBottomInfo('初始化中 ...');
    CallSys('get-config');
    CallSys('get-server-status');
    CallSys('get-server-logs');
    SetBottomInfo('就绪');
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', Init);
} else {
    Init();
}
