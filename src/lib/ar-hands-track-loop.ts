import { startArTrackFrameLoop, type ArCapturedFrame } from "./ar-video-frame-loop.ts";

/** 直接消费轨道原生帧；读帧失败时等当前处理结束，再回到视频元素路径。 */
export function startArHandsTrackLoop(
  track: MediaStreamTrack,
  processFrame: (frame: ArCapturedFrame) => Promise<void>,
  startFallback: () => () => void,
): () => void {
  let stopped = false;
  let fallingBack = false;
  let stopTrack: (() => void) | undefined;
  let stopFallback: (() => void) | undefined;
  let active: Promise<void> | undefined;

  function fallback() {
    if (stopped || fallingBack) return;
    fallingBack = true;
    stopTrack?.();
    const settling = active;
    void (async () => {
      try { await settling; } catch { /* 当前帧终态由调用方记录。 */ }
      if (!stopped) stopFallback = startFallback();
    })();
  }

  try {
    stopTrack = startArTrackFrameLoop(track, async frame => {
      if (stopped || fallingBack) return;
      const work = Promise.resolve().then(() => processFrame(frame));
      active = work;
      try { await work; } catch { fallback(); }
      finally { if (active === work) active = undefined; }
    }, fallback);
  } catch { fallback(); }
  if (!stopTrack) fallback();

  return () => {
    if (stopped) return;
    stopped = true;
    stopTrack?.();
    stopFallback?.();
  };
}
