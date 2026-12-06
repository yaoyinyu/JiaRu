import assert from "node:assert/strict";
import { test } from "node:test";
import { getArSegProjectionConflicts, type ArSegProjectedRegion } from "../src/lib/ar-seg-projection-conflicts.ts";
import { getArSegMaskProjection } from "../src/lib/ar-seg-projection.ts";

function region(x: number, y = 20, width = 10, height = 10): ArSegProjectedRegion {
  return { runs: [{ x, y, width, height }], projection: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } };
}

test("separate source masks that collide after valid distal motion pause both", () => {
  const size = { sourceWidth: 100, sourceHeight: 100 };
  const a = { bindingId: "left", fingerId: 1, tip: { x: .2, y: .2 }, base: { x: .2, y: .5 } };
  const b = { ...a, bindingId: "right", tip: { x: .4, y: .2 }, base: { x: .4, y: .5 } };
  const regions = [region(15), region(35), region(75)];
  assert.deepEqual([...getArSegProjectionConflicts(regions)], []);
  regions[0].projection = getArSegMaskProjection(a, { ...a, tip: { x: .3, y: .2 }, base: { x: .3, y: .5 } }, size)!;
  regions[1].projection = getArSegMaskProjection(b, { ...b, tip: { x: .3, y: .2 }, base: { x: .3, y: .5 } }, size)!;
  assert.deepEqual([...getArSegProjectionConflicts(regions)], [0, 1]);
  assert.equal(regions[2].projection.e, 0);
});

test("edge contact remains independent and collision chains pause every participant", () => {
  assert.deepEqual([...getArSegProjectionConflicts([region(0), region(10)])], []);
  assert.deepEqual([...getArSegProjectionConflicts([region(0), region(9), region(18), region(50)])], [0, 1, 2]);
});

test("rotated thin masks with overlapping bounding boxes remain separate", () => {
  const first = region(0, 0, 20, 1), second = region(0, 0, 20, 1);
  const s = Math.SQRT1_2;
  first.projection = { a: s, b: s, c: -s, d: s, e: 20, f: 20 };
  second.projection = { ...first.projection, e: 18, f: 22 };
  assert.deepEqual([...getArSegProjectionConflicts([first, second])], []);
  second.projection = { ...first.projection, e: 19.8, f: 20.2 };
  assert.deepEqual([...getArSegProjectionConflicts([first, second])], [0, 1]);
});

test("foreground gaps are respected instead of pausing overlapping outer bounds", () => {
  const ring = region(0);
  ring.runs = [{ x: 0, y: 0, width: 30, height: 2 }, { x: 0, y: 28, width: 30, height: 2 }];
  assert.deepEqual([...getArSegProjectionConflicts([ring, region(10, 10)])], []);
});

test("invalid transforms pause the affected target without mutating geometry", () => {
  const regions = [region(0), region(30), region(60)];
  regions[1].projection.a = NaN;
  regions[2].projection.d = 0;
  const original = structuredClone(regions);
  assert.deepEqual([...getArSegProjectionConflicts(regions)], [1, 2]);
  assert.deepEqual(regions, original);
});

test("stationary scale and fractional movement preserve strict positive-area overlap", () => {
  const a = region(0), b = region(10);
  b.projection.e = -.001;
  assert.deepEqual([...getArSegProjectionConflicts([a, b])], [0, 1]);
  b.projection.e = .001;
  assert.deepEqual([...getArSegProjectionConflicts([a, b])], []);
});

function rectangle(x: number, y: number, width: number, height: number) {
  return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }];
}

test("continuous edges that extend beyond separate binary masks pause both targets", () => {
  const first = region(0), second = region(12), unrelated = region(50);
  assert.deepEqual([...getArSegProjectionConflicts([first, second, unrelated])], []);
  first.contour = [rectangle(0, 20, 11.5, 10)];
  second.contour = [rectangle(11, 20, 11, 10)];
  assert.deepEqual([...getArSegProjectionConflicts([first, second, unrelated])], [0, 1]);
  second.projection.e = 1;
  assert.deepEqual([...getArSegProjectionConflicts([first, second, unrelated])], []);
});

test("actual contour shape preserves holes, edge contact and concave outer-bound gaps", () => {
  const first = region(0), second = region(0);
  first.contour = [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }]];
  second.contour = [[{ x: 10, y: 10 }, { x: 10, y: 1 }, { x: 1, y: 10 }]];
  assert.deepEqual([...getArSegProjectionConflicts([first, second])], []);
  second.contour = [[{ x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }]];
  assert.deepEqual([...getArSegProjectionConflicts([first, second])], []);
  second.contour = [[{ x: 10, y: 10 }, { x: 10, y: -1 }, { x: -1, y: 10 }]];
  assert.deepEqual([...getArSegProjectionConflicts([first, second])], [0, 1]);
  first.contour = [rectangle(0, 0, 30, 2), rectangle(0, 28, 30, 2), rectangle(0, 2, 2, 26), rectangle(28, 2, 2, 26)];
  second.contour = [rectangle(5, 5, 20, 20)];
  assert.deepEqual([...getArSegProjectionConflicts([first, second])], []);
});

test("duplicate and degenerate contour pieces preserve valid filled regions", () => {
  const first = region(0), second = region(0);
  const rect = rectangle(0, 0, 10, 10);
  first.contour = [[rect[0], rect[0], ...rect.slice(1), rect[0]], [{ x: 20, y: 20 }, { x: 21, y: 21 }, { x: 22, y: 22 }]];
  second.contour = [rectangle(9, 9, 3, 3)];
  assert.deepEqual([...getArSegProjectionConflicts([first, second])], [0, 1]);
});

test("invalid continuous geometry pauses only affected targets", () => {
  const concave = region(0), invalid = region(30), valid = region(60);
  concave.contour = [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 2, y: 2 }, { x: 10, y: 10 }, { x: 0, y: 10 }]];
  invalid.contour = [rectangle(NaN, 20, 10, 10)];
  assert.deepEqual([...getArSegProjectionConflicts([concave, invalid, valid])], [0, 1]);
});

test("self-intersecting stars with consistent local turns are rejected", () => {
  const star = region(0), valid = region(60);
  const points = Array.from({ length: 5 }, (_, i) => ({ x: Math.cos(i * 2 * Math.PI / 5), y: Math.sin(i * 2 * Math.PI / 5) }));
  star.contour = [[points[0], points[2], points[4], points[1], points[3]]];
  assert.deepEqual([...getArSegProjectionConflicts([star, valid])], [0]);
});
