let tracker;
let activeSession;
let busy = false;
let options;
let output;
let callbacks = 0;

function validateOptions(value) {
  if (!value || ![1, 2].includes(value.maxNumHands) || value.modelComplexity !== 1 ||
      ![value.minDetectionConfidence, value.minTrackingConfidence].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
    throw new Error("Hands Worker 配置无效");
  }
}

self.onmessage = async ({ data }) => {
  const { kind, session, id, image } = data ?? {};
  let ownsRequest = false;
  try {
    if (!Number.isSafeInteger(session) || session < 1 || !Number.isSafeInteger(id) || id < 1) throw new Error("Hands Worker 请求身份无效");
    if (busy || (activeSession !== undefined && session !== activeSession)) throw new Error("Hands Worker 请求冲突");
    busy = true;
    ownsRequest = true;
    if (kind === "initialize") {
      if (tracker) throw new Error("Hands Worker 已初始化");
      validateOptions(data.options);
      activeSession = session;
      importScripts("/vendor/mediapipe/hands/worker-v1/hands.js");
      tracker = new self.Hands({ locateFile: file => `/vendor/mediapipe/hands/${/hands_solution_(simd_)?wasm_bin\.js$/.test(file) ? "owned-v1/" : ""}${file}` });
      tracker.setOptions(data.options);
      tracker.onResults(result => {
        try {
          callbacks++;
          output = {
            multiHandLandmarks: result.multiHandLandmarks ?? [],
            multiHandWorldLandmarks: result.multiHandWorldLandmarks ?? [],
            multiHandedness: result.multiHandedness ?? [],
          };
        } finally {
          if (typeof result.image?.close === "function") result.image.close();
        }
      });
      await tracker.initialize();
      options = data.options;
      self.postMessage({ kind: "ready", session, id, options });
    } else if (kind === "configure") {
      if (!tracker) throw new Error("Hands Worker 未初始化");
      validateOptions(data.options);
      await tracker.setOptions(data.options);
      options = data.options;
      self.postMessage({ kind: "configured", session, id, options });
    } else if (kind === "frame" || kind === "warmup") {
      if (!tracker || !image || typeof image.close !== "function") throw new Error("Hands Worker 输入帧无效");
      Object.defineProperties(image, { width: { value: image.displayWidth }, height: { value: image.displayHeight } });
      output = undefined;
      callbacks = 0;
      await tracker.send({ image });
      if (callbacks !== 1 || !output) throw new Error("Hands Worker 结果数异常");
      self.postMessage({ kind: "result", session, id, result: output });
    } else throw new Error("Hands Worker 操作无效");
  } catch (error) {
    self.postMessage({ kind: "error", session, id, message: error instanceof Error ? error.message : String(error) });
  } finally {
    if (typeof image?.close === "function") image.close();
    if (ownsRequest) busy = false;
  }
};
