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
    perfDocSeq: 0,         // webview 文档序号(dom-ready 自增), 防止自检打在上一个文档上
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
// 纯选择器, 供自检执行 querySelectorAll 使用; 不能带声明块, 否则会被当成
// 非法选择器抛 SyntaxError
const PERF_SELECTOR = {
    // 安全档: 只处理工作步骤相关行(结构自包含), 用户/助手主消息行不参与,
    // 因此 dsh 的定位锚点与回合导航几何保持真实尺寸, 跳位风险更低
    safe: [
        '[data-chat-flow] [data-chat-flow-kind="turn-process"]:not([hidden])',
        '[data-chat-flow] [data-chat-group-key]:not([hidden])',
        '[data-chat-flow] [data-step-process-content] [data-chat-flow-key]:not([hidden])',
    ].join(','),
    // 激进档: 所有消息行。注意 dsh 用 SlotOutlet 给 flow 包了一层
    // div[data-slot="conversation.chat.flow"](display:contents), 行不是
    // [data-chat-flow] 的直接子代, 因此必须用后代选择器(用 > 会匹配不到)
    full: '[data-chat-flow] [data-chat-flow-key]:not([hidden])',
};

const PERF_CSS = {
    safe: PERF_SELECTOR.safe + '{content-visibility:auto;contain-intrinsic-block-size:auto 80px;}',
    full: PERF_SELECTOR.full + '{content-visibility:auto;contain-intrinsic-block-size:auto 140px;}',
};

// auto 档按运行架构决定: ARM 设备默认开启(硬件余量更小, 更早超过可感知阈值);
// 默认用 safe 档, 由用户按实测结果再切到 full
function ResolvePerfMode(mode) {
    const arch = String((g_state.config && g_state.config.arch) || '');
    if (!mode || mode === 'auto') return (arch === 'arm64' || arch === 'arm') ? 'safe' : 'off';
    return mode;
}

function PerfModeLabel(effective) {
    if (effective === 'full') return '当前: 已启用(全部消息行)';
    if (effective === 'safe') return '当前: 已启用(仅工作步骤行)';
    return '当前: 未启用';
}

// 诊断日志: 同时写到主界面控制台和主进程日志(终端可见)
function PerfLog(msg) {
    console.info(msg);
    try { CallSys('renderer-log', msg); } catch (e) { }
}

function PerfWarn(msg) {
    console.warn(msg);
    try { CallSys('renderer-log', msg); } catch (e) { }
}

// 更新设置弹窗里的"当前: ..."状态行; hits 为 undefined 时只显示档位,
// null 表示还没打开会话
function UpdatePerfState(effective, hits) {
    const el = $('cfg-perf-render-state');
    if (!el) return;
    let text = PerfModeLabel(effective);
    if (hits === null) text += ' · 等待会话';
    else if (hits !== undefined) text += ' · 命中 ' + hits + ' 行';
    el.textContent = text;
}

// 选择器命中自检: dsh 升级后 DOM 层级可能变化, 命中数为 0 时在控制台告警,
// 避免优化"静默失效"。selector 必须是纯选择器(不能带声明块), 否则 querySelectorAll
// 会抛 SyntaxError, Electron 会在终端刷 GUEST_VIEW_MANAGER_CALL 错误
async function ProbePerfSelector(wv, selector, seq, docSeq) {
    if (seq !== g_state.perfCssSeq || docSeq !== g_state.perfDocSeq) return;
    try {
        // total 用于区分"dsh 结构变了"和"这轮对话本来就没有工作步骤"
        const info = await wv.executeJavaScript(
            '(() => ({ flow: !!document.querySelector("[data-chat-flow]"),' +
            ' total: document.querySelectorAll("[data-chat-flow] [data-chat-flow-key]:not([hidden])").length,' +
            ' hits: document.querySelectorAll(' + JSON.stringify(selector) + ').length }))()');
        if (seq !== g_state.perfCssSeq || docSeq !== g_state.perfDocSeq) return;
        const effective = ResolvePerfMode(g_state.perfMode);
        if (!info.flow) {
            UpdatePerfState(effective, null);
            PerfLog('perf-render: 已注入, 但当前还没有打开会话');
            return;
        }
        UpdatePerfState(effective, info.hits);
        PerfLog('perf-render: 命中 ' + info.hits + ' 个消息行(总行数 ' + info.total + ')');
        // safe 档在没有工作步骤的会话里命中 0 是正常的, 只有 full 档才能用
        // "总数>0 但命中 0" 判断选择器失效
        if (effective === 'full' && info.total > 0 && info.hits === 0) {
            PerfWarn('perf-render: 选择器未命中任何消息行, 渲染优化未生效');
        }
    } catch (e) {
        PerfLog('perf-render: 自检未能执行(' + e.message + ')');
    }
}

function WebviewUrl(wv) {
    try { return wv.getURL() || ''; } catch (e) { return ''; }  // 未 attached/未 dom-ready 时会抛错
}

// 应用(或关闭)渲染优化; 页面尚未加载时只记录档位, 由 dom-ready 事件再注入
async function ApplyPerfRender(mode) {
    const wv = $('dsh-webview');
    g_state.perfMode = mode || 'auto';
    const seq = ++g_state.perfCssSeq;
    const effective = ResolvePerfMode(g_state.perfMode);
    UpdatePerfState(effective);

    // 先移除上一次注入的样式(切换档位/关闭); 页面已重载时移除会失败, 忽略即可
    if (g_state.perfCssKey) {
        const old_key = g_state.perfCssKey;
        g_state.perfCssKey = null;
        try { await wv.removeInsertedCSS(old_key); } catch (e) { }
        if (seq !== g_state.perfCssSeq) return;  // 期间又切了档位, 交给最新一次调用
    }

    const page_url = WebviewUrl(wv);
    if (effective === 'off') {
        if (g_state.config) {
            PerfLog('perf-render: 未启用(档位=' + g_state.perfMode +
                ', 架构=' + (g_state.config.arch || '未知') + ')');
        } else {
            PerfLog('perf-render: 配置尚未加载, 暂不启用');
        }
        return;
    }
    if (!page_url) {
        PerfLog('perf-render: ' + effective + ' 已选, 等待 webview 加载后再注入');
        return;
    }

    try {
        const key = await wv.insertCSS(PERF_CSS[effective]);
        if (seq !== g_state.perfCssSeq) {  // 竞态: 期间档位又变了
            try { await wv.removeInsertedCSS(key); } catch (e) { }
            return;
        }
        g_state.perfCssKey = key;
        PerfLog('perf-render: ' + effective + ' 已应用(等待自检)');
        // 延迟自检: 刚注入时可能尚未打开会话, 因而没有消息行; 用文档序号判断
        // 页面是否已重载, 避免把脚本打到已销毁的旧上下文
        const docSeq = g_state.perfDocSeq;
        setTimeout(() => ProbePerfSelector(wv, PERF_SELECTOR[effective], seq, docSeq), 1500);
    } catch (e) {
        PerfWarn('perf-render 注入失败: ' + e.message);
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
        g_state.perfDocSeq++;  // 新文档, 让旧文档上排队/未完成的自检失效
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
