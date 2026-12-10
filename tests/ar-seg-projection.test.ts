import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getArSegMaskProjection,
  getArSegMaskRunRectangles,
  type ArSegMaskProjection,
} from "../src/lib/ar-seg-projection.ts";
import type { ArSegFingerTarget } from "../src/lib/ar-seg-keyframe.ts";
import type { ArSegMask } from "../src/lib/ar-seg-mask.ts";

const size = { sourceWidth: 1000, sourceHeight: 500 };
function target(): ArSegFingerTarget {
  return { bindingId: "binding-a", fingerId: 0, tip: { x: 0.5, y: 0.4 }, base: { x: 0.5, y: 0.5 } };
}
function apply(matrix: ArSegMaskProjection, x: number, y: number) {
  return { x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f };
}
function almost(actual: number, expected: number) { assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`); }
function mask(data = [1, 1, 0, 1, 0, 1, 1, 0]): ArSegMask {
  return {
    width: 4, height: 2, data: new Uint8Array(data), originX: 100, originY: 50,
    scaleX: 2, scaleY: 3, ...size,
  };
}

test("stationary distal finger produces an identity source-pixel transform", () => {
  const matrix = getArSegMaskProjection(target(), target(), size);
  assert.ok(matrix);
  assert.equal(matrix.a, 1);
  assert.equal(matrix.b, 0);
  assert.equal(matrix.d, 1);
  assert.equal(matrix.e, 0);
  assert.equal(matrix.f, 0);
});

test("朝镜头的短投影沿共同中段方向移动真实mask，原运动保护保持", () => {
  const source: ArSegFingerTarget = {
    ...target(), base: { x: .5, y: .401 },
    foreshortened: { direction: { x: 0, y: -1 }, distalLength: 40 },
  };
  const identity = getArSegMaskProjection(source, source, size);
  assert.ok(identity);
  almost(identity.a, 1); almost(identity.b, 0); almost(identity.e, 0); almost(identity.f, 0);
  const moved = { ...source, tip: { x: .505, y: .4 }, base: { x: .505, y: .401 } };
  const matrix = getArSegMaskProjection(source, moved, size);
  assert.ok(matrix);
  almost(matrix.e, 5); almost(matrix.a, 1);
  const jumped = { ...source, tip: { x: .508, y: .4 }, base: { x: .508, y: .401 } };
  assert.equal(getArSegMaskProjection(source, jumped, size), null);
  assert.equal(getArSegMaskProjection(source, { ...source, foreshortened: { direction: { x: 0, y: -1 }, distalLength: 60 } }, size), null);
  assert.equal(getArSegMaskProjection(source, { ...source, foreshortened: { direction: { x: 1, y: 0 }, distalLength: 40 } }, size), null);
  assert.equal(getArSegMaskProjection(source, { ...source, foreshortened: { direction: { x: 0, y: -2 }, distalLength: 40 } }, size), null);
  assert.equal(getArSegMaskProjection(source, { ...source, foreshortened: undefined }, size), null);
});

test("cover映回的4px门贯通源轴大于4和真实长度小于4的两侧缩放", () => {
  for (const [minimumLength, distalLength, sourceDx] of [[8, 40, 6], [2, 3, .5]]) {
    const source: ArSegFingerTarget = {
      ...target(), base: { x: .5 + sourceDx / 1000, y: .4 },
      foreshortened: { direction: { x: 0, y: -1 }, distalLength, minimumLength },
    };
    const matrix = getArSegMaskProjection(source, source, size);
    assert.ok(matrix);
    almost(matrix.a, 1); almost(matrix.b, 0); almost(matrix.e, 0); almost(matrix.f, 0);
    const shifted = { ...source, tip: { x: source.tip.x + .1 / 1000, y: source.tip.y },
      base: { x: source.base.x + .1 / 1000, y: source.base.y } };
    const moved = getArSegMaskProjection(source, shifted, size);
    assert.ok(moved); almost(moved.e, .1);
    for (const invalid of [0, -1, NaN, Infinity]) assert.equal(getArSegMaskProjection(source,
      { ...source, foreshortened: { ...source.foreshortened!, minimumLength: invalid } }, size), null);
    assert.equal(getArSegMaskProjection(source, { ...source, foreshortened: { ...source.foreshortened!, distalLength: minimumLength / 2 } }, size), null);
  }
});

test("sideways motion maps source TIP and base to the current finger without changing scale", () => {
  const moved = target();
  moved.tip.x += 0.02;
  moved.base.x += 0.02;
  const matrix = getArSegMaskProjection(target(), moved, size);
  assert.ok(matrix);
  almost(matrix.e, 20);
  almost(matrix.f, 0);
  assert.deepEqual(apply(matrix, 500, 200), { x: 520, y: 200 });
  assert.deepEqual(apply(matrix, 500, 250), { x: 520, y: 250 });
});

test("rotation and scaling use source pixel aspect ratio rather than normalized coordinate angles", () => {
  const angle = 20 * Math.PI / 180;
  const scale = 1.2;
  const rotated = target();
  rotated.base = {
    x: rotated.tip.x - Math.sin(angle) * 50 * scale / size.sourceWidth,
    y: rotated.tip.y + Math.cos(angle) * 50 * scale / size.sourceHeight,
  };
  const matrix = getArSegMaskProjection(target(), rotated, size);
  assert.ok(matrix);
  almost(matrix.a, Math.cos(angle) * scale);
  almost(matrix.b, Math.sin(angle) * scale);
  const base = apply(matrix, 500, 250);
  almost(base.x, rotated.base.x * 1000);
  almost(base.y, rotated.base.y * 500);
});

test("portrait and landscape dimensions preserve physically identical pixel movements", () => {
  const portrait = { sourceWidth: 500, sourceHeight: 1000 };
  const original = { ...target(), tip: { x: 0.5, y: 0.4 }, base: { x: 0.5, y: 0.45 } };
  const moved = { ...original, tip: { x: 0.54, y: 0.4 }, base: { x: 0.54, y: 0.45 } };
  const matrix = getArSegMaskProjection(original, moved, portrait);
  assert.ok(matrix);
  almost(matrix.e, 20);
  almost(matrix.f, 0);
});

test("different hand bindings or finger identities reject projection", () => {
  assert.equal(getArSegMaskProjection(target(), { ...target(), bindingId: "binding-b" }, size), null);
  assert.equal(getArSegMaskProjection(target(), { ...target(), fingerId: 1 }, size), null);
});

test("abnormal scale, rotation and TIP jumps reject projection", () => {
  const huge = target();
  huge.base.y = 0.6;
  assert.equal(getArSegMaskProjection(target(), huge, size), null);
  const tiny = target();
  tiny.base.y = 0.45;
  assert.equal(getArSegMaskProjection(target(), tiny, size), null);
  const rotated = target();
  rotated.base = { x: 0.45, y: 0.4 };
  assert.equal(getArSegMaskProjection(target(), rotated, size), null);
  const jumped = target();
  jumped.tip.x += 0.04;
  jumped.base.x += 0.04;
  assert.equal(getArSegMaskProjection(target(), jumped, size), null);
});

test("finite, nondegenerate and valid configuration guards fail closed", () => {
  const degenerate = target();
  degenerate.base = { ...degenerate.tip };
  assert.equal(getArSegMaskProjection(target(), degenerate, size), null);
  assert.equal(getArSegMaskProjection({ ...target(), tip: { x: NaN, y: 0.4 } }, target(), size), null);
  for (const options of [
    { ...size, sourceWidth: 0 }, { ...size, sourceHeight: 1.5 },
    { ...size, minScale: 1.5, maxScale: 1 }, { ...size, maxRotationDegrees: Infinity },
    { ...size, maxTipDisplacementRatio: -1 },
  ]) assert.equal(getArSegMaskProjection(target(), target(), options), null);
});

test("mask paths contain only the real contiguous foreground runs", () => {
  assert.deepEqual(getArSegMaskRunRectangles(mask()), [
    { x: 100, y: 50, width: 4, height: 3 },
    { x: 106, y: 50, width: 2, height: 3 },
    { x: 102, y: 53, width: 4, height: 3 },
  ]);
});

test("letterbox edge runs clip to source bounds while retaining fractional source mapping", () => {
  const edge = { ...mask(), originX: -1, originY: -1.5 };
  const result = getArSegMaskRunRectangles(edge);
  assert.deepEqual(result[0], { x: 0, y: 0, width: 3, height: 1.5 });
  assert.deepEqual(result[1], { x: 5, y: 0, width: 2, height: 1.5 });
});

test("empty or invalid masks and excessive path complexity yield no clipping path", () => {
  assert.deepEqual(getArSegMaskRunRectangles(undefined), []);
  assert.deepEqual(getArSegMaskRunRectangles(mask(Array(8).fill(0))), []);
  assert.deepEqual(getArSegMaskRunRectangles({ ...mask(), data: new Uint8Array(2) }), []);
  assert.deepEqual(getArSegMaskRunRectangles(mask(), 2), []);
});

test("visible-mask cropping leaves complete-nail UV geometry and source evidence untouched", () => {
  const source = { ...target(), capturedAt: 1234, mediaTime: 2 };
  const moved = target();
  moved.tip.x += 0.01;
  moved.base.x += 0.01;
  const before = getArSegMaskProjection(source, moved, size);
  assert.ok(before);
  const fullUvCorners = [apply(before, 480, 180), apply(before, 520, 260)];
  const complete = getArSegMaskRunRectangles(mask(Array(8).fill(1)));
  const partiallyVisible = getArSegMaskRunRectangles(mask([0, 0, 0, 0, 0, 1, 1, 0]));
  assert.notDeepEqual(complete, partiallyVisible);
  const after = getArSegMaskProjection(source, moved, size);
  assert.deepEqual(after, before);
  assert.deepEqual([apply(after!, 480, 180), apply(after!, 520, 260)], fullUvCorners);
  assert.equal(source.capturedAt, 1234);
  assert.equal(source.mediaTime, 2);
});
