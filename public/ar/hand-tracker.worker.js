let tracker;
const outputBatchRequested = typeof self.location?.href === "string" && new URL(self.location.href).searchParams.get("gpuOutputBatch") === "1";
let gpuOutput;
let initializationTail = Promise.resolve();
let activeSession = 0;

async function createTracker(maxHands) {
  if (outputBatchRequested && maxHands === 1) {
    const { installGpuOutputBatch } = await import(new URL('/ar/hand-tracker-output-batch.js', self.location.origin));
    gpuOutput = installGpuOutputBatch();
  }
  const assetRoot = new URL("/vendor/mediapipe/hand-landmarker/", self.location.origin);
  const { FilesetResolver, HandLandmarker } = await import(new URL("vision_bundle.mjs", assetRoot).href);
  const assets = await FilesetResolver.forVisionTasks(new URL("wasm", assetRoot).href);
  return HandLandmarker.createFromOptions(assets, {
    canvas: new OffscreenCanvas(1, 1),
    baseOptions: {
      delegate: "GPU",
      modelAssetPath: new URL("hand_landmarker-v1.task", assetRoot).href,
    },
    runningMode: "VIDEO",
    numHands: maxHands,
  });
}

self.onmessage = async ({ data }) => {
  if (data.kind === "start") {
    const { session, maxHands = 1 } = data;
    if (!Number.isSafeInteger(session) || session <= activeSession || (maxHands !== 1 && maxHands !== 2)) {
      self.postMessage({ kind: "error", session, message: "跟踪器会话或最大手数无效" });
      return;
    }
    activeSession = session;
    let finishInitialization;
    if (outputBatchRequested) {
      const previousInitialization = initializationTail;
      initializationTail = new Promise(resolve => { finishInitialization = resolve; });
      await previousInitialization;
      if (session !== activeSession) { finishInitialization(); return; }
    }
    tracker?.close();
    gpuOutput?.dispose();
    gpuOutput = undefined;
    tracker = undefined;
    try {
      const created = await createTracker(maxHands);
      if (session !== activeSession) {
        created.close();
        return;
      }
      tracker = created;
      self.postMessage({ kind: "ready", session, maxHands });
    } catch (error) {
      gpuOutput?.dispose();
      gpuOutput = undefined;
      if (session === activeSession) self.postMessage({ kind: "error", session, message: String(error) });
    } finally {
      finishInitialization?.();
    }
    return;
  }

  if (data.kind !== "frame") return;
  const { image, mediaTime, sequence, session } = data;
  try {
    if (session !== activeSession) return;
    if (!tracker) throw new Error("跟踪器 Worker 未就绪");
    gpuOutput?.beginFrame();
    const start = performance.now();
    const result = tracker.detectForVideo(image, mediaTime * 1000);
    const directStats = gpuOutput?.endFrame();
    self.postMessage({
      kind: "result",
      session,
      sequence,
      computeMs: performance.now() - start,
      directStats,
      landmarks: result.landmarks,
      handedness: result.handedness.map(hand => hand[0]?.categoryName ?? null),
    });
  } catch (error) {
    self.postMessage({ kind: "error", session, message: String(error) });
  } finally {
    gpuOutput?.endFrame();
    image.close();
  }
};
