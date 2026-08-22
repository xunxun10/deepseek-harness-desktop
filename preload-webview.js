// 为 dsh Web UI(guest webview)补齐 AbortSignal.any。
// 该 API 需 Chromium >= 114, 而项目用 Electron 22(Chromium 108) 不支持,
// dsh 0.1.x 前端 bundle 会调用它, 缺省时报 "AbortSignal.any is not a function"。
// 此 preload 在 webview 页面加载前运行, 原生支持时(未来升级 Electron)自动跳过。
(function () {
  if (typeof window === 'undefined') return;
  var AS = window.AbortSignal;
  if (!AS || typeof AS.any === 'function') return;

  // 规范语义: 入参为可迭代的 AbortSignal 集合, 返回新 signal;
  // 当任一入参 signal abort 时, 新 signal 同步 abort 并透传其 reason(取最先 abort 者)。
  AS.any = function (signals) {
    var ctrl = new AbortController();
    var list = Array.from(signals || []);
    var done = false;
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (!s) continue;
      if (s.aborted) { done = true; ctrl.abort(s.reason); break; }
      if (typeof s.addEventListener === 'function') {
        (function (sig) {
          sig.addEventListener('abort', function () {
            if (done) return;
            done = true;
            ctrl.abort(sig.reason);
          }, { once: true });
        })(s);
      }
    }
    return ctrl.signal;
  };
})();