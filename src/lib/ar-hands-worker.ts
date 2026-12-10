import type { ArHandLandmark } from "./ar-hand-tracker";

export interface ArHandsOptions {
  maxNumHands: number;
  modelComplexity: number;
  minDetectionConfidence: number;
  minTrackingConfidence: number;
}

export interface ArHandsResults {
  multiHandLandmarks?: ArHandLandmark[][];
  multiHandWorldLandmarks?: ArHandLandmark[][];
  multiHandedness?: { label: "Left" | "Right" | null; score: number }[];
}

export interface ArHandsCompatibleTracker {
  initialize(): Promise<void>;
  setOptions(options: ArHandsOptions): void | Promise<void>;
  onResults(callback: (result: ArHandsResults) => void): void;
  send(data: { image: CanvasImageSource }): Promise<void>;
  close(): void;
}

let nextSession = 0;
const HANDS_PROGRAM_PRECOMPILE_ENABLED = process.env.NEXT_PUBLIC_AR_HANDS_PRECOMPILE === "1";

/** 同版 Hands 的后台入口；输入克隆归 Worker，原帧仍归相机循环。 */
export function createArHandsWorkerTracker(createFallback: () => Promise<ArHandsCompatibleTracker>) {
  if (typeof Worker === "undefined" || typeof VideoFrame === "undefined" || typeof OffscreenCanvas === "undefined") {
    throw new Error("当前浏览器未提供 Hands Worker 所需能力");
  }
  const worker = new Worker("/ar/hands-same-sdk.worker.js");
  const session = ++nextSession;
  let sequence = 0;
  let options: ArHandsOptions = { maxNumHands: 1, modelComplexity: 1, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 };
  let callback: (result: ArHandsResults) => void = () => {};
  let closed: Error | undefined;
  let workerError: Error | undefined;
  let initialized = false;
  let operationInProgress = false;
  let suppressResults = false;
  let fallback: ArHandsCompatibleTracker | undefined;
  let recovery: Promise<ArHandsCompatibleTracker> | undefined;
  let pending: { id: number; resolve(data: Record<string, unknown>): void; reject(error: Error): void } | undefined;

  function failWorker(error: Error) {
    if (workerError) return;
    workerError = error;
    worker.terminate();
    pending?.reject(error);
  }

  function exchange(kind: string, extra: object = {}, image?: VideoFrame) {
    if (closed || workerError) { image?.close(); return Promise.reject(closed ?? workerError); }
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => failWorker(new Error("Hands Worker 响应超时")), kind === "frame" ? 5_000 : 15_000);
      pending = {
        id,
        resolve(data) { clearTimeout(timer); pending = undefined; resolve(data); },
        reject(error) { clearTimeout(timer); pending = undefined; reject(error); },
      };
      try { worker.postMessage({ kind, session, id, ...extra, ...(image ? { image } : {}) }, image ? [image] : []); }
      catch (error) { image?.close(); failWorker(error instanceof Error ? error : new Error(String(error))); }
    });
  }

  worker.onmessage = ({ data }) => {
    if (closed || workerError || data?.session !== session || data?.id !== pending?.id) return;
    if (data.kind === "error") failWorker(new Error(String(data.message)));
    else pending?.resolve(data);
  };
  worker.onerror = event => failWorker(new Error(event.message || "Hands Worker 运行失败"));
  worker.onmessageerror = () => failWorker(new Error("Hands Worker 响应无法读取"));

  async function recover(error: unknown) {
    if (closed) throw closed;
    failWorker(error instanceof Error ? error : new Error(String(error)));
    recovery ??= createFallback().then(async tracker => {
      if (closed) { tracker.close(); throw closed; }
      fallback = tracker;
      tracker.onResults(result => { if (!closed && !suppressResults) callback(result); });
      await tracker.setOptions(options);
      if (closed) throw closed;
      return tracker;
    });
    return recovery;
  }

  async function run<T>(action: () => Promise<T>) {
    if (closed) throw closed;
    if (operationInProgress) throw new Error("Hands 已有进行中的请求");
    operationInProgress = true;
    try { return await action(); }
    finally { operationInProgress = false; }
  }

  async function initialize() {
    return run(async () => {
      if (initialized) return;
      try {
        const reply = await exchange("initialize", { options, precompile: HANDS_PROGRAM_PRECOMPILE_ENABLED });
        if (reply.kind !== "ready" || JSON.stringify(reply.options) !== JSON.stringify(options)) throw new Error("Hands Worker 初始化配置失配");
      } catch (error) { await recover(error); }
      if (closed) throw closed;
      initialized = true;
    });
  }

  async function setOptions(value: ArHandsOptions) {
    if (![1, 2].includes(value.maxNumHands) || value.modelComplexity !== 1 ||
        ![value.minDetectionConfidence, value.minTrackingConfidence].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) throw new Error("Hands 配置无效");
    if (closed) throw closed;
    if (!initialized && !operationInProgress) { options = { ...value }; return; }
    return run(async () => {
      options = { ...value };
      if (fallback) { await fallback.setOptions(options); return; }
      try {
        const reply = await exchange("configure", { options });
        if (reply.kind !== "configured" || JSON.stringify(reply.options) !== JSON.stringify(options)) throw new Error("Hands Worker 配置失配");
      } catch (error) { await recover(error); }
    });
  }

  async function processFrame(image: CanvasImageSource, warmup: boolean) {
    return run(async () => {
      if (!initialized) throw new Error("Hands Worker 未初始化");
      suppressResults = warmup;
      try {
      if (fallback) return await fallback.send({ image });
      let reply;
      try {
        const frame = image instanceof VideoFrame ? image.clone() : new VideoFrame(image, { timestamp: Math.round(performance.now() * 1_000) });
        reply = await exchange(warmup ? "warmup" : "frame", {}, frame);
        const result = reply.result as ArHandsResults | undefined;
        if (reply.kind !== "result" || !result || !Array.isArray(result.multiHandLandmarks) ||
            result.multiHandLandmarks.length > options.maxNumHands || result.multiHandLandmarks.some(hand =>
              !Array.isArray(hand) || hand.length !== 21 || hand.some(point => !point || ![point.x, point.y, point.z].every(Number.isFinite))) ||
            !Array.isArray(result.multiHandedness) || result.multiHandedness.length !== result.multiHandLandmarks.length ||
            result.multiHandedness.some(hand => !hand || !["Left", "Right", null].includes(hand.label) || !Number.isFinite(hand.score) || hand.score < 0 || hand.score > 1)) throw new Error("Hands Worker 结果无效");
      } catch (error) { const tracker = await recover(error); return await tracker.send({ image }); }
      if (!closed && !warmup) callback(reply.result as ArHandsResults);
      } finally { suppressResults = false; }
    });
  }

  function close() {
    if (closed) return;
    closed = new Error("Hands 会话已关闭");
    failWorker(closed);
    pending?.reject(closed);
    fallback?.close();
    callback = () => {};
  }

  return { initialize, setOptions,
    send: ({ image }: { image: CanvasImageSource }) => processFrame(image, false),
    // 相机新帧心跳仍在运行时完成首次着色器编译，预备结果不上屏。
    warmup: ({ image }: { image: CanvasImageSource }) => processFrame(image, true),
    onResults(value: typeof callback) { callback = value; }, close };
}
