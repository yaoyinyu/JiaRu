import assert from "node:assert/strict";
import test from "node:test";
import { startArHandsTrackLoop } from "../src/lib/ar-hands-track-loop.ts";
import type { ArCapturedFrame } from "../src/lib/ar-video-frame-loop.ts";

const drain = () => new Promise<void>(resolve => setImmediate(resolve));
async function fixture(
  mode: "supported" | "missing" | "throw",
  run: (state: {
    enqueue: (timestamp: number) => VideoFrame;
    fail: () => void;
    stop: () => void;
    frames: ArCapturedFrame[];
    releases: number[];
    finish: () => void;
    counts: { cloneStops: number; fallbacks: number; fallbackStops: number; running: number; maxRunning: number };
  }) => Promise<void>,
) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "MediaStreamTrackProcessor");
  let controller: ReadableStreamDefaultController<VideoFrame>;
  const readable = new ReadableStream<VideoFrame>({ start(value) { controller = value; } });
  const counts = { cloneStops: 0, fallbacks: 0, fallbackStops: 0, running: 0, maxRunning: 0 };
  const clone = { stop() { counts.cloneStops++; } };
  const track = { clone: () => clone, stop: () => assert.fail("preview track must stay owned by camera session") };
  if (mode === "missing") Reflect.deleteProperty(globalThis, "MediaStreamTrackProcessor");
  else Object.defineProperty(globalThis, "MediaStreamTrackProcessor", { configurable: true, value: class {
    readable = readable;
    constructor(options: { track: MediaStreamTrack; maxBufferSize: number }) {
      assert.equal(options.track, clone); assert.equal(options.maxBufferSize, 1);
      if (mode === "throw") throw Error("capture unavailable");
    }
  } });
  const frames: ArCapturedFrame[] = [], releases: number[] = [];
  let finish = () => {};
  const stop = startArHandsTrackLoop(track as unknown as MediaStreamTrack, frame => {
    frames.push(frame); counts.running++; counts.maxRunning = Math.max(counts.running, counts.maxRunning);
    return new Promise<void>(resolve => {
      let settled = false;
      finish = () => { if (!settled) { settled = true; counts.running--; resolve(); } };
    });
  }, () => {
    assert.equal(counts.running, 0);
    counts.fallbacks++;
    return () => { counts.fallbackStops++; };
  });
  const state = {
    enqueue(timestamp: number) {
      const image = { timestamp, displayWidth: 720, displayHeight: 1560, close: () => releases.push(timestamp) } as unknown as VideoFrame;
      controller.enqueue(image); return image;
    },
    fail: () => controller.error(Error("read failed")), stop, frames, releases,
    finish: () => finish(), counts,
  };
  try { await run(state); }
  finally {
    stop(); finish(); await drain();
    if (original) Object.defineProperty(globalThis, "MediaStreamTrackProcessor", original);
    else Reflect.deleteProperty(globalThis, "MediaStreamTrackProcessor");
  }
}

test("direct Hands keeps the original frame and one latest pending input", async () => fixture("supported", async s => {
  const first = s.enqueue(1_000_000); await drain();
  s.enqueue(2_000_000); const latest = s.enqueue(3_000_000); await drain();
  assert.equal(s.frames.length, 1); assert.strictEqual(s.frames[0].image, first);
  assert.equal(s.frames[0].mediaTime, 1); assert.deepEqual(s.releases, [2_000_000]);
  s.finish(); await drain();
  assert.equal(s.frames.length, 2); assert.strictEqual(s.frames[1].image, latest);
  assert.equal(s.counts.maxRunning, 1); assert.equal(s.counts.fallbacks, 0);
  s.stop(); s.finish(); await drain();
  assert.deepEqual(s.releases, [2_000_000, 1_000_000, 3_000_000]);
  assert.equal(s.counts.cloneStops, 1);
}));
test("missing TrackProcessor starts and owns the existing fallback once", async () => fixture("missing", async s => {
  await drain(); assert.equal(s.counts.fallbacks, 1);
  s.stop(); s.stop(); assert.equal(s.counts.fallbackStops, 1);
}));
test("failed TrackProcessor construction closes its clone and falls back", async () => fixture("throw", async s => {
  await drain(); assert.equal(s.counts.cloneStops, 1); assert.equal(s.counts.fallbacks, 1);
}));
test("read failure waits for the active SDK request before starting fallback", async () => fixture("supported", async s => {
  s.enqueue(1_000_000); await drain(); s.enqueue(2_000_000); await drain(); s.fail(); await drain();
  assert.equal(s.counts.fallbacks, 0); assert.deepEqual(s.releases, [2_000_000]);
  s.finish(); await drain(); assert.equal(s.counts.fallbacks, 1);
  assert.deepEqual(s.releases, [2_000_000, 1_000_000]);
}));
test("camera stop while read failure waits prevents a later fallback restart", async () => fixture("supported", async s => {
  s.enqueue(1_000_000); await drain(); s.fail(); await drain(); s.stop(); s.finish(); await drain();
  assert.equal(s.counts.fallbacks, 0); assert.deepEqual(s.releases, [1_000_000]);
}));
