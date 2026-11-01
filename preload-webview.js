// 为 dsh Web UI 补齐 Electron 28(Chromium 120) 缺少的 Web API。
//
// 1) Chromium 130 之前不解析非特殊 scheme 的 authority:
//    new URL('dsh-resource://file/...').hostname 为空, dsh 的
//    dsh-client-resources.protocolOf() 依赖 hostname, 导致文件预览提示
//    "文件资源服务不可用"。
// 2) dsh 0.2.x 内置的 PDF.js 6.3.289 还使用了 Chromium 130+ 才有的 API:
//    Iterator、Promise.try、URL.parse、RegExp.escape、Response/Blob.bytes、
//    Uint8Array.toHex/fromBase64/toBase64、Map.getOrInsertComputed、
//    Set.prototype.intersection、ReadableStream 异步迭代等。缺失时 PDF 预览
//    会直接报错(例如 "Iterator is not defined")。
//
// 项目为兼容 UOS V20(glibc 2.28)固定 Electron 28, 因此在这里统一补齐。
// 升级到 Electron 33+(Chromium >=130)后, 大部分补丁会自动跳过, 可逐步删除。
//
// preload 运行在隔离世界, 直接修改 window 对页面不可见, 因此向页面插入
// <script>, 让补丁在主世界、dsh 模块启动之前执行; 同时修补 Blob, 使 dsh
// 从 Blob 创建的 PDF Worker 也能带上同一份补丁。
(function () {
    function install() {
        var g = typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this);
        if (!g) return;

        // ---------- 非特殊 scheme 的 authority 解析 ----------
        // 仅修补 "非特殊 scheme + hostname 为空 + pathname 以 // 开头" 的地址;
        // http/https/ws/wss/ftp/file 等特殊 scheme 与无 authority 的地址保持原样。
        try {
            var NativeURL = g.URL;
            var SPECIAL = ['http:', 'https:', 'ws:', 'wss:', 'ftp:', 'file:'];
            if (typeof NativeURL === 'function' && new NativeURL('foo://bar/baz').hostname === '') {
                var AUTHORITY = /^\/\/([^/?#]*)/;
                var splitAuthority = function (authority) {
                    var host = authority;
                    var at = authority.lastIndexOf('@');
                    if (at >= 0) host = authority.slice(at + 1);
                    var hostname = host;
                    if (host.charAt(0) === '[') {
                        // IPv6: [::1]:8080
                        var close = host.indexOf(']');
                        hostname = close >= 0 ? host.slice(0, close + 1) : host;
                    } else {
                        var colon = host.lastIndexOf(':');
                        if (colon > 0) hostname = host.slice(0, colon);
                    }
                    return { host: host, hostname: hostname };
                };
                var PatchedURL = function PatchedURL(url, base) {
                    if (!(this instanceof PatchedURL)) {
                        throw new TypeError("Failed to construct 'URL': Please use the 'new' operator.");
                    }
                    var u = new NativeURL(url, base);
                    if (u.hostname === '' && SPECIAL.indexOf(u.protocol) < 0) {
                        var m = AUTHORITY.exec(u.pathname);
                        if (m !== null) {
                            var parts = splitAuthority(m[1]);
                            var rest = u.pathname.slice(m[0].length);
                            Object.defineProperty(u, 'hostname', { value: parts.hostname.toLowerCase(), configurable: true });
                            Object.defineProperty(u, 'host', { value: parts.host.toLowerCase(), configurable: true });
                            Object.defineProperty(u, 'pathname', { value: rest, configurable: true });
                        }
                    }
                    return u;
                };
                PatchedURL.prototype = NativeURL.prototype;
                try { Object.setPrototypeOf(PatchedURL, NativeURL); } catch (e) { /* 继承静态方法 */ }
                Object.defineProperty(g, 'URL', { value: PatchedURL, configurable: true, writable: true });
            }
        } catch (e) { /* 忽略, 不影响其他补丁 */ }

        // ---------- URL.parse (Chromium 126+) ----------
        if (typeof g.URL === 'function' && typeof g.URL.parse !== 'function') {
            g.URL.parse = function (url, base) {
                try { return new g.URL(url, base); } catch (e) { return null; }
            };
        }

        // ---------- Promise.try (Chromium 128+) ----------
        if (typeof g.Promise === 'function' && typeof g.Promise.try !== 'function') {
            g.Promise.try = function (fn) {
                var args = Array.prototype.slice.call(arguments, 1);
                var P = this || g.Promise;
                return new P(function (resolve, reject) {
                    try { resolve(fn.apply(void 0, args)); } catch (e) { reject(e); }
                });
            };
        }

        // ---------- RegExp.escape (Chromium 136+) ----------
        if (typeof g.RegExp === 'function' && typeof g.RegExp.escape !== 'function') {
            g.RegExp.escape = function (input) {
                return String(input).replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
            };
        }

        // ---------- Body.bytes (Response/Request/Blob, Chromium 125+) ----------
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

        // ---------- Uint8Array hex/base64 (Chromium 131+) ----------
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

        // ---------- Map/WeakMap getOrInsert* (Chromium 140+) ----------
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

        // ---------- Set.prototype 集合运算 (Chromium 122+) ----------
        if (typeof g.Set === 'function' && g.Set.prototype) {
            var setMethods = {
                union: function (other) { var out = new g.Set(this); for (var v of other) out.add(v); return out; },
                intersection: function (other) { var out = new g.Set(); for (var v of this) if (other.has(v)) out.add(v); return out; },
                difference: function (other) { var out = new g.Set(); for (var v of this) if (!other.has(v)) out.add(v); return out; },
                symmetricDifference: function (other) {
                    var out = new g.Set();
                    for (var v of this) if (!other.has(v)) out.add(v);
                    for (var v of other) if (!this.has(v)) out.add(v);
                    return out;
                },
                isSubsetOf: function (other) { for (var v of this) if (!other.has(v)) return false; return true; },
                isSupersetOf: function (other) { for (var v of other) if (!this.has(v)) return false; return true; },
                isDisjointFrom: function (other) { for (var v of this) if (other.has(v)) return false; return true; }
            };
            for (var name in setMethods) {
                if (typeof g.Set.prototype[name] !== 'function') {
                    Object.defineProperty(g.Set.prototype, name, { configurable: true, writable: true, value: setMethods[name] });
                }
            }
        }

        // ---------- Iterator 全局 (Chromium 122+) ----------
        // PDF.js 在模块顶层访问 Iterator.prototype.join, 缺失会直接抛
        // "Iterator is not defined"。这里把 Iterator.prototype 指向 V8 的
        // 原生 %IteratorPrototype% (通过 generator 取得), 并在其上补 join,
        // 使生成器/数组迭代器等真实迭代器也能使用。
        if (typeof g.Iterator === 'undefined') {
            var iteratorProto = null;
            try {
                // %IteratorPrototype%: 数组迭代器原型的上一级; 生成器、Set/Map
                // 迭代器等也共享该原型。
                var arrayIterProto = Object.getPrototypeOf([][Symbol.iterator]());
                iteratorProto = Object.getPrototypeOf(arrayIterProto) || arrayIterProto;
            } catch (e) { /* ignore */ }
            if (!iteratorProto) iteratorProto = {};
            if (typeof iteratorProto.join !== 'function') {
                Object.defineProperty(iteratorProto, 'join', {
                    configurable: true,
                    writable: true,
                    value: function (sep) { return Array.prototype.join.call(Array.from(this), sep); }
                });
            }
            var Iterator = function Iterator() {};
            Iterator.prototype = iteratorProto;
            Object.defineProperty(g, 'Iterator', { configurable: true, writable: true, value: Iterator });
        } else if (typeof g.Iterator.prototype.join !== 'function') {
            g.Iterator.prototype.join = function (sep) { return Array.from(this).join(sep); };
        }

        // ---------- ReadableStream 异步迭代 (Chromium 124+) ----------
        if (typeof g.ReadableStream === 'function' && g.ReadableStream.prototype &&
            typeof g.ReadableStream.prototype[Symbol.asyncIterator] !== 'function') {
            var asyncIterator = function () {
                var reader = this.getReader();
                var iter = {
                    next: function () {
                        return reader.read().then(function (r) {
                            return r.done ? { done: true, value: undefined } : { done: false, value: r.value };
                        });
                    },
                    return: function (value) {
                        try { reader.releaseLock(); } catch (e) { /* ignore */ }
                        return Promise.resolve({ done: true, value: value });
                    },
                    throw: function (err) {
                        try { reader.releaseLock(); } catch (e) { /* ignore */ }
                        return Promise.reject(err);
                    }
                };
                iter[Symbol.asyncIterator] = function () { return this; };
                return iter;
            };
            Object.defineProperty(g.ReadableStream.prototype, Symbol.asyncIterator, {
                configurable: true, writable: true, value: asyncIterator
            });
            if (typeof g.ReadableStream.prototype.values !== 'function') {
                Object.defineProperty(g.ReadableStream.prototype, 'values', {
                    configurable: true, writable: true, value: asyncIterator
                });
            }
        }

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
})();
