// 隔离世界 helper。
//
// 由宿主通过 CDP `Page.addScriptToEvaluateOnNewDocument { worldName: "lightr" }`
// 注入，也在当前文档上通过 `Page.createIsolatedWorld` + `Runtime.evaluate` 补跑。
// 这里的代码与页面主世界共享 DOM，但全局对象互不可见：页面读不到本世界的任何
// 标记，也篡改不了它们。
//
// 本文件只负责「通道就绪」：`__lightrSend` 由宿主 `Runtime.addBinding` 提供。
// 完整的 `__lightrAgent` 脚本包**不在**这里定义——它只在标签被授权读取后由
// 宿主懒安装（`snapshot::ensure_agent`），因此未共享的标签在隔离世界里不存在
// `__lightrAgent`。
(() => {
  if (globalThis.__lightrHelperReady) return;
  globalThis.__lightrHelperReady = true;
  try {
    globalThis.__lightrSend?.(
      JSON.stringify({ kind: "ready", href: location.href })
    );
  } catch (_) {}
})();
