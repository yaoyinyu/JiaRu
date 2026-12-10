import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { advanceArAnonymousNails, getArAnonymousNailRenders } from "../src/lib/ar-anonymous-nails.ts";
import type { ArSegKeyframeResponse, NailCoarseInstance } from "../src/lib/nail-texture-recognition/stage-a-coarse.ts";
import type { ArSegFrameIdentity } from "../src/lib/ar-seg-mask.ts";
import { composeArAnonymousNailTransform, paintArAnonymousNailPaths } from "../src/lib/ar-anonymous-nail.ts";
import { calculateCoverVideoLayout } from "../src/lib/ar-video-layout.ts";

const color = "#A12345";
function instance(x: number, y = 100): NailCoarseInstance {
  return { cx: (x + 10) / 1000, cy: (y + 10) / 500, w: .02, h: .04, angle: 0, score: .9,
    mask: { width: 20, height: 20, originX: x, originY: y, scaleX: 1, scaleY: 1,
      sourceWidth: 1000, sourceHeight: 500, data: new Uint8Array(400).fill(1) } };
}
function response(sequence = 1, instances = [instance(100), instance(300)]): ArSegKeyframeResponse {
  return { id: "seg-" + sequence, sessionEpoch: 1, sequence, mediaTime: 1 + (sequence - 1) * .1,
    capturedAt: 1000 + (sequence - 1) * 100, sourceWidth: 1000, sourceHeight: 500, layoutKey: "same",
    instances, elapsedMs: 80, available: true, warnings: [] };
}
function advance(previous: ReturnType<typeof advanceArAnonymousNails>, r: ArSegKeyframeResponse,
  options: Partial<Parameters<typeof advanceArAnonymousNails>[3]> = {}) {
  return advanceArAnonymousNails(previous, r, r, { nowMs: r.capturedAt + 20, sourceTargetCount: 0,
    paths: new Map(r.instances.map((_, index) => [index, {} as Path2D])), ...options });
}
function renders(r: ArSegKeyframeResponse, state: ReturnType<typeof advanceArAnonymousNails>,
  frame: ArSegFrameIdentity = r, extra: Partial<Parameters<typeof getArAnonymousNailRenders>[2]> = {}) {
  return getArAnonymousNailRenders(r, frame, { nowMs: frame.capturedAt + 20, handCount: 0,
    sourceTargetCount: 0, availablePathCount: r.instances.length, mode: "color", colors: Array(5).fill(color), ...extra }, state);
}
function pair(next = [instance(103), instance(303)]) {
  const first = response(); const a = advance(undefined, first)!;
  const second = response(2, next); const b = advance(a, second)!;
  return { first, a, second, b };
}

test("multiple anonymous nails require two actual overlapping source masks each", () => {
  const { first, a, second, b } = pair();
  assert.equal(renders(first, a).length, 0);
  assert.equal(renders(second, b).length, 2);
  assert.deepEqual(b.targets.map(t => t.id), a.targets.map(t => t.id));
  assert.ok(b.targets.every(t => t.track.previous?.capturedAt === 1000));
  assert.equal(second.capturedAt, 1100);
});

test("detector order reversals preserve independent mask identities and paths", () => {
  const { a, second, b } = pair([instance(303), instance(103)]);
  assert.deepEqual(b.targets.map(t => t.id), a.targets.map(t => t.id).reverse());
  const projected = renders(second, b, { ...second, sequence: 3, mediaTime: 1.133, capturedAt: 1133 });
  assert.equal(projected.length, 2);
  for (const r of projected) {
    const target = b.targets.find(t => t.id === r.id)!;
    assert.equal(r.path, target.track.current.path);
    assert.equal(r.instanceIndex, target.instanceIndex);
    assert.ok(Math.abs(r.sourceTransform.e - .99) < .001);
  }
});

test("new and reacquired targets warm up alone while other visible targets continue", () => {
  const { second, b } = pair();
  const third = response(3, [instance(106), instance(700)]);
  const c = advance(b, third)!;
  assert.equal(renders(third, c).length, 1);
  assert.equal(c.targets[0].id, b.targets[0].id);
  assert.equal(c.targets[1].track.previous, undefined);
  const fourth = response(4, [instance(109), instance(309)]);
  const d = advance(c, fourth)!;
  assert.equal(renders(fourth, d).length, 1);
  assert.notEqual(d.targets[1].id, b.targets[1].id);
  assert.equal(second.instances.length, 2);
});

test("one-to-many and many-to-one source overlaps restart only ambiguous histories", () => {
  const { a } = pair();
  const split = response(2, [instance(95), instance(116), instance(303)]);
  const b = advance(a, split)!;
  assert.equal(b.targets.length, 3);
  assert.deepEqual(b.targets.map(t => !!t.track.previous), [false, false, true]);
  assert.equal(renders(split, b).length, 1);
  const wide = instance(94); wide.mask!.width = 45; wide.mask!.data = new Uint8Array(900).fill(1); wide.w = .045;
  const merged = response(3, [wide, instance(306)]);
  const c = advance(b, merged)!;
  assert.deepEqual(c.targets.map(t => !!t.track.previous), [false, true]);
  assert.equal(renders(merged, c).length, 1);
});

test("duplicate and overlapping current candidates remain withheld across repeated frames", () => {
  let state: ReturnType<typeof advanceArAnonymousNails>;
  for (let sequence = 1; sequence < 5; sequence++) {
    const r = response(sequence, [instance(100), instance(100), instance(300)]);
    state = advance(state, r);
    assert.equal(state?.targets.length, 1);
    assert.equal(renders(r, state).length, sequence === 1 ? 0 : 1);
    assert.equal(state?.targets[0].instanceIndex, 2);
  }
});

test("crossed cells on different grids withhold both candidates and preserve a third nail", () => {
  const horizontal = instance(10, 14), vertical = instance(18, 11);
  horizontal.mask = { ...horizontal.mask!, width: 1, height: 1, scaleX: 10, scaleY: 2, data: new Uint8Array([1]) };
  vertical.mask = { ...vertical.mask!, width: 1, height: 1, scaleX: 2, scaleY: 10, data: new Uint8Array([1]) };
  let state: ReturnType<typeof advanceArAnonymousNails>;
  for (let sequence = 1; sequence <= 3; sequence++) {
    const r = response(sequence, [horizontal, vertical, instance(300)]);
    state = advance(state, r);
    assert.deepEqual(state?.targets.map(t => t.instanceIndex), [2]);
    assert.deepEqual(renders(r, state).map(t => t.instanceIndex), sequence === 1 ? [] : [2]);
  }
});

test("a thin source-area intersection preserves a unique history across different grids", () => {
  const first = instance(10, 14);
  first.mask = { ...first.mask!, width: 1, height: 1, scaleX: 10, scaleY: 2, data: new Uint8Array([1]) };
  const next = { ...first, mask: { ...first.mask, originX: 18, originY: 11, scaleX: 2, scaleY: 10 } };
  // Freeze geometry to isolate overlap association from the separate motion guards.
  const r1 = response(1, [first, instance(300)]), a = advance(undefined, r1)!;
  const r2 = response(2, [next, instance(300)]), b = advance(a, r2)!;
  assert.deepEqual(b.targets.map(t => t.id), a.targets.map(t => t.id));
  assert.ok(b.targets.every(t => t.track.previous?.sequence === 1));
  assert.equal(renders(r2, b).length, 2);
  assert.equal(renders(r2, b, { ...r2, sequence: 3, mediaTime: 1.251, capturedAt: 1251 }).length, 0);
});

test("predicted target collisions withhold both masks without dropping an unrelated nail", () => {
  const first = response(1, [instance(100), instance(140), instance(300)]);
  const a = advance(undefined, first)!;
  const second = response(2, [instance(109), instance(131), instance(300)]);
  const b = advance(a, second)!;
  assert.equal(renders(second, b).length, 3);
  const projected = renders(second, b, { ...second, sequence: 3, mediaTime: 1.2, capturedAt: 1200 });
  assert.equal(projected.length, 1);
  assert.equal(projected[0].instanceIndex, 2);
});

test("complementary visible masks retain both nails when only their outer bounds overlap", () => {
  const shaped = (x: number, data: number[]): NailCoarseInstance => {
    const sample = instance(x);
    sample.mask = { ...sample.mask!, width: 3, height: 3, scaleX: 10, scaleY: 10,
      data: new Uint8Array(data) };
    sample.contour = data.flatMap((value, index) => {
      if (!value) return [];
      const left = x + index % 3 * 10, top = 100 + Math.floor(index / 3) * 10;
      return [[{ x: left, y: top }, { x: left + 10, y: top },
        { x: left + 10, y: top + 10 }, { x: left, y: top + 10 }]];
    });
    return sample;
  };
  const upperLeft = [1, 1, 1, 1, 0, 0, 1, 0, 0];
  const lowerRight = [0, 0, 0, 0, 0, 1, 0, 1, 1];
  const first = response(1, [shaped(95, upperLeft), shaped(100, lowerRight), instance(300)]);
  const a = advance(undefined, first)!;
  const second = response(2, [shaped(100, upperLeft), shaped(100, lowerRight), instance(300)]);
  const b = advance(a, second)!;
  assert.deepEqual(b.targets.map(target => target.id), a.targets.map(target => target.id));
  for (const contourEnabled of [false, true]) {
    assert.deepEqual(renders(second, b, second, { contourEnabled }).map(item => item.instanceIndex), [0, 1, 2]);
    const collisionFrame = { ...second, sequence: 3, mediaTime: 1.2, capturedAt: 1200 };
    assert.deepEqual(renders(second, b, collisionFrame, { contourEnabled }).map(item => item.instanceIndex), [2]);
    const expired = { ...collisionFrame, mediaTime: 1.251, capturedAt: 1251 };
    assert.equal(renders(second, b, expired, { contourEnabled }).length, 0);
  }
  assert.equal(second.capturedAt, 1100);
});

test("a nail in an observed foreground gap stays separate from a surrounding mask", () => {
  const ring = instance(100);
  ring.mask = { ...ring.mask!, width: 3, height: 3, scaleX: 10, scaleY: 10,
    data: new Uint8Array([1, 1, 1, 1, 0, 1, 1, 1, 1]) };
  const center = instance(110, 110);
  center.mask = { ...center.mask!, width: 1, height: 1, scaleX: 10, scaleY: 10,
    data: new Uint8Array([1]) };
  const first = response(1, [ring, center]);
  const a = advance(undefined, first)!;
  const second = response(2, [ring, center]);
  const b = advance(a, second)!;
  assert.deepEqual(renders(second, b).map(item => item.instanceIndex), [0, 1]);
});

test("missing paths and low scores never create target histories", () => {
  const first = response(1, [instance(100), { ...instance(300), score: .2 }, instance(500)]);
  const a = advance(undefined, first, { paths: new Map([[0, {} as Path2D], [1, {} as Path2D]]) })!;
  assert.equal(a.targets.length, 1);
  const second = response(2, [instance(103), instance(303), instance(503)]);
  const b = advance(a, second)!;
  assert.equal(renders(second, b).length, 1);
});

test("anonymous continuous edges with separate binary bounds pause together and recover without renewing evidence", () => {
  const sample = (x: number) => ({ ...instance(x), contour: [[
    { x: x - 2, y: 98 }, { x: x + 22, y: 98 }, { x: x + 22, y: 122 }, { x: x - 2, y: 122 },
  ]] });
  const first = response(1, [sample(100), sample(140), sample(300)]);
  const a = advance(undefined, first)!;
  const second = response(2, [sample(105), sample(135), sample(300)]);
  const b = advance(a, second)!;
  const later = { ...second, sequence: 3, mediaTime: 1.18, capturedAt: 1180 };
  assert.equal(renders(second, b, later).length, 3, "binary projected bounds still have a two-pixel gap");
  assert.deepEqual(renders(second, b, later, { contourEnabled: true }).map(r => r.instanceIndex), [2]);
  assert.equal(renders(second, b, second, { contourEnabled: true }).length, 3);
  assert.equal(renders(second, b, { ...later, capturedAt: 1251, mediaTime: 1.251 }, { contourEnabled: true }).length, 0);
  assert.equal(second.capturedAt, 1100);
  assert.ok(b.targets.every(t => t.track.previous?.capturedAt === 1000));
});

test("ten targets are supported and over-cap responses are rejected intact", () => {
  const samples = Array.from({ length: 10 }, (_, i) => instance(30 + i * 80));
  const a = advance(undefined, response(1, samples));
  const second = response(2, samples); const b = advance(a, second);
  assert.equal(renders(second, b).length, 10);
  const over = response(3, [...samples, instance(950)]);
  assert.equal(advance(b, over), undefined);
  assert.equal(over.instances.length, 11);
});

test("session, layout, dimensions, and time discontinuity require fresh two-mask history", () => {
  const { b } = pair();
  for (const change of [ { sessionEpoch: 2 }, { layoutKey: "changed" },
    { sequence: 4, capturedAt: 1300, mediaTime: 1.3 } ]) {
    const next = { ...response(3, [instance(106), instance(306)]), ...change };
    const state = advance(b, next)!;
    assert.ok(state); assert.ok(state.targets.every(t => !t.track.previous));
    assert.equal(renders(next, state).length, 0);
  }
  const dimensions = { ...response(3), sourceWidth: 900 };
  assert.equal(advance(b, dimensions), undefined);
});

test("repeated, backwards, unavailable, and expired responses never renew histories", () => {
  const { second, b } = pair();
  assert.equal(advance(b, second), undefined);
  assert.equal(advance(b, response()), undefined);
  assert.equal(advance(b, { ...response(3), available: false }), undefined);
  assert.equal(advance(b, response(3), { nowMs: 1351 }), undefined);
  assert.equal(renders(second, b, { ...second, sequence: 4, mediaTime: 1.3, capturedAt: 1300 }).length, 0);
  assert.equal(second.capturedAt, 1100);
});

test("hand ownership, styling, empty paths and a different response object refuse drawing", () => {
  const { second, b } = pair();
  for (const option of [{ handCount: 1 }, { sourceTargetCount: 1 }, { availablePathCount: 0 },
    { mode: "texture" }, { colors: [color, color, "#000000", color, color] }]) {
    assert.equal(renders(second, b, second, option).length, 0);
  }
  assert.equal(renders({ ...second }, b).length, 0);
  assert.equal(advance(b, response(3), { sourceTargetCount: 1 }), undefined);
});

test("per-target motion guards preserve stationary neighbors", () => {
  const { b } = pair();
  const moved = response(3, [instance(120), instance(303)]);
  moved.instances[0].angle = Math.PI / 3;
  const c = advance(b, moved)!;
  const projected = renders(moved, c, { ...moved, sequence: 4, mediaTime: 1.3, capturedAt: 1300 });
  assert.equal(projected.length, 1);
  assert.equal(projected[0].instanceIndex, 1);
});

test("each projected target paints its own path and restores Canvas state", () => {
  const { second, b } = pair();
  const draws: Path2D[] = [];
  let saves = 0, restores = 0;
  const context = { fillStyle: "", save() { saves++; }, restore() { restores++; }, setTransform() {},
    fill(path: Path2D) { draws.push(path); } };
  for (const item of renders(second, b)) paintArAnonymousNailPaths(context, [item.path], item.color, item.sourceTransform);
  assert.equal(draws.length, 2);
  assert.notEqual(draws[0], draws[1]);
  assert.equal(saves, 2); assert.equal(restores, 2); assert.equal(context.fillStyle, color);
});

test("actual no-hand renderer paints multiple anonymous paths without assigning finger ownership", () => {
  const source = ts.createSourceFile("ArView.tsx", readFileSync(new URL("../src/components/ArView.tsx", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let branch: ts.Statement | undefined;
  function visit(node: ts.Node) {
    if (ts.isIfStatement(node) && node.expression.getText(source) === "res.multiHandLandmarks?.length") branch = node.elseStatement;
    ts.forEachChild(node, visit);
  }
  visit(source); assert.ok(branch);
  const { second, b } = pair();
  for (const continuous of [false, true]) for (const mode of ["color", "texture"]) for (const owned of [false, true]) for (const expired of [false, true]) {
    const filled: Path2D[] = []; const visibility: boolean[][] = [];
    const globals = { emptyStreakRef: { current: 0 }, handCntUiRef: { current: 1 }, setHandCnt() {},
      orientationRef: { current: "back" }, setOrientation() {}, updateFingerVisibility(v: boolean[]) { visibility.push(v); },
      SEG_FUSION_ENABLED: true, SEG_CONTOUR_ENABLED: continuous, segEvidence: { response: second, targets: owned ? [{}] : [],
        paths: new Map(b.targets.map(t => [t.instanceIndex, t.track.current.path])) }, currentSegFrame: second,
      getArAnonymousNailRenders, anonymousNailTrack: b, performance: { now: () => expired ? 1251 : 1120 },
      modeRef: { current: mode }, colRef: { current: Array(5).fill(color) }, calculateCoverVideoLayout,
      vw: 1000, vh: 500, cvs: { width: 500, height: 250 },
      ctx: { fillStyle: "", save() {}, restore() {}, setTransform() {}, fill(path: Path2D) { filled.push(path); } },
      paintArAnonymousNailPaths, composeArAnonymousNailTransform, workerOverlayPainted: false, traceFrame: false };
    const script = ts.transpileModule(branch.getText(source), {
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
    }).outputText;
    runInNewContext(script, globals);
    assert.equal(filled.length, mode === "color" && !owned && !expired ? 2 : 0);
    assert.equal(globals.handCntUiRef.current, 0);
    assert.equal(globals.orientationRef.current, "none");
    assert.deepEqual(Array.from(visibility[0]), [false, false, false, false, false]);
  }
});
