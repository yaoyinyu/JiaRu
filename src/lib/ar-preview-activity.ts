import { startArVideoFrameLoop } from "./ar-video-frame-loop.ts";

export interface ArPreviewTicket {
  epoch: number;
}

/** 离屏时仅观察真实视频帧，恢复后拒绝旧识别结果和恢复前画面。 */
export function createArPreviewActivity(video: HTMLVideoElement, options: {
  onSuspend(): void;
  onResume(): void;
  onIdleFrame(): void;
}) {
  let visible = true;
  let closed = false;
  let epoch = 0;
  let lastMediaTime: number | undefined;
  let stopIdleFrames: (() => void) | undefined;
  const observer = typeof IntersectionObserver === "function"
    ? new IntersectionObserver(entries => {
      if (closed) return;
      const entry = entries.find(item => item.target === video);
      if (!entry || entry.isIntersecting === visible) return;
      visible = entry.isIntersecting;
      epoch++;
      stopIdleFrames?.();
      stopIdleFrames = undefined;
      if (visible) {
        lastMediaTime = video.currentTime;
        options.onResume();
      } else {
        options.onSuspend();
        stopIdleFrames = startArVideoFrameLoop(video, async () => {
          if (!closed && !visible) options.onIdleFrame();
        });
      }
    })
    : undefined;
  observer?.observe(video);

  function canBegin(): boolean {
    return !closed && visible && video.currentTime !== lastMediaTime;
  }

  function begin(): ArPreviewTicket | undefined {
    if (!canBegin()) return;
    // 停住的同一画面只识别一次，避免旧结果持续刷新停帧保护时钟。
    lastMediaTime = video.currentTime;
    return { epoch };
  }

  function isCurrent(ticket: ArPreviewTicket | undefined) {
    return !!ticket && !closed && visible && ticket.epoch === epoch;
  }

  function close() {
    if (closed) return;
    closed = true;
    epoch++;
    observer?.disconnect();
    stopIdleFrames?.();
    stopIdleFrames = undefined;
  }

  return { canBegin, begin, isCurrent, close };
}
