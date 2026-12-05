export interface ArVideoFrame {
  sequence: number;
  mediaTime: number;
  observedAt: number;
  width: number;
  height: number;
}

/** 返回绘制回调时，队列先提交已等待的下一帧，再同步执行本帧绘制。 */
export type ArFrameCompletion = void | (() => void);

export function startArVideoFrameLoop(
  video: HTMLVideoElement,
  processFrame: (frame: ArVideoFrame) => Promise<ArFrameCompletion>,
): () => void {
  return startFrameQueue(video, frame => frame, processFrame, () => {});
}

export interface ArCapturedFrame extends ArVideoFrame {
  image: VideoFrame;
}

export function startCapturedArVideoFrameLoop(
  video: HTMLVideoElement,
  processFrame: (frame: ArCapturedFrame) => Promise<ArFrameCompletion>,
  onCaptureError: (error: unknown) => void,
  shouldCapture?: () => boolean,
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
  }, processFrame, frame => frame.image.close());
}

function createLatestFrameQueue<T>(processFrame: (frame: T) => Promise<ArFrameCompletion>, release: (frame: T) => void) {
  let stopped = false;
  let pending: T | undefined;
  let busy = false;

  function begin(frame: T) {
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
        } finally {
          release(task.frame);
        }
        if (!stopped && typeof complete === "function") {
          if (pending !== undefined) {
            const next = pending;
            pending = undefined;
            current = begin(next);
          }
          complete();
        }
      }
    } finally {
      if (current) {
        // 绘制回调异常时，仍等已提交任务结束并释放，避免并发请求或泄漏快照。
        close();
        try { await current.work; } catch { /* 保留原绘制异常。 */ }
        finally { release(current.frame); }
      }
      busy = false;
    }
  }

  function offer(frame: T) {
    if (stopped) {
      release(frame);
      return;
    }
    if (pending !== undefined) release(pending);
    pending = frame;
    if (!busy) void processPending();
  }

  function close() {
    stopped = true;
    if (pending !== undefined) release(pending);
    pending = undefined;
  }

  return { offer, close };
}

function startFrameQueue<T>(
  video: HTMLVideoElement,
  capture: (frame: ArVideoFrame) => T | undefined,
  processFrame: (frame: T) => Promise<ArFrameCompletion>,
  release: (frame: T) => void,
): () => void {
  const queue = createLatestFrameQueue(processFrame, release);
  let stopped = false;
  let sequence = 0;
  let lastMediaTime: number | undefined;
  let requestId: number;
  const useVideoCallback = typeof video.requestVideoFrameCallback === "function";

  function observeFrame(now: number, metadata?: VideoFrameCallbackMetadata) {
    if (stopped) return;
    requestId = useVideoCallback
      ? video.requestVideoFrameCallback(observeFrame)
      : requestAnimationFrame(observeFrame);
    if (video.readyState < 2) return;

    const mediaTime = metadata?.mediaTime ?? video.currentTime;
    if (mediaTime === lastMediaTime) return;
    lastMediaTime = mediaTime;
    const frame = capture({
      sequence: ++sequence,
      mediaTime,
      observedAt: now,
      width: video.videoWidth,
      height: video.videoHeight,
    });
    if (frame !== undefined) queue.offer(frame);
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

  const queue = createLatestFrameQueue(processFrame, frame => frame.image.close());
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
        queue.offer({
          sequence: ++sequence,
          mediaTime: image.timestamp / 1_000_000,
          observedAt: performance.now(),
          width: image.displayWidth,
          height: image.displayHeight,
          image,
        });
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
