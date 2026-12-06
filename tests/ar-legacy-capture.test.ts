import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { shouldScheduleKeyframe } from "../src/lib/ar-seg-keyframe.ts";
import type { ArVideoFrame } from "../src/lib/ar-video-frame-loop.ts";

// 执行实际 sendFrame，Canvas 尺寸写入和浏览器一样清空像素。
function captureRuntime(options: { twoHands?: boolean; roi?: boolean; fusion?: boolean; busy?: boolean; noContext?: boolean; material?: boolean; nativeInput?: boolean } = {}) {
  const source = ts.createSourceFile("ArView.tsx", readFileSync(new URL("../src/components/ArView.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let send: ts.FunctionDeclaration | undefined;
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "sendFrame") send = node;
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(send);
  const pixels = new Uint8Array([12, 34, 56, 255, 78, 90, 123, 255]);
  const video = { currentTime: 1, videoWidth: 2, videoHeight: 1, pixels };
  class Snapshot {
    private w = 0;
    private h = 0;
    pixels = new Uint8Array(pixels.length);
    get width() { return this.w; }
    set width(value: number) { this.w = value; this.pixels.fill(0); }
    get height() { return this.h; }
    set height(value: number) { this.h = value; this.pixels.fill(0); }
    getContext() {
      return options.noContext ? null : { drawImage: (image: typeof video) => {
        this.pixels.set(image.pixels); counters.draws++;
      } };
    }
  }
  const counters = { draws: 0, errors: 0, allocations: 0, bitmapsClosed: 0 };
  const events: string[] = [];
  const tracked: { image: unknown; pixels: Uint8Array }[] = [];
  const segmented: { image: unknown; pixels: Uint8Array; sequence: number; mediaTime: number; observedAt: number }[] = [];
  const globals = {
    run: undefined as unknown as (frame?: VideoFrame, source?: ArVideoFrame) => Promise<void>, signal: { aborted: false }, legacyConfiguring: false,
    preview: { begin: () => ({}), isCurrent: () => true }, activePreviewTicket: undefined,
    legacyRevision: 0, legacySequence: 0, video, performance: { now: () => 1000 }, activeLegacyFrame: undefined,
    deferredPrimaryResult: { current: undefined }, legacyResultFailed: false, consecutiveErrors: 0,
    ROI_TRACKING_ENABLED: options.roi ?? true, twoHandRef: { current: options.twoHands ?? true },
    HANDS_MATERIAL_WORKER_ENABLED: options.material ?? false,
    rebuildHandsFallbackMaterial(frame: { sequence: number }) { events.push(`material:${frame.sequence}`); },
    prepareNativeInput: (frame: VideoFrame) => options.nativeInput === false ? undefined : frame,
    createImageBitmap: async (frame: VideoFrame) => ({
      pixels: (frame as unknown as { pixels: Uint8Array }).pixels.slice(),
      close() { counters.bitmapsClosed++; },
    }),
    SEG_FUSION_ENABLED: options.fusion ?? true, shouldScheduleKeyframe, lastSegKeyframeAt: -Infinity,
    SEG_KEYFRAME_INTERVAL_MS: 0, pendingSeg: options.busy ? {} : undefined,
    roiRecoverySourceCanvas: undefined, document: { createElement() { counters.allocations++; return new Snapshot(); } },
    captureSegKeyframe(image: Snapshot, frame: { sequence: number; mediaTime: number; observedAt: number }) {
      segmented.push({ image, pixels: image.pixels.slice(), ...frame });
    },
    tracker: { send({ image }: { image: Snapshot | typeof video }) {
      events.push("send");
      tracked.push({ image, pixels: image.pixels.slice() }); return Promise.resolve();
    } }, legacyTrackingTask: undefined, emptyStreakRef: { current: 0 },
    onTrackingError() { counters.errors++; },
  };
  const script = ts.transpileModule(`${send.getText(source)}\nglobalThis.run = sendFrame;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(script, globals);
  return { globals, video, counters, events, segmented, tracked,
    run: (frame?: VideoFrame, source?: ArVideoFrame) => globals.run(frame, source) };
}

test("two-hand ROI and segmentation both receive the captured source pixels", async () => {
  const r = captureRuntime();
  await r.run();
  assert.equal(r.counters.errors, 0);
  assert.equal(r.segmented.length, 1);
  assert.equal(r.tracked.length, 1);
  assert.deepEqual(r.segmented[0].pixels, r.video.pixels);
  assert.deepEqual(r.tracked[0].pixels, r.video.pixels);
  assert.equal(r.segmented[0].image, r.tracked[0].image);
  assert.equal(r.counters.draws, 1);
  assert.equal(r.segmented[0].sequence, 1);
  assert.equal(r.segmented[0].mediaTime, 1);
  assert.equal(r.segmented[0].observedAt, 1000);
});

test("capture combinations preserve source bytes, including busy segmentation and flags off", async () => {
  for (const twoHands of [false, true]) for (const roi of [false, true]) {
    for (const fusion of [false, true]) for (const busy of [false, true]) {
      const r = captureRuntime({ twoHands, roi, fusion, busy });
      await r.run();
      const label = JSON.stringify({ twoHands, roi, fusion, busy });
      assert.equal(r.counters.errors, 0, label);
      assert.equal(r.tracked.length, 1, label);
      assert.deepEqual(r.tracked[0].pixels, r.video.pixels, label);
      assert.equal(r.segmented.length, fusion && !busy ? 1 : 0, label);
      assert.equal(r.counters.draws, (twoHands && roi) || (fusion && !busy) ? 1 : 0, label);
      if (r.segmented.length) assert.deepEqual(r.segmented[0].pixels, r.video.pixels, label);
    }
  }
});

test("reused two-hand capture replaces the previous frame and keeps each source identity", async () => {
  const r = captureRuntime();
  await r.run();
  r.video.pixels.fill(111); r.video.currentTime = 1.04;
  await r.run();
  assert.equal(r.counters.errors, 0);
  assert.equal(r.counters.allocations, 1);
  assert.equal(r.counters.draws, 2);
  assert.equal(r.segmented[0].image, r.segmented[1].image);
  assert.deepEqual([...r.segmented[0].pixels], [12, 34, 56, 255, 78, 90, 123, 255]);
  assert.deepEqual(r.segmented[1].pixels, r.video.pixels);
  assert.equal(r.segmented[1].sequence, 2);
  assert.equal(r.segmented[1].mediaTime, 1.04);
  assert.equal(r.segmented[0].mediaTime, 1);
});

test("missing canvas context keeps live tracking and sends no blank segmentation", async () => {
  const r = captureRuntime({ noContext: true });
  await r.run();
  assert.equal(r.counters.errors, 0);
  assert.equal(r.segmented.length, 0);
  assert.equal(r.tracked[0].image, r.video);
  assert.deepEqual(r.tracked[0].pixels, r.video.pixels);
});

test("Hands material fallback runs after submission while the actual sendFrame awaits tracking", async () => {
  const r = captureRuntime({ twoHands: false, roi: false, fusion: false, material: true });
  let complete!: () => void;
  r.globals.tracker.send = () => {
    r.events.push("send");
    return new Promise<void>(resolve => { complete = resolve; });
  };
  const task = r.run();
  assert.deepEqual(r.events, ["send", "material:1"]);
  complete(); await task;
  assert.equal(r.counters.errors, 0);
});

test("disabled Hands material candidate skips the fallback callback", async () => {
  const r = captureRuntime({ material: false });
  r.globals.rebuildHandsFallbackMaterial = () => { throw Error("disabled material callback"); };
  await r.run();
  assert.equal(r.counters.errors, 0);
  assert.deepEqual(r.events, ["send"]);
});

test("native Hands submits the retained source frame and preserves its timing", async () => {
  const r = captureRuntime({ twoHands: false, roi: false, fusion: true });
  const pixels = new Uint8Array([91, 82, 73, 255, 64, 55, 46, 255]);
  const image = { pixels } as unknown as VideoFrame;
  await r.run(image, { sequence: 44, mediaTime: 8.25, observedAt: 987, width: 2, height: 1 });
  assert.equal(r.counters.errors, 0);
  assert.deepEqual(r.tracked[0].pixels, pixels);
  assert.deepEqual(r.segmented[0].pixels, pixels);
  assert.equal(r.tracked[0].image, r.segmented[0].image);
  assert.equal(r.segmented[0].sequence, 1);
  assert.equal(r.segmented[0].mediaTime, 8.25);
  assert.equal(r.segmented[0].observedAt, 987);
  assert.notDeepEqual(r.tracked[0].pixels, r.video.pixels);
  assert.equal(r.counters.bitmapsClosed, 0);
});

test("native input stays unconverted when recovery and segmentation are disabled", async () => {
  const r = captureRuntime({ twoHands: false, roi: false, fusion: false });
  const image = { pixels: new Uint8Array([7, 8, 9, 255, 4, 5, 6, 255]) } as unknown as VideoFrame;
  await r.run(image, { sequence: 7, mediaTime: 2, observedAt: 900, width: 2, height: 1 });
  assert.equal(r.counters.errors, 0);
  assert.equal(r.tracked[0].image, image);
  assert.equal(r.counters.draws, 0);
  assert.equal(r.counters.bitmapsClosed, 0);
});

test("unsupported native upload releases its bitmap after success and stale-session rejection", async () => {
  for (const stale of [false, true]) {
    const r = captureRuntime({ twoHands: false, roi: false, fusion: false, nativeInput: false });
    const create = r.globals.createImageBitmap;
    r.globals.createImageBitmap = async frame => {
      const bitmap = await create(frame);
      if (stale) r.globals.signal.aborted = true;
      return bitmap;
    };
    const pixels = new Uint8Array([91, 82, 73, 255, 64, 55, 46, 255]);
    await r.run({ pixels } as unknown as VideoFrame,
      { sequence: 3, mediaTime: 3, observedAt: 900, width: 2, height: 1 });
    assert.equal(r.counters.errors, 0);
    assert.equal(r.counters.bitmapsClosed, 1);
    assert.equal(r.tracked.length, stale ? 0 : 1);
    if (!stale) assert.deepEqual(r.tracked[0].pixels, pixels);
    assert.equal(r.globals.activePreviewTicket, undefined);
    assert.equal(r.globals.activeLegacyFrame, undefined);
  }
});
