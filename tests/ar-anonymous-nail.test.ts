import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import {
  advanceArAnonymousNailTrack,
  arAnonymousMasksOverlap,
  composeArAnonymousNailTransform,
  getArAnonymousNailRender,
  paintArAnonymousNailPaths,
  type ArAnonymousNailCanvasContext,
} from "../src/lib/ar-anonymous-nail.ts";
import type { ArSegFrameIdentity } from "../src/lib/ar-seg-mask.ts";
import type { ArSegKeyframeResponse, NailCoarseInstance } from "../src/lib/nail-texture-recognition/stage-a-coarse.ts";

const pink = "#E8A0BF";
function sourceMask(originX = 480) {
  return {
    width: 40, height: 20, data: new Uint8Array(800).fill(1),
    originX, originY: 180, scaleX: 1, scaleY: 1, sourceWidth: 1000, sourceHeight: 500,
  };
}

function frame(overrides: Partial<ArSegFrameIdentity> = {}): ArSegFrameIdentity {
  return {
    sessionEpoch: 1, sequence: 2, mediaTime: 1.1, capturedAt: 1100,
    sourceWidth: 1000, sourceHeight: 500, layoutKey: "390:844:1000:500", ...overrides,
  };
}

function instance(overrides: Partial<NailCoarseInstance> = {}): NailCoarseInstance {
  return {
    cx: 0.5, cy: 0.4, w: 0.04, h: 0.08, angle: 0, score: 0.9,
    mask: sourceMask(),
    ...overrides,
  };
}

function response(overrides: Partial<ArSegKeyframeResponse> = {}): ArSegKeyframeResponse {
  return {
    id: "seg-1-1", sessionEpoch: 1, sequence: 1, mediaTime: 1, capturedAt: 1000,
    sourceWidth: 1000, sourceHeight: 500, layoutKey: "390:844:1000:500",
    instances: [instance()], elapsedMs: 45, warnings: [], available: true,
    ...overrides,
  };
}

function options(overrides: Partial<Parameters<typeof getArAnonymousNailRender>[2]> = {}) {
  return {
    nowMs: 1100, handCount: 0, sourceTargetCount: 0, availablePathCount: 1,
    mode: "color", colors: Array(5).fill(pink), ...overrides,
  };
}

function singleTrack() {
  const pathA = {} as Path2D;
  const pathB = {} as Path2D;
  const firstResponse = response();
  let track = advanceArAnonymousNailTrack(undefined, firstResponse,
    frame({ sequence: 1, mediaTime: 1, capturedAt: 1000 }), { nowMs: 1100, sourceTargetCount: 0, path: pathA });
  assert.ok(track);
  assert.equal(track.previous, undefined);
  const secondResponse = response({
    id: "seg-1-2", sequence: 2, mediaTime: 1.1, capturedAt: 1100,
    instances: [instance({ cx: 0.503, mask: sourceMask(483) })],
  });
  track = advanceArAnonymousNailTrack(track, secondResponse, frame(), {
    nowMs: 1120, sourceTargetCount: 0, path: pathB,
  });
  assert.ok(track?.previous);
  return { track, response: secondResponse, path: pathB };
}

test("fractional mask cells intersect even when neither foreground center is inside the other", () => {
  const horizontal = { ...sourceMask(), width: 1, height: 1, data: new Uint8Array([1]),
    originX: 10, originY: 14, scaleX: 10, scaleY: 2 };
  const vertical = { ...horizontal, originX: 18, originY: 11, scaleX: 2, scaleY: 10 };
  // The drawn rectangles share [18,20] x [14,16], but centers (15,15)/(19,16) miss.
  assert.equal(arAnonymousMasksOverlap(horizontal, vertical), true);
  assert.equal(arAnonymousMasksOverlap(vertical, horizontal), true);
  assert.equal(arAnonymousMasksOverlap(horizontal, { ...vertical, originX: 20 }), false);
  assert.equal(arAnonymousMasksOverlap(horizontal, { ...vertical, originY: 16 }), false);
});

test("mask overlap clips actual cells to the source and respects holes and different grids", () => {
  const a = { ...sourceMask(), width: 3, height: 2, data: new Uint8Array([1, 0, 1, 0, 1, 0]),
    originX: -1, originY: -1, scaleX: 2, scaleY: 2 };
  const cell = { ...a, width: 1, height: 1, data: new Uint8Array([1]),
    originX: 0.25, originY: 0.25, scaleX: 0.25, scaleY: 0.25 };
  assert.equal(arAnonymousMasksOverlap(a, cell), true);
  assert.equal(arAnonymousMasksOverlap(cell, a), true);
  assert.equal(arAnonymousMasksOverlap(a, { ...cell, originX: 1.25 }), false);
  assert.equal(arAnonymousMasksOverlap(a, { ...cell, originX: -0.5, originY: -0.5 }), false);
  assert.equal(arAnonymousMasksOverlap(a, { ...cell, data: new Uint8Array([0]) }), false);
  assert.equal(arAnonymousMasksOverlap(a, { ...cell, sourceWidth: 999 }), false);
});

test("source-area overlap matches an independent cell-pair oracle on fractional grids", () => {
  type Mask = ReturnType<typeof sourceMask>;
  function cells(mask: Mask) {
    return Array.from(mask.data, (value, index) => {
      const x = index % mask.width, y = Math.floor(index / mask.width);
      return { value, left: Math.max(0, mask.originX + x * mask.scaleX),
        right: Math.min(mask.sourceWidth, mask.originX + (x + 1) * mask.scaleX),
        top: Math.max(0, mask.originY + y * mask.scaleY),
        bottom: Math.min(mask.sourceHeight, mask.originY + (y + 1) * mask.scaleY) };
    }).filter(cell => cell.value && cell.left < cell.right && cell.top < cell.bottom);
  }
  let seed = 781;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const scales = [.25, .5, .75, 1.25, 2, 3];
  function mask(): Mask {
    const width = 2 + Math.floor(random() * 4), height = 2 + Math.floor(random() * 4);
    const data = Uint8Array.from({ length: width * height }, () => random() < .35 ? 1 : 0);
    // A visible centre keeps this fixture inside the existing admission contract.
    data[data.length - 1] = 1;
    return { ...sourceMask(), width, height, data, originX: -.25 + Math.floor(random() * 24) / 4,
      originY: -.25 + Math.floor(random() * 24) / 4,
      scaleX: scales[Math.floor(random() * scales.length)], scaleY: scales[Math.floor(random() * scales.length)] };
  }
  for (let index = 0; index < 2000; index++) {
    const a = mask(), sampled = mask();
    const b = index % 2 ? sampled : { ...a, data: Uint8Array.from(a.data, () => random() < .5 ? 1 : 0) };
    b.data[b.data.length - 1] = 1;
    const ca = cells(a), cb = cells(b);
    const expected = ca.some(x => cb.some(y => Math.max(x.left, y.left) < Math.min(x.right, y.right) &&
      Math.max(x.top, y.top) < Math.min(x.bottom, y.bottom)));
    assert.equal(arAnonymousMasksOverlap(a, b), expected, `forward pair ${index}`);
    assert.equal(arAnonymousMasksOverlap(b, a), expected, `reverse pair ${index}`);
  }
});

test("anonymous mask must overlap a second fresh source mask before becoming drawable", () => {
  const first = response();
  const initial = advanceArAnonymousNailTrack(undefined, first,
    frame({ sequence: 1, mediaTime: 1, capturedAt: 1000 }), { nowMs: 1100, sourceTargetCount: 0, path: {} as Path2D });
  assert.ok(initial);
  const notYetTracked = getArAnonymousNailRender(first,
    frame({ sequence: 2, mediaTime: 1.1, capturedAt: 1100 }), options(), initial);
  assert.equal(notYetTracked, null);
  const { track } = singleTrack();
  const predicted = getArAnonymousNailRender(response({ ...track.current, instances: [track.current.instance] }),
    frame({ sequence: 3, mediaTime: 1.133, capturedAt: 1133 }), options({ nowMs: 1140 }), track);
  assert.ok(predicted);
  assert.ok(Math.abs(predicted.sourceTransform.e - 1) < 0.01);
  assert.equal(predicted.path, track.current.path);
});

test("anonymous mask preview fails closed for hands, source targets, or per-finger styling", () => {
  const { track, response: sample } = singleTrack();
  const current = frame({ sequence: 3, mediaTime: 1.133, capturedAt: 1133 });
  for (const candidate of [
    options({ handCount: 1 }),
    options({ sourceTargetCount: 1 }),
    options({ availablePathCount: 0 }),
    options({ availablePathCount: 2 }),
    options({ mode: "texture" }),
    options({ colors: [pink, pink, "#000000", pink, pink] }),
    options({ colors: [pink, pink, pink] }),
    options({ colors: Array(5).fill("transparent") }),
  ]) assert.equal(getArAnonymousNailRender(sample, current, candidate, track), null);
});

test("anonymous tracking resets for nonoverlapping masks, multiple candidates, or target-owned frames", () => {
  const { track } = singleTrack();
  const first = track.current;
  const moved = response({
    id: "seg-1-3", sequence: 3, mediaTime: 1.2, capturedAt: 1200,
    instances: [instance({ cx: 0.56, mask: sourceMask(540) })],
  });
  const reset = advanceArAnonymousNailTrack(track, moved, frame({ sequence: 3, mediaTime: 1.2, capturedAt: 1200 }), {
    nowMs: 1220, sourceTargetCount: 0, path: {} as Path2D,
  });
  assert.ok(reset);
  assert.equal(reset.previous, undefined);
  assert.equal(first.sequence, 2);
  assert.equal(advanceArAnonymousNailTrack(track, response({
    sequence: 3, mediaTime: 1.2, capturedAt: 1200, instances: [instance(), instance({ cx: 0.6 })],
  }), frame({ sequence: 3, mediaTime: 1.2, capturedAt: 1200 }), {
    nowMs: 1220, sourceTargetCount: 0, path: {} as Path2D,
  }), undefined);
  assert.equal(advanceArAnonymousNailTrack(track, response({
    sequence: 3, mediaTime: 1.2, capturedAt: 1200, instances: [instance({ score: 0.2 })],
  }), frame({ sequence: 3, mediaTime: 1.2, capturedAt: 1200 }), {
    nowMs: 1220, sourceTargetCount: 0, path: {} as Path2D,
  }), undefined);
  assert.equal(advanceArAnonymousNailTrack(track, response({
    sequence: 3, mediaTime: 1.2, capturedAt: 1200,
  }), frame({ sequence: 3, mediaTime: 1.2, capturedAt: 1200 }), {
    nowMs: 1220, sourceTargetCount: 1, path: {} as Path2D,
  }), undefined);
});

test("expired, stale-layout, or unavailable evidence never predicts a mask", () => {
  const { track, response: sample } = singleTrack();
  assert.equal(getArAnonymousNailRender(sample, frame({ sequence: 4, mediaTime: 1.3, capturedAt: 1300 }),
    options({ nowMs: 1300 }), track), null);
  assert.equal(getArAnonymousNailRender(sample, frame({ sequence: 3, mediaTime: 1.133, capturedAt: 1133, layoutKey: "changed" }),
    options({ nowMs: 1140 }), track), null);
  assert.equal(getArAnonymousNailRender({ ...sample, available: false },
    frame({ sequence: 3, mediaTime: 1.133, capturedAt: 1133 }), options({ nowMs: 1140 }), track), null);
});

test("source motion beyond the established displacement guard is withheld", () => {
  const first = response();
  let track = advanceArAnonymousNailTrack(undefined, first,
    frame({ sequence: 1, mediaTime: 1, capturedAt: 1000 }), { nowMs: 1100, sourceTargetCount: 0, path: {} as Path2D });
  assert.ok(track);
  const second = response({
    sequence: 2, mediaTime: 1.1, capturedAt: 1100,
    instances: [instance({ cx: 0.538, mask: sourceMask(518) })],
  });
  track = advanceArAnonymousNailTrack(track, second, frame(), { nowMs: 1120, sourceTargetCount: 0, path: {} as Path2D });
  assert.ok(track?.previous);
  assert.equal(getArAnonymousNailRender(second, frame({ sequence: 3, mediaTime: 1.2, capturedAt: 1200 }),
    options({ nowMs: 1220 }), track), null);
});

test("shape changes that cannot be represented by uniform scale are withheld", () => {
  const first = response();
  let track = advanceArAnonymousNailTrack(undefined, first,
    frame({ sequence: 1, mediaTime: 1, capturedAt: 1000 }), { nowMs: 1100, sourceTargetCount: 0, path: {} as Path2D });
  assert.ok(track);
  const second = response({
    sequence: 2, mediaTime: 1.1, capturedAt: 1100,
    instances: [instance({ w: 0.08, h: 0.04 })],
  });
  track = advanceArAnonymousNailTrack(track, second, frame(), { nowMs: 1120, sourceTargetCount: 0, path: {} as Path2D });
  assert.ok(track?.previous);
  assert.equal(getArAnonymousNailRender(second, frame({ sequence: 3, mediaTime: 1.133, capturedAt: 1133 }),
    options({ nowMs: 1140 }), track), null);
});

test("anonymous prediction with excessive scale or rotation is withheld", () => {
  const initial = singleTrack().track;
  for (const instanceChange of [
    { w: 0.056, h: 0.112 },
    { angle: 40 * Math.PI / 180 },
  ]) {
    const next = response({
      sequence: 3, mediaTime: 1.2, capturedAt: 1200,
      instances: [instance({ ...instanceChange, mask: sourceMask(483) })],
    });
    const track = advanceArAnonymousNailTrack(initial, next,
      frame({ sequence: 3, mediaTime: 1.2, capturedAt: 1200 }), { nowMs: 1220, sourceTargetCount: 0, path: {} as Path2D });
    assert.ok(track?.previous);
    assert.equal(getArAnonymousNailRender(next, frame({ sequence: 4, mediaTime: 1.3, capturedAt: 1300 }),
      options({ nowMs: 1320 }), track), null);
  }
});

test("principal-axis wrap projects the small signed rotation in both directions", () => {
  // The second pair reproduces Stage-A's captured -88.32 -> +89.12 degree transition.
  for (const [previousAngle, currentAngle] of [[89, -89], [-88.3177, 89.1183], [0, 180], [-89, 89]]) {
    const first = response({ instances: [instance({ angle: previousAngle * Math.PI / 180 })] });
    const initial = advanceArAnonymousNailTrack(undefined, first, first,
      { nowMs: 1020, sourceTargetCount: 0, path: {} as Path2D });
    const second = response({ sequence: 2, mediaTime: 1.1, capturedAt: 1100,
      instances: [instance({ angle: currentAngle * Math.PI / 180 })] });
    const track = advanceArAnonymousNailTrack(initial, second, second,
      { nowMs: 1120, sourceTargetCount: 0, path: {} as Path2D });
    const render = getArAnonymousNailRender(second,
      frame({ sequence: 3, mediaTime: 1.2, capturedAt: 1200 }), options({ nowMs: 1220 }), track);
    assert.ok(render);
    const delta = currentAngle - previousAngle;
    const expected = (delta > 90 ? delta - 180 : delta <= -90 ? delta + 180 : delta) * Math.PI / 180;
    assert.ok(Math.abs(Math.atan2(render.sourceTransform.b, render.sourceTransform.a) - expected) < 1e-10);
    // Keep the source centre fixed while rotating its actual mask path.
    assert.ok(Math.abs(render.sourceTransform.a * 500 + render.sourceTransform.c * 200 + render.sourceTransform.e - 500) < 1e-9);
    assert.ok(Math.abs(render.sourceTransform.b * 500 + render.sourceTransform.d * 200 + render.sourceTransform.f - 200) < 1e-9);
    assert.equal(getArAnonymousNailRender(second,
      frame({ sequence: 4, mediaTime: 1.251, capturedAt: 1251 }), options({ nowMs: 1251 }), track), null);
  }
});

test("principal-axis wrap still withholds real axis motion beyond 25 degrees", () => {
  for (const angle of [26, -26, 89, -89, 154, -154]) {
    const first = response();
    const initial = advanceArAnonymousNailTrack(undefined, first, first,
      { nowMs: 1020, sourceTargetCount: 0, path: {} as Path2D });
    const second = response({ sequence: 2, mediaTime: 1.1, capturedAt: 1100,
      instances: [instance({ angle: angle * Math.PI / 180 })] });
    const track = advanceArAnonymousNailTrack(initial, second, second,
      { nowMs: 1120, sourceTargetCount: 0, path: {} as Path2D });
    assert.equal(getArAnonymousNailRender(second,
      frame({ sequence: 3, mediaTime: 1.2, capturedAt: 1200 }), options({ nowMs: 1220 }), track), null);
  }
});

test("anonymous paths compose source prediction with the video cover transform and restore Canvas state", () => {
  const { track, response: sample } = singleTrack();
  const render = getArAnonymousNailRender(sample, frame({ sequence: 3, mediaTime: 1.133, capturedAt: 1133 }),
    options({ nowMs: 1140 }), track);
  assert.ok(render);
  const transform = composeArAnonymousNailTransform(render.sourceTransform, { scale: 1.5, offsetX: -20, offsetY: 4 });
  assert.ok(Math.abs(transform.e - (1.5 * render.sourceTransform.e - 20)) < 1e-8);
  assert.ok(Math.abs(transform.f - (1.5 * render.sourceTransform.f + 4)) < 1e-8);

  const calls: unknown[][] = [];
  const context: ArAnonymousNailCanvasContext = {
    fillStyle: "",
    save() { calls.push(["save"]); },
    restore() { calls.push(["restore"]); },
    setTransform(a, b, c, d, e, f) { calls.push(["transform", a, b, c, d, e, f]); },
    fill(path) { calls.push(["fill", path]); },
  };
  assert.equal(paintArAnonymousNailPaths(context, [render.path], render.color, transform), true);
  assert.equal(context.fillStyle, pink);
  assert.deepEqual(calls, [
    ["save"], ["transform", transform.a, transform.b, transform.c, transform.d, transform.e, transform.f],
    ["fill", render.path], ["restore"],
  ]);
});

test("anonymous mask draw restores state after a canvas exception", () => {
  const calls: string[] = [];
  const context: ArAnonymousNailCanvasContext = {
    fillStyle: "",
    save() { calls.push("save"); },
    restore() { calls.push("restore"); },
    setTransform() { calls.push("transform"); },
    fill() { throw new Error("synthetic canvas failure"); },
  };
  assert.throws(() => paintArAnonymousNailPaths(context, [{} as Path2D], pink,
    { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }), /synthetic canvas failure/);
  assert.deepEqual(calls, ["save", "transform", "restore"]);
});

test("ArView connects anonymous tracking and painting only in the no-hand branch", () => {
  const source = ts.createSourceFile(
    "ArView.tsx",
    readFileSync(new URL("../src/components/ArView.tsx", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let emptyHandBranch: ts.Statement | undefined;
  function visit(node: ts.Node) {
    if (ts.isIfStatement(node) && node.expression.getText(source) === "res.multiHandLandmarks?.length") {
      emptyHandBranch = node.elseStatement;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(emptyHandBranch);
  const branch = emptyHandBranch.getText(source);
  assert.match(branch, /segEvidence\.targets\.length === 0/);
  assert.match(branch, /getArAnonymousNailRenders\(/);
  assert.match(branch, /paintArAnonymousNailPaths\(/);
  assert.match(source.getText(), /advanceArAnonymousNails\(/);
});
