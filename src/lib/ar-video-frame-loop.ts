export interface ArVideoFrame {
  sequence: number;
  mediaTime: number;
  observedAt: number;
  width: number;
  height: number;
}

export interface ArFrameTimelineSample {
  sequence: number;
  mediaTime: number;
  observedAt: number;
  width: number;
  height: number;
  captureSource: "video-element-live" | "video-frame" | "track-processor";
  duplicateCallbacks: number;
  captureStartedAt?: number;
  capturedAt?: number;
  queuedAt: number;
  processingStartedAt?: number;
  resultReadyAt?: number;
  presentationStartedAt?: number;
  presentationCompletedAt?: number;
  terminalAt: number;
  outcome: "completed" | "presented" | "replaced" | "not-captured" | "stopped" | "error";
}

export type ArFrameTimelineListener = (sample: ArFrameTimelineSample) => void;

type MutableFrameTimeline = Omit<ArFrameTimelineSample, "terminalAt" | "outcome">;

/** 返回绘制回调时，队列先提交已等待的下一帧，再同步执行本帧绘制。 */
export type ArFrameCompletion = void | (() => void);

export function startArVideoFrameLoop(
  video: HTMLVideoElement,
  processFrame: (frame: ArVideoFrame) => Promise<ArFrameCompletion>,
  onTimeline?: ArFrameTimelineListener,
): () => void {
  return startFrameQueue(video, frame => frame, processFrame, () => {}, "video-element-live", onTimeline);
}

export interface ArCapturedFrame extends ArVideoFrame {
  image: VideoFrame;
}

export function startCapturedArVideoFrameLoop(
  video: HTMLVideoElement,
  processFrame: (frame: ArCapturedFrame) => Promise<ArFrameCompletion>,
  onCaptureError: (error: unknown) => void,
  shouldCapture?: () => boolean,
  onTimeline?: ArFrameTimelineListener,
): () => void {
  return startFrameQueue(video, frame => {
    if (shouldCapture?.() === false) return;
    try {
      const image = new VideoFrame(video, { timestamp: Math.round(frame.mediaTime * 1_000_000) });
      return { ...frame, width: image.displayWidth, height: image.displayHeight, image };
    } catch (error) {
      onCaptureError(error);
      return undefined;
    }
  }, processFrame, frame => frame.image.close(), "video-frame", onTimeline);
}

function createLatestFrameQueue<T extends ArVideoFrame>(
  processFrame: (frame: T) => Promise<ArFrameCompletion>,
  release: (frame: T) => void,
  onTimeline?: ArFrameTimelineListener,
) {
  let stopped = false;
  let pending: T | undefined;
  let busy = false;
  const timelines = onTimeline ? new WeakMap<T, MutableFrameTimeline>() : undefined;

  function emit(frame: T, outcome: ArFrameTimelineSample["outcome"]) {
    const timeline = timelines?.get(frame);
    if (!timeline || !onTimeline) return;
    timelines?.delete(frame);
    try { onTimeline({ ...timeline, terminalAt: performance.now(), outcome }); }
    catch { /* Diagnostic listeners must not stop frame processing. */ }
  }

  function begin(frame: T) {
    const timeline = timelines?.get(frame);
    if (timeline) timeline.processingStartedAt = performance.now();
    let work: Promise<ArFrameCompletion>;
    try { work = processFrame(frame); }
    catch (error) { work = Promise.reject(error); }
    return { frame, work };
  }

  async function processPending() {
    busy = true;
    let current: ReturnType<typeof begin> | undefined;
    try {
      while (current || pending !== undefined) {
        let task = current;
        current = undefined;
        if (!task) {
          const frame = pending as T;
          pending = undefined;
          task = begin(frame);
        }
        let complete: ArFrameCompletion;
        try {
          complete = await task.work;
          const timeline = timelines?.get(task.frame);
          if (timeline) timeline.resultReadyAt = performance.now();
        } catch (error) {
          const timeline = timelines?.get(task.frame);
          if (timeline) timeline.resultReadyAt = performance.now();
          emit(task.frame, "error");
          throw error;
        } finally {
          release(task.frame);
        }
        if (!stopped && typeof complete === "function") {
          if (pending !== undefined) {
            const next = pending;
            pending = undefined;
            current = begin(next);
          }
          const timeline = timelines?.get(task.frame);
          if (timeline) timeline.presentationStartedAt = performance.now();
          try {
            complete();
          } catch (error) {
            emit(task.frame, "error");
            throw error;
          }
          const completedTimeline = timelines?.get(task.frame);
          if (completedTimeline) completedTimeline.presentationCompletedAt = performance.now();
          emit(task.frame, "presented");
        } else if (stopped) {
          emit(task.frame, "stopped");
        } else {
          emit(task.frame, "completed");
        }
      }
    } finally {
      if (current) {
        // 绘制回调异常时，仍等已提交任务结束并释放，避免并发请求或泄漏快照。
        close();
        try { await current.work; } catch { /* 保留原绘制异常。 */ }
        finally {
          emit(current.frame, "stopped");
          release(current.frame);
        }
      }
      busy = false;
    }
  }

  function offer(frame: T, timeline?: MutableFrameTimeline) {
    if (timeline) timelines?.set(frame, timeline);
    if (stopped) {
      emit(frame, "stopped");
      release(frame);
      return;
    }
    if (pending !== undefined) {
      emit(pending, "replaced");
      release(pending);
    }
    pending = frame;
    if (!busy) void processPending();
  }

  function close() {
    stopped = true;
    if (pending !== undefined) {
      emit(pending, "stopped");
      release(pending);
    }
    pending = undefined;
  }

  return { offer, close };
}

function startFrameQueue<T extends ArVideoFrame>(
  video: HTMLVideoElement,
  capture: (frame: ArVideoFrame) => T | undefined,
  processFrame: (frame: T) => Promise<ArFrameCompletion>,
  release: (frame: T) => void,
  captureSource: ArFrameTimelineSample["captureSource"],
  onTimeline?: ArFrameTimelineListener,
): () => void {
  const queue = createLatestFrameQueue(processFrame, release, onTimeline);
  let stopped = false;
  let sequence = 0;
  let lastMediaTime: number | undefined;
  let duplicateCallbacks = 0;
  let requestId: number;
  const useVideoCallback = typeof video.requestVideoFrameCallback === "function";

  function observeFrame(now: number, metadata?: VideoFrameCallbackMetadata) {
    if (stopped) return;
    requestId = useVideoCallback
      ? video.requestVideoFrameCallback(observeFrame)
      : requestAnimationFrame(observeFrame);
    if (video.readyState < 2) return;

    const mediaTime = metadata?.mediaTime ?? video.currentTime;
    if (mediaTime === lastMediaTime) {
      if (onTimeline) duplicateCallbacks++;
      return;
    }
    lastMediaTime = mediaTime;
    const observedFrame: ArVideoFrame = {
      sequence: ++sequence,
      mediaTime,
      observedAt: now,
      width: video.videoWidth,
      height: video.videoHeight,
    };
    const captureStartedAt = onTimeline && captureSource === "video-frame" ? performance.now() : undefined;
    const frame = capture(observedFrame);
    if (!onTimeline) {
      if (frame !== undefined) queue.offer(frame);
      return;
    }
    const captureCompletedAt = captureSource === "video-frame" ? performance.now() : undefined;
    const queuedAt = performance.now();
    const timeline: MutableFrameTimeline = {
      ...observedFrame,
      captureSource,
      duplicateCallbacks,
      ...(frame !== undefined && captureStartedAt !== undefined ? { captureStartedAt } : {}),
      ...(frame !== undefined && captureCompletedAt !== undefined ? { capturedAt: captureCompletedAt } : {}),
      queuedAt,
    };
    duplicateCallbacks = 0;
    if (frame !== undefined) queue.offer(frame, timeline);
    else {
      try { onTimeline({ ...timeline, terminalAt: queuedAt, outcome: "not-captured" }); }
      catch { /* Diagnostic listeners must not stop frame processing. */ }
    }
  }

  requestId = useVideoCallback
    ? video.requestVideoFrameCallback(observeFrame)
    : requestAnimationFrame(observeFrame);

  return () => {
    if (stopped) return;
    stopped = true;
    queue.close();
    if (useVideoCallback) video.cancelVideoFrameCallback(requestId);
    else cancelAnimationFrame(requestId);
  };
}

type TrackProcessor = new (options: { track: MediaStreamTrack; maxBufferSize: number }) => {
  readable: ReadableStream<VideoFrame>;
};

export function startArTrackFrameLoop(
  track: MediaStreamTrack,
  processFrame: (frame: ArCapturedFrame) => Promise<ArFrameCompletion>,
  onError: (error: unknown) => void,
  onTimeline?: ArFrameTimelineListener,
): (() => void) | undefined {
  const { MediaStreamTrackProcessor } = globalThis as typeof globalThis & {
    MediaStreamTrackProcessor?: TrackProcessor;
  };
  if (!MediaStreamTrackProcessor) return;

  const source = track.clone();
  let reader: ReadableStreamDefaultReader<VideoFrame>;
  try {
    reader = new MediaStreamTrackProcessor({ track: source, maxBufferSize: 1 }).readable.getReader();
  } catch (error) {
    source.stop();
    onError(error);
    return;
  }

  const queue = createLatestFrameQueue(processFrame, frame => frame.image.close(), onTimeline);
  let closed = false;

  function close() {
    if (closed) return;
    closed = true;
    queue.close();
    source.stop();
    void reader.cancel().catch(() => {});
  }

  async function readFrames() {
    let sequence = 0;
    let previousTimestamp = -Infinity;
    try {
      while (!closed) {
        const { value: image, done } = await reader.read();
        if (done) break;
        if (closed || image.timestamp <= previousTimestamp) {
          image.close();
          continue;
        }
        previousTimestamp = image.timestamp;
        const observedAt = performance.now();
        queue.offer({
          sequence: ++sequence,
          mediaTime: image.timestamp / 1_000_000,
          observedAt,
          width: image.displayWidth,
          height: image.displayHeight,
          image,
        }, onTimeline ? {
          sequence,
          mediaTime: image.timestamp / 1_000_000,
          observedAt,
          width: image.displayWidth,
          height: image.displayHeight,
          captureSource: "track-processor",
          duplicateCallbacks: 0,
          queuedAt: performance.now(),
        } : undefined);
      }
    } catch (error) {
      if (!closed) onError(error);
    } finally {
      close();
      reader.releaseLock();
    }
  }

  void readFrames();
  return close;
}
