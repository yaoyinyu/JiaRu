import assert from "node:assert/strict";
import test from "node:test";
import { startArTrackFrameLoop, startArVideoFrameLoop, startCapturedArVideoFrameLoop, type ArCapturedFrame, type ArVideoFrame, type ArFrameCompletion, type ArFrameTimelineSample } from "../src/lib/ar-video-frame-loop.ts";

test("completed tracking submits the latest waiting frame before drawing and suppresses drawing after stop", async () => {
  let callback: VideoFrameRequestCallback;
  const video = {
    readyState: 2, videoWidth: 640, videoHeight: 480,
    requestVideoFrameCallback(cb: VideoFrameRequestCallback) { callback = cb; return 1; },
    cancelVideoFrameCallback() {},
  } as unknown as HTMLVideoElement;
  const events: string[] = [];
  const finish = new Map<number, (done: ArFrameCompletion) => void>();
  const stop = startArVideoFrameLoop(video, frame => {
    events.push(`submit:${frame.sequence}`);
    return new Promise<ArFrameCompletion>(resolve => finish.set(frame.sequence, resolve));
  });
  const tick = (time: number) => callback(time * 1000, { mediaTime: time } as VideoFrameCallbackMetadata);
  tick(1); tick(2); tick(3);
  finish.get(1)!(() => { events.push("draw:1"); tick(4); });
  await Promise.resolve();
  assert.deepEqual(events, ["submit:1", "submit:3", "draw:1"]);
  stop();
  finish.get(3)!(() => events.push("draw:3"));
  await Promise.resolve();
  tick(5);
  assert.deepEqual(events, ["submit:1", "submit:3", "draw:1"]);
});

test("a completed frame draws immediately when no newer frame is waiting", async () => {
  let callback: VideoFrameRequestCallback;
  const video = {
    readyState: 2, videoWidth: 640, videoHeight: 480,
    requestVideoFrameCallback(cb: VideoFrameRequestCallback) { callback = cb; return 1; },
    cancelVideoFrameCallback() {},
  } as unknown as HTMLVideoElement;
  const drawn: number[] = [];
  const stop = startArVideoFrameLoop(video, async frame => () => { drawn.push(frame.sequence); });
  callback!(1000, { mediaTime: 1 } as VideoFrameCallbackMetadata);
  await Promise.resolve();
  assert.deepEqual(drawn, [1]);
  stop();
});

test("a synchronously observed frame during submission remains in the latest queue", async () => {
  let callback: VideoFrameRequestCallback;
  const video = {
    readyState: 2, videoWidth: 640, videoHeight: 480,
    requestVideoFrameCallback(cb: VideoFrameRequestCallback) { callback = cb; return 1; },
    cancelVideoFrameCallback() {},
  } as unknown as HTMLVideoElement;
  const submitted: number[] = [];
  const stop = startArVideoFrameLoop(video, async frame => {
    submitted.push(frame.sequence);
    if (frame.sequence === 1) callback(2000, { mediaTime: 2 } as VideoFrameCallbackMetadata);
  });
  callback!(1000, { mediaTime: 1 } as VideoFrameCallbackMetadata);
  await Promise.resolve();
  assert.deepEqual(submitted, [1, 2]);
  stop();
});

test("frame timeline binds capture, queue, processing and presentation to one source frame", async () => {
  let callback: VideoFrameRequestCallback;
  const video = {
    readyState: 2, videoWidth: 640, videoHeight: 480,
    requestVideoFrameCallback(cb: VideoFrameRequestCallback) { callback = cb; return 1; },
    cancelVideoFrameCallback() {},
  } as unknown as HTMLVideoElement;
  const timeline: ArFrameTimelineSample[] = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "VideoFrame");
  Object.defineProperty(globalThis, "VideoFrame", {
    configurable: true,
    value: class {
      displayWidth = 640;
      displayHeight = 480;
      close() {}
      constructor(source: HTMLVideoElement, options: VideoFrameInit) {
        void source;
        void options;
      }
    },
  });
  const stop = startCapturedArVideoFrameLoop(video, async () => () => {}, () => {}, undefined,
    sample => timeline.push(sample));
  try {
    const observedAt = performance.now();
    callback!(observedAt, { mediaTime: 1 } as VideoFrameCallbackMetadata);
    await new Promise<void>(resolve => setImmediate(resolve));
    stop();

    assert.equal(timeline.length, 1);
    const [sample] = timeline;
    assert.equal(sample.sequence, 1);
    assert.equal(sample.mediaTime, 1);
    assert.equal(sample.captureSource, "video-frame");
    assert.equal(sample.outcome, "presented");
    assert.equal(sample.duplicateCallbacks, 0);
    assert.ok(sample.captureStartedAt !== undefined);
    assert.ok(sample.capturedAt !== undefined);
    assert.ok(sample.observedAt <= sample.captureStartedAt);
    assert.ok(sample.captureStartedAt <= sample.capturedAt);
    assert.ok(sample.capturedAt <= sample.queuedAt);
    assert.ok(sample.queuedAt <= sample.processingStartedAt!);
    assert.ok(sample.processingStartedAt! <= sample.resultReadyAt!);
    assert.ok(sample.resultReadyAt! <= sample.presentationStartedAt!);
    assert.ok(sample.presentationStartedAt! <= sample.presentationCompletedAt!);
    assert.ok(sample.presentationCompletedAt! <= sample.terminalAt);
  } finally {
    stop();
    if (original) Object.defineProperty(globalThis, "VideoFrame", original);
    else Reflect.deleteProperty(globalThis, "VideoFrame");
  }
});

test("frame timeline records superseded source frames without counting them as processed", async () => {
  let callback: VideoFrameRequestCallback;
  const video = {
    readyState: 2, videoWidth: 640, videoHeight: 480,
    requestVideoFrameCallback(cb: VideoFrameRequestCallback) { callback = cb; return 1; },
    cancelVideoFrameCallback() {},
  } as unknown as HTMLVideoElement;
  const timeline: ArFrameTimelineSample[] = [];
  const finish = new Map<number, (complete?: ArFrameCompletion) => void>();
  const stop = startArVideoFrameLoop(video, frame => new Promise(resolve => finish.set(frame.sequence, resolve)),
    sample => timeline.push(sample));
  const tick = (time: number) => callback!(performance.now(), { mediaTime: time } as VideoFrameCallbackMetadata);
  tick(1); tick(2); tick(3);
  assert.deepEqual(timeline.map(sample => [sample.sequence, sample.outcome]), [[2, "replaced"]]);
  finish.get(1)!(() => {});
  await new Promise<void>(resolve => setImmediate(resolve));
  finish.get(3)!(() => {});
  await new Promise<void>(resolve => setImmediate(resolve));
  stop();
  assert.deepEqual(timeline.map(sample => [sample.sequence, sample.outcome]), [
    [2, "replaced"], [1, "presented"], [3, "presented"],
  ]);
});

test("prefetched snapshots close once when drawing stops the stream", async () => {
  let callback: VideoFrameRequestCallback;
  const video = {
    readyState: 2, videoWidth: 640, videoHeight: 480,
    requestVideoFrameCallback(cb: VideoFrameRequestCallback) { callback = cb; return 1; },
    cancelVideoFrameCallback() {},
  } as unknown as HTMLVideoElement;
  const images: TestFrame[] = [];
  class TestFrame {
    displayWidth = 640;
    displayHeight = 480;
    closes = 0;
    constructor() { images.push(this); }
    close() { this.closes++; }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, "VideoFrame");
  Object.defineProperty(globalThis, "VideoFrame", { configurable: true, value: TestFrame });
  const finish = new Map<number, (done: ArFrameCompletion) => void>();
  const submitted: number[] = [], drawn: number[] = [];
  const stop = startCapturedArVideoFrameLoop(video, frame => {
    submitted.push(frame.sequence);
    return new Promise<ArFrameCompletion>(resolve => finish.set(frame.sequence, resolve));
  }, error => { throw error; });
  const tick = (time: number) => callback(time * 1000, { mediaTime: time } as VideoFrameCallbackMetadata);
  try {
    tick(1); tick(2); tick(3);
    finish.get(1)!(() => { drawn.push(1); tick(4); stop(); });
    await Promise.resolve();
    assert.deepEqual(submitted, [1, 3]);
    assert.deepEqual(images.map(image => image.closes), [1, 1, 0, 1]);
    finish.get(3)!(() => drawn.push(3));
    await Promise.resolve();
    assert.deepEqual(drawn, [1]);
    assert.deepEqual(images.map(image => image.closes), [1, 1, 1, 1]);
  } finally {
    stop();
    if (original) Object.defineProperty(globalThis, "VideoFrame", original);
    else Reflect.deleteProperty(globalThis, "VideoFrame");
  }
});

test("video scheduler serializes work, replaces pending frames and cancels safely", async () => {
  let callback: VideoFrameRequestCallback;
  let requested = 0;
  let cancelled: number | undefined;
  const video = {
    readyState: 2,
    videoWidth: 640,
    videoHeight: 480,
    requestVideoFrameCallback(cb: VideoFrameRequestCallback) {
      callback = cb;
      return ++requested;
    },
    cancelVideoFrameCallback(id: number) { cancelled = id; },
  } as HTMLVideoElement;
  const frames: ArVideoFrame[] = [];
  let finish: () => void;
  const stop = startArVideoFrameLoop(video, frame => {
    frames.push(frame);
    return new Promise<void>(resolve => { finish = resolve; });
  });
  const tick = (mediaTime: number) => callback(mediaTime * 1000, { mediaTime } as VideoFrameCallbackMetadata);
  tick(1);
  tick(1);
  tick(2);
  tick(3);
  assert.deepEqual(frames.map(frame => frame.sequence), [1]);
  finish!();
  await Promise.resolve();
  assert.deepEqual(frames.map(frame => [frame.sequence, frame.mediaTime]), [[1, 1], [3, 3]]);
  tick(4);
  stop();
  stop();
  finish!();
  await Promise.resolve();
  tick(5);
  assert.equal(frames.length, 2);
  assert.equal(cancelled, requested);
});

test("captured frames retain their own pixels and release replaced snapshots and the in-flight frame", async () => {
  let callback: VideoFrameRequestCallback;
  const video = {
    readyState: 2,
    videoWidth: 640,
    videoHeight: 480,
    currentTime: 0,
    requestVideoFrameCallback(cb: VideoFrameRequestCallback) {
      callback = cb;
      return 1;
    },
    cancelVideoFrameCallback() {},
  } as unknown as HTMLVideoElement;
  const snapshots: TestFrame[] = [];
  class TestFrame {
    displayWidth = 640;
    displayHeight = 480;
    closed = false;
    timestamp: number | undefined;

    constructor(_source: HTMLVideoElement, options: VideoFrameInit) {
      this.timestamp = options.timestamp;
      snapshots.push(this);
    }

    close() {
      this.closed = true;
    }
  }

  const original = Object.getOwnPropertyDescriptor(globalThis, "VideoFrame");
  Object.defineProperty(globalThis, "VideoFrame", { configurable: true, value: TestFrame });
  const processed: ArCapturedFrame[] = [];
  let finish: () => void;
  const stop = startCapturedArVideoFrameLoop(video, frame => {
    processed.push(frame);
    return new Promise(resolve => { finish = resolve; });
  }, error => { throw error; });
  try {
    const tick = (mediaTime: number) => callback(mediaTime * 1000, { mediaTime } as VideoFrameCallbackMetadata);
    tick(1);
    tick(2);
    tick(3);
    assert.deepEqual(snapshots.map(frame => frame.timestamp), [1e6, 2e6, 3e6]);
    assert.equal(snapshots[1].closed, true);
    assert.deepEqual(processed.map(frame => frame.sequence), [1]);
    finish!();
    await Promise.resolve();
    assert.equal(processed[1].image, snapshots[2]);
    tick(4);
    stop();
    assert.equal(snapshots[3].closed, true);
    finish!();
    await Promise.resolve();
    assert.ok(snapshots.every(frame => frame.closed));
    assert.deepEqual(processed.map(frame => frame.sequence), [1, 3]);
  } finally {
    stop();
    if (original) Object.defineProperty(globalThis, "VideoFrame", original);
    else Reflect.deleteProperty(globalThis, "VideoFrame");
  }
});

test("offscreen capture skips snapshots, observes real source frames and resumes on a new frame", async () => {
  let callback: VideoFrameRequestCallback;
  let cancelled = false;
  const video = {
    readyState: 2, videoWidth: 640, videoHeight: 480,
    requestVideoFrameCallback(cb: VideoFrameRequestCallback) { callback = cb; return 1; },
    cancelVideoFrameCallback() { cancelled = true; },
  } as unknown as HTMLVideoElement;
  let visible = false;
  let observed = 0;
  const snapshots: { timestamp: number | undefined; closed: boolean }[] = [];
  class TestFrame {
    displayWidth = 640;
    displayHeight = 480;
    closed = false;
    timestamp: number | undefined;
    constructor(_source: HTMLVideoElement, options: VideoFrameInit) {
      this.timestamp = options.timestamp;
      snapshots.push(this);
    }
    close() { this.closed = true; }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, "VideoFrame");
  Object.defineProperty(globalThis, "VideoFrame", { configurable: true, value: TestFrame });
  const processed: number[] = [];
  const timeline: ArFrameTimelineSample[] = [];
  const stop = startCapturedArVideoFrameLoop(video, async frame => {
    processed.push(frame.mediaTime);
  }, error => { throw error; }, () => { observed++; return visible; }, sample => timeline.push(sample));
  const tick = (time: number) => callback(time * 1000, { mediaTime: time } as VideoFrameCallbackMetadata);
  try {
    tick(1); tick(1); tick(2);
    assert.equal(observed, 2);
    assert.equal(snapshots.length, 0);
    assert.deepEqual(timeline.map(sample => [sample.sequence, sample.outcome]), [
      [1, "not-captured"], [2, "not-captured"],
    ]);
    visible = true;
    tick(2); // 离屏期间见过的源帧继续去重。
    tick(3);
    await Promise.resolve();
    visible = false;
    tick(4);
    assert.deepEqual(processed, [3]);
    assert.equal(observed, 4);
    assert.equal(timeline.length, 4);
    assert.equal(timeline[2].sequence, 3);
    assert.equal(timeline[2].captureSource, "video-frame");
    assert.equal(timeline[2].duplicateCallbacks, 1);
    assert.equal(timeline[2].outcome, "completed");
    assert.equal(timeline[3].outcome, "not-captured");
    assert.equal(snapshots.length, 1);
    assert.ok(snapshots[0].closed);
    stop();
    visible = true;
    tick(5);
    assert.deepEqual(processed, [3]);
    assert.equal(cancelled, true);
  } finally {
    stop();
    if (original) Object.defineProperty(globalThis, "VideoFrame", original);
    else Reflect.deleteProperty(globalThis, "VideoFrame");
  }
});

test("track frames keep source timestamps, release superseded frames and stop only the clone", async () => {
  let input: ReadableStreamDefaultController<VideoFrame>;
  let cancelled = false;
  const readable = new ReadableStream<VideoFrame>({
    start(controller) { input = controller; },
    cancel() { cancelled = true; },
  });
  let sourceStopped = false;
  const source = { stop() { sourceStopped = true; } };
  const original = { clone: () => source, stop: () => assert.fail("preview track stopped") };
  const old = Object.getOwnPropertyDescriptor(globalThis, "MediaStreamTrackProcessor");
  Object.defineProperty(globalThis, "MediaStreamTrackProcessor", {
    configurable: true,
    value: class {
      readable = readable;

      constructor(options: { track: MediaStreamTrack; maxBufferSize: number }) {
        assert.equal(options.track, source);
        assert.equal(options.maxBufferSize, 1);
      }
    },
  });

  const processed: ArCapturedFrame[] = [];
  const timeline: ArFrameTimelineSample[] = [];
  let done: () => void;
  const stop = startArTrackFrameLoop(original as unknown as MediaStreamTrack, frame => {
    processed.push(frame);
    return new Promise(resolve => { done = resolve; });
  }, error => { throw error; }, sample => timeline.push(sample));
  const released: number[] = [];
  function enqueue(timestamp: number) {
    input.enqueue({
      timestamp,
      displayWidth: 640,
      displayHeight: 480,
      close: () => released.push(timestamp),
    } as unknown as VideoFrame);
  }
  const drain = () => new Promise<void>(resolve => setImmediate(resolve));

  try {
    enqueue(1_000_000);
    await drain();
    enqueue(2_000_000);
    enqueue(2_000_000);
    enqueue(3_000_000);
    await drain();
    assert.deepEqual(processed.map(frame => frame.mediaTime), [1]);
    assert.deepEqual(released, [2_000_000, 2_000_000]);

    done!();
    await drain();
    assert.deepEqual(processed.map(frame => frame.mediaTime), [1, 3]);
    stop!();
    done!();
    await drain();
    assert.deepEqual(timeline.map(sample => [sample.sequence, sample.mediaTime, sample.outcome]), [
      [2, 2, "replaced"], [1, 1, "completed"], [3, 3, "stopped"],
    ]);
    assert.ok(timeline.every(sample => sample.captureSource === "track-processor"));
    assert.equal(sourceStopped, true);
    assert.equal(cancelled, true);
    assert.deepEqual(released, [2_000_000, 2_000_000, 1_000_000, 3_000_000]);
  } finally {
    stop?.();
    if (old) Object.defineProperty(globalThis, "MediaStreamTrackProcessor", old);
    else Reflect.deleteProperty(globalThis, "MediaStreamTrackProcessor");
  }
});
