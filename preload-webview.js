// 为 dsh Web UI 补齐当前 Electron 内核仍缺少的 Web API。
// 项目为兼容 UOS V20(glibc 2.28)使用 Electron 33(Chromium 130; 同时满足 dsh 0.3
// 菜单所需的 CSS Anchor Positioning)。以下仅保留 Chromium 130 仍缺失、且 dsh 0.3
// 内置 PDF.js 会用到的 API; 新内核已原生支持时对应补丁会自动跳过:
//   - RegExp.escape (Chromium 136+)
//   - Response/Request/Blob.bytes
//   - Uint8Array hex/base64 (fromHex/fromBase64/toHex/toBase64)
//   - Map/WeakMap getOrInsert/getOrInsertComputed
// 这些补丁集中在 preload 隔离世界中, 需要插入页面主世界、dsh 模块启动之前执行;
// 同时修补 Blob, 使 dsh 从 Blob 创建的 PDF Worker 也能带上同一份补丁。
//
// 此外为 dsh 右侧终端(xterm.js)补齐复制/粘贴: xterm 会拦截 Ctrl+C 作为中断
// 字符发给终端, 且 Electron 没有默认右键菜单; 这里在主世界监听终端内的
// 复制/粘贴快捷键与右键菜单, 通过 contextBridge + IPC 读写剪贴板和弹出原生菜单。
(function () {
    function install() {
        var g = typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this);
        if (!g) return;

        // ---------- RegExp.escape (Chromium 136+) ----------
        if (typeof g.RegExp === 'function' && typeof g.RegExp.escape !== 'function') {
            g.RegExp.escape = function (input) {
                return String(input).replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
            };
        }

        // ---------- Body.bytes (Chromium 130 仍缺失) ----------
        var defineBytes = function (proto) {
            if (!proto || typeof proto.bytes === 'function') return;
            Object.defineProperty(proto, 'bytes', {
                configurable: true,
                writable: true,
                value: function bytes() {
                    return Promise.resolve(this.arrayBuffer()).then(function (buf) {
                        return new Uint8Array(buf);
                    });
                }
            });
        };
        if (typeof g.Response === 'function') defineBytes(g.Response.prototype);
        if (typeof g.Request === 'function') defineBytes(g.Request.prototype);
        if (typeof g.Blob === 'function') defineBytes(g.Blob.prototype);

        // ---------- Uint8Array hex/base64 (Chromium 130 仍缺失) ----------
        var u8 = g.Uint8Array;
        if (u8) {
            var toHex = function () {
                var out = '';
                for (var i = 0; i < this.length; i++) out += (this[i] < 16 ? '0' : '') + this[i].toString(16);
                return out;
            };
            var fromHex = function (hex) {
                var s = String(hex);
                if (s.length % 2 !== 0) throw new SyntaxError('Invalid hex string');
                var out = new u8(s.length / 2);
                for (var i = 0; i < out.length; i++) {
                    var b = parseInt(s.slice(i * 2, i * 2 + 2), 16);
                    if (Number.isNaN(b)) throw new SyntaxError('Invalid hex string');
                    out[i] = b;
                }
                return out;
            };
            var toBase64 = function () {
                var binary = '';
                var chunk = 0x8000;
                for (var i = 0; i < this.length; i += chunk) {
                    binary += String.fromCharCode.apply(null, this.subarray(i, i + chunk));
                }
                return g.btoa(binary);
            };
            var fromBase64 = function (base64) {
                var binary = g.atob(String(base64));
                var out = new u8(binary.length);
                for (var i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
                return out;
            };
            if (typeof u8.fromHex !== 'function') u8.fromHex = fromHex;
            if (typeof u8.fromBase64 !== 'function') u8.fromBase64 = fromBase64;
            if (typeof u8.prototype.toHex !== 'function') {
                Object.defineProperty(u8.prototype, 'toHex', { configurable: true, writable: true, value: toHex });
            }
            if (typeof u8.prototype.toBase64 !== 'function') {
                Object.defineProperty(u8.prototype, 'toBase64', { configurable: true, writable: true, value: toBase64 });
            }
        }

        // ---------- Map/WeakMap getOrInsert* (Chromium 130 仍缺失) ----------
        var installMapMethods = function (ctor) {
            if (typeof ctor !== 'function' || !ctor.prototype) return;
            if (typeof ctor.prototype.getOrInsert !== 'function') {
                Object.defineProperty(ctor.prototype, 'getOrInsert', {
                    configurable: true,
                    writable: true,
                    value: function (key, value) {
                        if (!this.has(key)) this.set(key, value);
                        return this.get(key);
                    }
                });
            }
            if (typeof ctor.prototype.getOrInsertComputed !== 'function') {
                Object.defineProperty(ctor.prototype, 'getOrInsertComputed', {
                    configurable: true,
                    writable: true,
                    value: function (key, callback) {
                        if (!this.has(key)) this.set(key, callback(key));
                        return this.get(key);
                    }
                });
            }
        };
        if (typeof g.Map === 'function') installMapMethods(g.Map);
        if (typeof g.WeakMap === 'function') installMapMethods(g.WeakMap);

        // ---------- 让 Blob 创建的 PDF Worker 也带上补丁 ----------
        // dsh 把 PDF.js worker 源码放进 Blob 后 new Worker(blobUrl, {type:'module'}),
        // Worker 是独立全局, 页面补丁不会自动生效。这里在 Blob 内容前拼接同一份
        // 补丁源码; worker 中 typeof window === 'undefined', 不会再次修补 Blob。
        var polyfillSource = '(' + install.toString() + ')();';
        if (typeof window !== 'undefined' && typeof g.Blob === 'function' && !g.Blob.__dshCompatPatched) {
            var NativeBlob = g.Blob;
            var PatchedBlob = function Blob(parts, options) {
                if (options && /(?:java|ecma)script/i.test(options.type || '') && Array.isArray(parts)) {
                    var isPdfWorker = parts.some(function (p) {
                        return typeof p === 'string' && p.indexOf('pdfjsWorker') !== -1;
                    });
                    if (isPdfWorker) parts = [polyfillSource].concat(parts);
                }
                return new NativeBlob(parts, options);
            };
            PatchedBlob.prototype = NativeBlob.prototype;
            try { Object.setPrototypeOf(PatchedBlob, NativeBlob); } catch (e) { /* ignore */ }
            Object.defineProperty(PatchedBlob, '__dshCompatPatched', { value: true });
            try { Object.defineProperty(g, 'Blob', { configurable: true, writable: true, value: PatchedBlob }); } catch (e) { /* ignore */ }
        }
    }

    var source = '(' + install.toString() + ')();';

    function inject() {
        try {
            var script = document.createElement('script');
            script.textContent = source;
            (document.head || document.documentElement).appendChild(script);
            script.remove();
        } catch (e) { /* 文档尚未就绪或页面 CSP 拦截时忽略 */ }
    }

    if (document.documentElement) inject();
    else {
        var observer = new MutationObserver(function () {
            if (document.documentElement) {
                observer.disconnect();
                inject();
            }
        });
        observer.observe(document, { childList: true, subtree: true });
    }

    // ============================================================
    // dsh 右侧终端(xterm.js): 复制 / 粘贴 / 右键菜单
    // ============================================================
    var electron = null;
    try { electron = require('electron'); } catch (e) { /* 非 Electron 环境忽略 */ }

    if (electron && electron.ipcRenderer && electron.contextBridge) {
        var ipcRenderer = electron.ipcRenderer;

        // 暴露给页面主世界的桥接(只提供终端剪贴板读写)
        electron.contextBridge.exposeInMainWorld('__dshDesktopTerminal', {
            writeClipboard: function (text) {
                ipcRenderer.send('dsh-terminal-clipboard-write', String(text == null ? '' : text));
            },
            readClipboard: function () {
                var text = ipcRenderer.sendSync('dsh-terminal-clipboard-read');
                return typeof text === 'string' ? text : '';
            }
        });

        // 注入主世界: clipboardData 等事件自定义属性只在同一 JS 世界内可见,
        // 因此合成 copy/paste 事件必须在页面主世界派发, 不能放在 preload 隔离世界。
        function installTerminal() {
            if (window.__dshDesktopTerminalInstalled) return;
            var bridge = window.__dshDesktopTerminal;
            if (!bridge) return;
            window.__dshDesktopTerminalInstalled = true;

            var isMac = /Mac/i.test(navigator.platform || navigator.userAgent || '');
            var selectMouseDownTerm = null;
            var contextMenu = null;
            var contextMenuCleanup = null;

            function findTerminal(target) {
                var el = target;
                if (el && el.nodeType !== 1) el = el.parentElement;
                if (el && el.closest) {
                    var term = el.closest('.xterm');
                    if (term) return term;
                }
                var active = document.activeElement;
                if (active && active.nodeType === 1 && active.closest) {
                    return active.closest('.xterm');
                }
                return null;
            }

            // 触发 xterm 自身的 copy 监听, 读取其内部选区文本
            function readSelection(term) {
                var out = '';
                try {
                    var ev = new Event('copy', { bubbles: false, cancelable: true });
                    Object.defineProperty(ev, 'clipboardData', {
                        configurable: true,
                        value: {
                            setData: function (type, value) {
                                if (typeof value === 'string') out = value;
                            }
                        }
                    });
                    term.dispatchEvent(ev);
                } catch (e) { /* 忽略 */ }
                return out;
            }

            // 合成 paste 事件交给 xterm 处理(支持 bracketed paste 等终端模式)
            function pasteText(term, text) {
                if (!term || typeof text !== 'string' || !text) return;
                var ta = term.querySelector('.xterm-helper-textarea');
                try {
                    var ev = new Event('paste', { bubbles: true, cancelable: true });
                    Object.defineProperty(ev, 'clipboardData', {
                        configurable: true,
                        value: {
                            types: ['text/plain'],
                            getData: function (type) {
                                return !type || type === 'text/plain' || type === 'text' ? text : '';
                            }
                        }
                    });
                    (ta || term).dispatchEvent(ev);
                } catch (e) { /* 忽略 */ }
            }

            function stopEvent(e) {
                e.preventDefault();
                e.stopImmediatePropagation();
                e.stopPropagation();
            }

            function closeContextMenu() {
                if (!contextMenu) return;
                try {
                    if (contextMenu.parentNode) contextMenu.parentNode.removeChild(contextMenu);
                } catch (e) { /* 忽略 */ }
                contextMenu = null;
                if (contextMenuCleanup) {
                    try { contextMenuCleanup(); } catch (e) { /* 忽略 */ }
                    contextMenuCleanup = null;
                }
            }

            function makeMenuButton(label, enabled, action) {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.textContent = label;
                btn.disabled = !enabled;
                btn.style.cssText =
                    'display:block;width:100%;box-sizing:border-box;margin:0;padding:5px 10px;' +
                    'border:0;border-radius:4px;background:transparent;color:inherit;font:inherit;' +
                    'font-size:13px;line-height:20px;text-align:left;white-space:nowrap;' +
                    'cursor:default;user-select:none;outline:none;' +
                    (enabled ? '' : 'opacity:0.45;');
                // 点击菜单项不抢走终端焦点, 粘贴后可直接继续输入
                btn.addEventListener('mousedown', function (ev) {
                    ev.preventDefault();
                });
                if (enabled) {
                    btn.addEventListener('mouseenter', function () {
                        btn.style.background = 'var(--dsw-alias-bg-l2, rgba(127,127,127,0.18))';
                    });
                    btn.addEventListener('mouseleave', function () {
                        btn.style.background = 'transparent';
                    });
                    btn.addEventListener('click', function (ev) {
                        ev.preventDefault();
                        ev.stopPropagation();
                        closeContextMenu();
                        try { action(); } catch (e) { /* 忽略 */ }
                    });
                }
                return btn;
            }

            // 自绘紧凑右键菜单: Windows 原生 Menu 会预留图标/勾选列, 左侧空白过大
            function showContextMenu(term, x, y, selectedText) {
                closeContextMenu();
                var clipboardText = bridge.readClipboard();
                var menu = document.createElement('div');
                menu.className = 'dsh-terminal-context-menu';
                menu.setAttribute('role', 'menu');
                menu.style.cssText =
                    'position:fixed;z-index:2147483647;box-sizing:border-box;min-width:76px;' +
                    'margin:0;padding:3px;border:0.5px solid var(--dsw-alias-border-l3, rgba(0,0,0,0.16));' +
                    'border-radius:6px;background:var(--dsw-alias-bg-layer-1, #fff);' +
                    'color:var(--dsw-alias-label-primary, #1f2329);box-shadow:0 4px 16px rgba(0,0,0,0.18);' +
                    'font-family:inherit;font-size:13px;line-height:20px;visibility:hidden;left:-9999px;top:-9999px;';
                menu.appendChild(makeMenuButton('复制', !!selectedText, function () {
                    if (selectedText) bridge.writeClipboard(selectedText);
                }));
                menu.appendChild(makeMenuButton('粘贴', !!clipboardText, function () {
                    var text = bridge.readClipboard();
                    if (text) pasteText(term, text);
                }));
                menu.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
                menu.addEventListener('contextmenu', function (ev) {
                    ev.preventDefault();
                    ev.stopPropagation();
                });
                (document.body || document.documentElement).appendChild(menu);
                contextMenu = menu;

                var rect = menu.getBoundingClientRect();
                var maxX = Math.max(4, window.innerWidth - rect.width - 4);
                var maxY = Math.max(4, window.innerHeight - rect.height - 4);
                menu.style.left = Math.max(4, Math.min(x, maxX)) + 'px';
                menu.style.top = Math.max(4, Math.min(y, maxY)) + 'px';
                menu.style.visibility = 'visible';

                var onOutsideMouseDown = function (ev) {
                    if (menu.contains(ev.target)) return;
                    closeContextMenu();
                };
                var onClose = function () { closeContextMenu(); };
                // 只监听窗口失焦; 不能用捕获阶段, 否则点击菜单按钮时
                // 终端 textarea 的 blur 会冒泡(捕获)到 window, 在 click 前
                // 就把菜单移除, 导致「复制/粘贴」点击失效。
                var onWindowBlur = function (ev) {
                    if (ev.target === window) closeContextMenu();
                };
                window.addEventListener('mousedown', onOutsideMouseDown, true);
                window.addEventListener('wheel', onClose, true);
                window.addEventListener('resize', onClose, true);
                window.addEventListener('blur', onWindowBlur);
                contextMenuCleanup = function () {
                    window.removeEventListener('mousedown', onOutsideMouseDown, true);
                    window.removeEventListener('wheel', onClose, true);
                    window.removeEventListener('resize', onClose, true);
                    window.removeEventListener('blur', onWindowBlur);
                };
            }

            window.addEventListener('keydown', function (e) {
                if (contextMenu && e.key === 'Escape') {
                    stopEvent(e);
                    closeContextMenu();
                    return;
                }
                if (e.isComposing || e.altKey) return;
                var mod = isMac ? e.metaKey : e.ctrlKey;
                if (!mod) return;
                var key = e.key ? e.key.toLowerCase() : '';
                var code = e.code || '';
                var isCopy = code === 'KeyC' || key === 'c';
                var isPaste = code === 'KeyV' || key === 'v';
                if (!isCopy && !isPaste) return;
                var term = findTerminal(e.target);
                if (!term) return;

                if (isCopy) {
                    var text = readSelection(term);
                    if (!text) return; // 无选区时保留 Ctrl+C 发送中断(SIGINT)的原行为
                    stopEvent(e);
                    bridge.writeClipboard(text);
                    return;
                }
                // Ctrl+V / Ctrl+Shift+V(macOS: Cmd+V): xterm 默认会把 Ctrl+V 当控制字符发给终端
                stopEvent(e);
                if (e.repeat) return;
                var clip = bridge.readClipboard();
                if (clip) pasteText(term, clip);
            }, true);

            window.addEventListener('contextmenu', function (e) {
                var term = findTerminal(e.target);
                if (!term) return;
                var text = readSelection(term);
                e.preventDefault();
                showContextMenu(term, e.clientX, e.clientY, text);
            }, true);

            // 选中即复制: 鼠标在终端屏幕区域按下并在松开后读取选区写入剪贴板
            function terminalFromScreenTarget(target) {
                var el = target;
                if (el && el.nodeType !== 1) el = el.parentElement;
                if (!el || !el.closest) return null;
                var screen = el.closest('.xterm-screen');
                return screen ? screen.closest('.xterm') : null;
            }

            window.addEventListener('mousedown', function (e) {
                if (e.button !== 0) {
                    selectMouseDownTerm = null;
                    return;
                }
                selectMouseDownTerm = terminalFromScreenTarget(e.target);
            }, true);

            window.addEventListener('mouseup', function (e) {
                if (e.button !== 0) return;
                var term = selectMouseDownTerm;
                selectMouseDownTerm = null;
                if (!term || !term.isConnected) return;
                var text = readSelection(term);
                if (text) bridge.writeClipboard(text);
            }, false);
        }

        var terminalSource = '(' + installTerminal.toString() + ')();';
        function injectTerminal() {
            try {
                var script = document.createElement('script');
                script.textContent = terminalSource;
                (document.head || document.documentElement).appendChild(script);
                script.remove();
            } catch (e) { /* 文档尚未就绪或页面 CSP 拦截时忽略 */ }
        }

        if (document.documentElement) injectTerminal();
        else {
            var terminalObserver = new MutationObserver(function () {
                if (document.documentElement) {
                    terminalObserver.disconnect();
                    injectTerminal();
                }
            });
            terminalObserver.observe(document, { childList: true, subtree: true });
        }
    }
})();
