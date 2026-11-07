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
    perfMode: 'auto',      // 长会话渲染优化档位(auto/full/safe/off)
    perfCssKey: null,      // 已注入 webview 的 CSS key(用于移除/切换)
    perfCssSeq: 0,         // 注入序号, 防止异步切换时旧结果覆盖新结果
};

let g_cmdRunning = false;  // 自定义 dsh 命令是否正在执行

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
                // 极简模式状态持久化在主进程配置文件, 启动时据此恢复界面与菜单
                ApplyCompactMode(!!v.compactMode);
                if (v.compactMode) CallSys('apply-compact-menu', true);
                // 长会话渲染优化(切换后立即生效, 无需重启服务)
                ApplyPerfRender(v.perfRender || 'auto');
            },
            "runtime-info": function (v) {
                $('tl-dsh-ver').textContent = v.dshVersion;
                $('tl-runtime').textContent = '运行时: ' + v.runtimeType +
                    (v.nodeVersion ? ' · Node ' + v.nodeVersion : '');
            },

            // ---- 菜单动作 ----

            // ---- 通用 ----
            "info-on-bg": function (v) { SetBottomInfo(v); },
            "modal-to-web": function (v) { ShowModal('提示', v); },
            "open-help": function (v) { ShowHelp(v); },
            "do-reload-webview": function (v) { DoReloadWebview(); },

            // ---- 自定义命令 ----
            "dsh-cmd-log": function (v) { AppendCmdLine(v); },
            "dsh-cmd-done": function (v) { OnCmdDone(v); },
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

    // 按钮状态(跟随服务器状态)
    $('btn-start').disabled = running || starting;       // 运行/启动中不可再启动
    $('btn-stop').disabled = !running && !starting;       // 仅运行/启动中可停止
    $('btn-restart').disabled = !running;                 // 仅运行时可重启
    $('btn-start-big').style.display = running ? 'none' : '';
    $('btn-browser').disabled = !running;

    // 全局遮罩: 启动过程中锁定整个界面, 防止误操作
    $('global-mask').style.display = starting ? 'flex' : 'none';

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
            $('placeholder-title').textContent = '启动中';
            $('placeholder-detail').textContent = '正在初始化 dsh 运行环境, 首次启动可能需要 1~3 分钟 ...';
        } else if (st.state === 'error') {
            $('placeholder-title').textContent = '服务异常';
            $('placeholder-detail').textContent = (st.error || '服务异常') + ', 可点击「日志」查看详情';
        } else {
            $('placeholder-title').textContent = 'dsh 服务未运行';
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
        // 未在日志页: 在日志工具栏上方显示未读计数提醒
        const badge = $('log-unread');
        const n = parseInt(badge.dataset.count || '0', 10) + 1;
        badge.dataset.count = n;
        badge.textContent = n > 99 ? '99+' : String(n);
        badge.title = '有 ' + (n > 99 ? '99+' : n) + ' 条新日志, 点击查看';
        badge.style.display = '';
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
        const badge = $('log-unread');
        badge.style.display = 'none';
        badge.dataset.count = '0';
        RenderLogPanel();
    } else {
        HandleWebview(g_state.server || { state: 'stopped' });
    }
}

// ------------------------------------------------------------ 设置
function FillSettingsForm(cfg) {
    if (!cfg) return;
    $('cfg-port').value = cfg.port;
    $('cfg-health-timeout').value = Math.round((cfg.healthTimeoutMs || 180000) / 1000);
    $('cfg-auto-start').checked = !!cfg.autoStart;
    $('cfg-perf-render').value = cfg.perfRender || 'auto';
}

function ShowModal(title, html) {
    $('msg-title').textContent = title || '提示';
    $('msg-body').innerHTML = typeof html === 'string' && html.indexOf('<') >= 0
        ? html
        : '<div class="ModalInfoDiv">' + Esc(html) + '</div>';
    $('msg-mask').style.display = 'flex';
}

function ShowHelp(url) {
    $('msg-title').textContent = '使用说明';
    $('msg-body').innerHTML = '<iframe class="help-frame" src="' + Esc(url) + '" frameborder="0"></iframe>';
    $('msg-mask').style.display = 'flex';
}

function HideModal() {
    $('modal-mask').style.display = 'none';
}

function HideMsgModal() {
    $('msg-mask').style.display = 'none';
}

// ------------------------------------------------------------ 自定义命令
function OpenCmdModal() {
    $('cmd-mask').style.display = 'flex';
    $('cmd-output').innerHTML = '<div class="cmd-empty">输入参数后点击「运行」, 输出将显示在这里</div>';
    $('cmd-status').textContent = '';
    $('cmd-args').value = '';
    $('cmd-run').disabled = false;
    $('cmd-stop').disabled = true;
    $('cmd-args').focus();
}

function CloseCmdModal() {
    if (g_cmdRunning) CallSys('stop-dsh-command');
    $('cmd-mask').style.display = 'none';
}

function RunCmd() {
    const args = $('cmd-args').value.trim();
    if (!args) {
        SetBottomInfo('请输入 dsh 命令参数');
        return;
    }
    $('cmd-output').innerHTML = '';
    $('cmd-status').textContent = '运行中 ...';
    $('cmd-run').disabled = true;
    $('cmd-stop').disabled = false;
    g_cmdRunning = true;
    CallSys('run-dsh-command', { args });
}

function StopCmd() {
    $('cmd-status').textContent = '正在停止 ...';
    CallSys('stop-dsh-command');
}

function AppendCmdLine(v) {
    const out = $('cmd-output');
    if (out.querySelector('.cmd-empty')) out.innerHTML = '';
    const div = document.createElement('div');
    div.className = 'cmd-line cmd-line-' + v.stream;
    div.textContent = v.line;
    out.appendChild(div);
    out.scrollTop = out.scrollHeight;
}

function OnCmdDone(v) {
    g_cmdRunning = false;
    $('cmd-run').disabled = false;
    $('cmd-stop').disabled = true;
    if (v.stopped) {
        $('cmd-status').textContent = '已停止';
        SetBottomInfo('dsh 命令已停止');
    } else {
        $('cmd-status').textContent = '完成, 退出码: ' + (v.code === null ? '-' : v.code);
        SetBottomInfo('dsh 命令执行完成 (退出码 ' + (v.code === null ? '-' : v.code) + ')');
    }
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

// ------------------------------------------------------------ 极简模式
// 极简模式: 只保留标签栏与内容区, 其余(顶部工具栏/侧边栏/底部状态栏)隐藏
function ApplyCompactMode(enable) {
    document.body.classList.toggle('compact-mode', enable);
    $('btn-restore').style.display = enable ? '' : 'none';
}

// ------------------------------------------------------------ 长会话渲染优化
// dsh 的消息流是全量渲染(无虚拟化), 长会话下按键引发的样式计算/布局成本
// 会随 DOM 规模增长。这里向 webview 注入 content-visibility, 让离屏消息行
// 跳过样式计算、布局与绘制, 从而降低每次按键的固定开销。
// 注意: content-visibility 隐含 layout/style/paint containment, 极端情况下
// 可能裁剪行内浮层(代码块菜单/tooltip), 因此提供 safe 档(仅工作步骤行)。
const PERF_CSS = {
    // 安全档: 只处理工作步骤行(折叠后高度固定、内容自包含)
    safe: '[data-chat-flow-kind="turn-process"]{content-visibility:auto;contain-intrinsic-size:auto 40px;}',
    // 激进档: 所有消息行, 排除最后 3 行(保证当前输入上下文与滚动锚点正常)
    full: '[data-chat-flow] > [data-chat-flow-key]:not(:nth-last-child(-n+3)){content-visibility:auto;contain-intrinsic-size:auto 320px;}',
};

// auto 档按运行架构决定: ARM 设备默认开启(硬件余量更小, 更早超过可感知阈值)
function ResolvePerfMode(mode) {
    const arch = String((g_state.config && g_state.config.arch) || '');
    if (!mode || mode === 'auto') return (arch === 'arm64' || arch === 'arm') ? 'full' : 'off';
    return mode;
}

function WebviewUrl(wv) {
    try { return wv.getURL() || ''; } catch (e) { return ''; }  // 未 attached/未 dom-ready 时会抛错
}

// 应用(或关闭)渲染优化; 页面尚未加载时只记录档位, 由 dom-ready 事件再注入
async function ApplyPerfRender(mode) {
    const wv = $('dsh-webview');
    g_state.perfMode = mode || 'auto';
    const seq = ++g_state.perfCssSeq;

    // 先移除上一次注入的样式(切换档位/关闭); 页面已重载时移除会失败, 忽略即可
    if (g_state.perfCssKey) {
        const old_key = g_state.perfCssKey;
        g_state.perfCssKey = null;
        try { await wv.removeInsertedCSS(old_key); } catch (e) { }
        if (seq !== g_state.perfCssSeq) return;  // 期间又切了档位, 交给最新一次调用
    }

    const effective = ResolvePerfMode(g_state.perfMode);
    if (effective === 'off' || !WebviewUrl(wv)) return;

    try {
        const key = await wv.insertCSS(PERF_CSS[effective]);
        if (seq !== g_state.perfCssSeq) {  // 竞态: 期间档位又变了
            try { await wv.removeInsertedCSS(key); } catch (e) { }
            return;
        }
        g_state.perfCssKey = key;
        console.debug('perf-render: ' + effective + ' 已应用');
    } catch (e) {
        console.warn('perf-render 注入失败: ' + e.message);
    }
}

// ------------------------------------------------------------ 事件绑定
function BindEvents() {
    // 极简模式: 本地切换界面, 持久化与菜单显隐由主进程处理(随配置保存)
    $('btn-compact').addEventListener('click', () => {
        ApplyCompactMode(true);
        CallSys('set-compact-mode', true);
    });
    $('btn-restore').addEventListener('click', () => {
        ApplyCompactMode(false);
        CallSys('set-compact-mode', false);
    });

    // 左侧面板整体折叠/展开(状态记忆到 localStorage)
    if (localStorage.getItem('left-panel-collapsed') === '1') {
        document.body.classList.add('panel-collapsed');
    }
    $('btn-toggle-panel').addEventListener('click', () => {
        document.body.classList.toggle('panel-collapsed');
        localStorage.setItem('left-panel-collapsed',
            document.body.classList.contains('panel-collapsed') ? '1' : '0');
    });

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
    $('log-unread').addEventListener('click', () => SwitchTab('tab-log'));

    // 自定义命令弹窗
    $('lk-run-cmd').addEventListener('click', OpenCmdModal);
    $('cmd-close').addEventListener('click', CloseCmdModal);
    $('cmd-close2').addEventListener('click', CloseCmdModal);
    $('cmd-run').addEventListener('click', RunCmd);
    $('cmd-stop').addEventListener('click', StopCmd);
    $('cmd-args').addEventListener('keydown', (e) => { if (e.key === 'Enter') RunCmd(); });
    $('cmd-help').addEventListener('click', () => {
        const hint = $('cmd-hint');
        hint.style.display = hint.style.display === 'none' ? '' : 'none';
    });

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
    $('btn-devtools').addEventListener('click', () => {
        const wv = $('dsh-webview');
        if (wv && wv.openDevTools) wv.openDevTools();
        else SetBottomInfo('dsh Web UI 尚未加载');
    });

    // 设置弹窗
    $('modal-close').addEventListener('click', HideModal);
    $('settings-cancel').addEventListener('click', HideModal);
    $('settings-save').addEventListener('click', () => {
        const cfg = {
            port: parseInt($('cfg-port').value, 10) || 3080,
            healthTimeoutMs: (parseInt($('cfg-health-timeout').value, 10) || 180) * 1000,
            autoStart: $('cfg-auto-start').checked,
            perfRender: $('cfg-perf-render').value,
        };
        CallSys('set-config', cfg);
        HideModal();
    });
    // 弹窗只通过按钮/确定/✕ 关闭, 点击弹窗外围遮罩不关闭(避免误触丢失表单内容)

    // 消息弹窗: 确定 / ✕
    $('msg-close').addEventListener('click', HideMsgModal);
    $('msg-ok').addEventListener('click', HideMsgModal);

    // ---- webview 事件 ----
    // AbortSignal.any 已由 Electron 28 (Chromium 120) 原生支持, 无需再注入 polyfill
    const wv = $('dsh-webview');

    wv.addEventListener('did-fail-load', (e) => {
        if (e.errorCode !== -3) { // -3 = aborted
            SetBottomInfo('Web UI 加载失败: ' + e.errorDescription);
        }
    });
    wv.addEventListener('page-title-updated', (e) => {
        // 可选择性使用
    });
    // 页面(重)加载后, 之前注入的 CSS 随导航失效: 清空 key 并按当前档位重新注入
    wv.addEventListener('dom-ready', () => {
        g_state.perfCssKey = null;
        ApplyPerfRender(g_state.perfMode);
    });

    // 拦截界面内 <a> 链接点击: 阻止主界面被导航跳走(否则无法跳回), 改为系统浏览器打开
    document.addEventListener('click', (e) => {
        const a = (e.target instanceof Element) ? e.target.closest('a[href]') : null;
        if (!a) return;
        const href = a.getAttribute('href') || '';
        if (!href || href.charAt(0) === '#') return;
        e.preventDefault();
        CallSys('open-external', a.href);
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
