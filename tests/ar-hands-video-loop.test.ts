import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { startArHandsVideoLoop } from "../src/lib/ar-hands-video-loop.ts";
import type { ArVideoFrame } from "../src/lib/ar-video-frame-loop.ts";

const unexpected = (error: unknown) => { throw error; };

async function withVideo(run: (r: ReturnType<typeof runtime>) => Promise<void>) {
  const original = new Map(["requestAnimationFrame", "cancelAnimationFrame", "VideoFrame"].map(
    key => [key, Object.getOwnPropertyDescriptor(globalThis, key)],
  ));
  const r = runtime();
  for (const [key, value] of Object.entries(r.api)) Object.defineProperty(globalThis, key, { configurable: true, value });
  try { await run(r); }
  finally {
    for (const [key, value] of original) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

function runtime() {
  const video = { readyState: 2, currentTime: 0, stamp: 0, videoWidth: 720, videoHeight: 1560 };
  let nextId = 0;
  const waiting = new Map<number, FrameRequestCallback>();
  const images: Frame[] = [];
  class Frame {
    readonly timestamp: number;
    displayWidth = 720;
    displayHeight = 1560;
    closed = false;
    constructor(source: typeof video) { this.timestamp = source.stamp; images.push(this); }
    close() { assert.equal(this.closed, false, "snapshot closes once"); this.closed = true; }
  }
  return {
    video: video as typeof video & HTMLVideoElement, images, waiting,
    api: {
      VideoFrame: Frame,
      requestAnimationFrame(cb: FrameRequestCallback) { const id = ++nextId; waiting.set(id, cb); return id; },
      cancelAnimationFrame(id: number) { waiting.delete(id); },
    },
    pulse(now: number) {
      assert.equal(waiting.size, 1, "one scheduled callback");
      const [id, cb] = [...waiting][0]; waiting.delete(id);
      return cb(now) as unknown as Promise<void>;
    },
  };
}

test("58ms source gap never resubmits old pixels while the playback clock advances", () => withVideo(async r => {
  const submitted: ArVideoFrame[] = [];
  const stop = startArHandsVideoLoop(r.video, async (image, source) => {
    assert(image && source); assert.equal(image.timestamp, source.mediaTime * 1e6);
    submitted.push(source);
  }, 1000 / 24, unexpected);
  try {
    r.video.stamp = 23_498_725; r.video.currentTime = 23.498725;
    await r.pulse(24254.3);
    r.video.currentTime = 23.503308;
    await r.pulse(24296.1);
    assert.equal(submitted.length, 1);
    r.video.stamp = 23_557_065;
    await r.pulse(24312);
    assert.deepEqual(submitted.map(f => f.mediaTime), [23.498725, 23.557065]);
    assert.ok(submitted.every(f => f.width === 720 && f.height === 1560));
    assert.ok(r.images.every(f => f.closed));
  } finally { stop(); }
}));

test("30fps input retains the original 24fps ceiling without falling to alternate-frame 15fps", () => withVideo(async r => {
  const sentAt: number[] = []; let now = 0;
  const stop = startArHandsVideoLoop(r.video, async () => { sentAt.push(now); }, 1000 / 24, unexpected);
  try {
    for (let i = 0; i < 120; i++) {
      now = i * 1000 / 60;
      r.video.stamp = Math.floor(now * 30 / 1000) * 33333;
      await r.pulse(now);
    }
    assert.equal(sentAt.length, 40); // 原60Hz定时节奏在此确定性时钟上也是40次。
    assert.ok(sentAt.slice(1).every((t, i) => t - sentAt[i] >= 1000 / 24));
    assert.ok(r.images.every(f => f.closed));
  } finally { stop(); }
}));

test("slow recognition retains its source, admits the latest next frame and releases during close", () => withVideo(async r => {
  let finish!: () => void;
  const submitted: number[] = [];
  const stop = startArHandsVideoLoop(r.video, (image, source) => {
    assert(image && source); submitted.push(image.timestamp);
    return new Promise<void>(resolve => { finish = resolve; });
  }, 1000 / 24, unexpected);
  r.video.stamp = 100;
  const first = r.pulse(0);
  r.video.stamp = 200; r.video.stamp = 300;
  assert.equal(r.waiting.size, 0);
  assert.equal(r.images[0].closed, false);
  assert.equal(r.images[0].timestamp, 100);
  finish(); await first;
  const second = r.pulse(100);
  assert.deepEqual(submitted, [100, 300]);
  stop(); stop(); finish(); await second;
  assert.equal(r.waiting.size, 0);
  assert.ok(r.images.every(f => f.closed));
}));

test("recognition rejection releases the source and allows a new frame", () => withVideo(async r => {
  let errors = 0, calls = 0;
  const stop = startArHandsVideoLoop(r.video, async () => { if (++calls === 1) throw Error("SDK failure"); },
    1000 / 24, () => { errors++; });
  try {
    await r.pulse(0); r.video.stamp = 100; await r.pulse(50);
    assert.equal(errors, 1); assert.equal(calls, 2);
    assert.ok(r.images.every(f => f.closed));
  } finally { stop(); }
}));

test("offscreen admission creates no snapshots and resumes with the latest source", () => withVideo(async r => {
  let visible = true;
  const submitted: number[] = [];
  const stop = startArHandsVideoLoop(r.video, async image => {
    assert(image); submitted.push(image.timestamp);
  }, 1000 / 24, unexpected, () => visible);
  try {
    r.video.stamp = 100; await r.pulse(0);
    visible = false;
    for (let i = 1; i <= 40; i++) {
      r.video.stamp = 100 + i; await r.pulse(i * 50);
    }
    assert.equal(r.images.length, 1);
    assert.deepEqual(submitted, [100]);
    visible = true; r.video.stamp = 999; await r.pulse(2050);
    assert.deepEqual(submitted, [100, 999]);
    assert.ok(r.images.every(image => image.closed));
  } finally { stop(); }
}));

test("unready video and missing native API retain compatibility and cancellation", () => withVideo(async r => {
  Object.defineProperty(globalThis, "VideoFrame", { configurable: true, value: undefined });
  let calls = 0;
  const stop = startArHandsVideoLoop(r.video, async (image, source) => {
    assert.equal(image, undefined); assert.equal(source, undefined); calls++;
  }, 1000 / 24, unexpected);
  r.video.readyState = 1; await r.pulse(0); assert.equal(calls, 0);
  r.video.readyState = 2; await r.pulse(50); await r.pulse(60); await r.pulse(100);
  assert.equal(calls, 2); stop(); assert.equal(r.waiting.size, 0);
}));

test("the actual Hands fallback selects fresh admission only for the explicit build flag", () => {
  const source = ts.createSourceFile("ArView.tsx", readFileSync(new URL("../src/components/ArView.tsx", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration: ts.VariableDeclaration | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "startVideoFallback") declaration = node;
    ts.forEachChild(node, visit);
  }
  visit(source); assert.ok(declaration?.initializer);
  const script = ts.transpileModule(`globalThis.run = ${declaration.initializer.getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  for (const enabled of [false, true]) {
    const stopped = () => {}; let fresh = 0, legacy = 0;
    const globals = {
      HANDS_FRESH_VIDEO_ENABLED: enabled, video: {}, sendFrame: () => {}, INFERENCE_INTERVAL_MS: 1000 / 24,
      onTrackingError: () => {}, preview: { canBegin: () => true }, probeParameters: undefined, signal: { aborted: false },
      requestAnimationFrame() { legacy++; return 1; }, cancelAnimationFrame() {},
      startArHandsVideoLoop(video: unknown, send: unknown, interval: number, error: unknown, admission: unknown) {
        assert.equal(video, globals.video); assert.equal(send, globals.sendFrame);
        assert.equal(interval, 1000 / 24); assert.equal(error, globals.onTrackingError);
        assert.equal(admission, globals.preview.canBegin); fresh++; return stopped;
      }, run: undefined as unknown as () => () => void,
    };
    runInNewContext(script, globals);
    const close = globals.run(); close();
    assert.equal(fresh, Number(enabled)); assert.equal(legacy, Number(!enabled));
  }
});
