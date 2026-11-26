// 隔离世界 helper（第一版）。
//
// 由宿主通过 CDP `Page.addScriptToEvaluateOnNewDocument { worldName: "lightr" }`
// 注入，也在当前文档上通过 `Page.createIsolatedWorld` + `Runtime.evaluate` 补跑。
// 这里的代码与页面主世界共享 DOM，但全局对象互不可见：页面读不到
// `__lightrAgent`，也篡改不了它。
//
// read-grant 会把完整构建产物接到同一注入位；本版本的 helper 只证明通道成立。
(() => {
  if (globalThis.__lightrAgent) return;
  globalThis.__lightrAgent = Object.freeze({
    version: 1,
    marker: "lightr",
    ping: () => "pong",
  });
  try {
    globalThis.__lightrSend?.(
      JSON.stringify({ kind: "ready", href: location.href })
    );
  } catch (_) {}
})();
