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
  let awaitingResumedSource = false;
  let resumeSourceTimestamp: number | undefined;
  let stopIdleFrames: (() => void) | undefined;
  const observer = typeof IntersectionObserver === "function"
    ? new IntersectionObserver(entries => {
      // 一次通知可包含滚出、滚回的多条记录；依次处理以拒绝旧票据并恢复新帧。
      for (const entry of entries) {
        if (closed) return;
        if (entry.target !== video || entry.isIntersecting === visible) continue;
        visible = entry.isIntersecting;
        epoch++;
        stopIdleFrames?.();
        stopIdleFrames = undefined;
        if (visible) {
          lastMediaTime = video.currentTime;
          awaitingResumedSource = true;
          resumeSourceTimestamp = undefined;
          options.onResume();
        } else {
          options.onSuspend();
          stopIdleFrames = startArVideoFrameLoop(video, async () => {
            if (!closed && !visible) options.onIdleFrame();
          });
        }
      }
    })
    : undefined;
  observer?.observe(video);

  function canBegin(): boolean {
    return !closed && visible && video.currentTime !== lastMediaTime;
  }

  function begin(sourceTimestamp?: number): ArPreviewTicket | undefined {
    if (!canBegin()) return;
    if (sourceTimestamp !== undefined) {
      if (!Number.isFinite(sourceTimestamp)) return;
      if (awaitingResumedSource) {
        // 播放时钟可能先于像素前进；先记录恢复时的首张像素，再等实际换帧。
        if (resumeSourceTimestamp === undefined) resumeSourceTimestamp = sourceTimestamp;
        if (sourceTimestamp <= resumeSourceTimestamp) return;
      }
    }
    awaitingResumedSource = false;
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
    resumeSourceTimestamp = undefined;
    observer?.disconnect();
    stopIdleFrames?.();
    stopIdleFrames = undefined;
  }

  return { canBegin, begin, isCurrent, close };
}
