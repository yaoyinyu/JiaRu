import { createArImageMotionEngine, type ArImageMotionWorkerRequest, type ArImageMotionWorkerPrune } from "../lib/ar-image-motion-worker.ts";
import type { ArImageMotionWorkerRelease, ArImageMotionWorkerReleased } from "../lib/ar-image-motion-worker-pool.ts";

const engine = createArImageMotionEngine();
self.onmessage = ({ data }: MessageEvent<ArImageMotionWorkerRequest | ArImageMotionWorkerPrune | ArImageMotionWorkerRelease>) => {
  if (data.type === "release_engine") {
    if (!Number.isSafeInteger(data.token) || data.token < 0) return;
    engine.clear();
    const response: ArImageMotionWorkerReleased = { type: "engine_released", token: data.token };
    self.postMessage(response);
  }
  else if (data.type === "prune") engine.prune(data);
  else self.postMessage(engine.handle(data));
};
