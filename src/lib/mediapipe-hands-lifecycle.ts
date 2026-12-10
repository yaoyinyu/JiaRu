import { resolveMediaPipeHandsAsset } from "./mediapipe-hands-assets.ts";

/** SDK 关闭后仍可能保留注册回调；会话结束时切断回调对页面和纹理的引用。 */
export function bindMediaPipeHandsResults<Result>(
  tracker: { onResults(callback: (result: Result) => void): void },
  listener: (result: Result) => void,
): () => void {
  let current: typeof listener | undefined = listener;
  tracker.onResults(result => current?.(result));
  return () => { current = undefined; };
}

/** SDK 每次初始化会追加加载节点；加载完成后移除节点，保留已执行的运行时。 */
export async function initializeMediaPipeHands(
  tracker: { initialize(): Promise<void> },
  ownerDocument: Document = document,
): Promise<void> {
  const Observer = ownerDocument.defaultView?.MutationObserver;
  if (!Observer) return tracker.initialize();

  const sources = new Set([
    "hands_solution_packed_assets_loader.js",
    "hands_solution_simd_wasm_bin.js",
    "hands_solution_wasm_bin.js",
  ].map(name => new URL(resolveMediaPipeHandsAsset(name), ownerDocument.baseURI).href));
  const observed = new WeakSet<HTMLScriptElement>();
  const watch = (records: MutationRecord[]) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1 || (node as Element).tagName !== "SCRIPT") continue;
        const script = node as HTMLScriptElement;
        if (!sources.has(script.src) || observed.has(script)) continue;
        observed.add(script);
        const release = () => {
          script.removeEventListener("load", release);
          script.removeEventListener("error", release);
          script.remove();
        };
        script.addEventListener("load", release, { once: true });
        script.addEventListener("error", release, { once: true });
      }
    }
  };
  const observer = new Observer(watch);
  observer.observe(ownerDocument.body, { childList: true });
  try {
    await tracker.initialize();
  } finally {
    // 初始化失败时，已经追加的其他脚本仍可在各自加载结束后释放。
    watch(observer.takeRecords());
    observer.disconnect();
  }
}
