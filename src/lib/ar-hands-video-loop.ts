import { createArActualFrameCapture } from "./ar-frame-admission.ts";
import type { ArVideoFrame } from "./ar-video-frame-loop.ts";

/** 沿用定时上限，准入后保留真实像素直到本次识别结束。 */
export function startArHandsVideoLoop(
  video: HTMLVideoElement,
  processFrame: (image?: VideoFrame, source?: ArVideoFrame) => Promise<void>,
  intervalMs: number,
  onError: (error: unknown) => void,
  shouldCapture?: () => boolean,
): () => void {
  const capture = createArActualFrameCapture();
  let stopped = false;
  let sequence = 0;
  let lastInferenceAt = Number.NEGATIVE_INFINITY;
  let requestId: number;

  async function loop(now: number) {
    if (stopped) return;
    if (video.readyState >= 2 && now - lastInferenceAt >= intervalMs && shouldCapture?.() !== false) {
      const image = capture(video);
      if (image !== null) {
        lastInferenceAt = now;
        try {
          const source = image ? {
            sequence: ++sequence,
            mediaTime: image.timestamp / 1_000_000,
            observedAt: performance.now(),
            width: image.displayWidth,
            height: image.displayHeight,
          } : undefined;
          await processFrame(image, source);
        } catch (error) {
          onError(error);
        } finally {
          image?.close();
        }
      }
    }
    if (!stopped) requestId = requestAnimationFrame(loop);
  }

  requestId = requestAnimationFrame(loop);
  return () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(requestId);
  };
}
