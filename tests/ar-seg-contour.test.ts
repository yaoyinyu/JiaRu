import assert from "node:assert/strict";
import { test } from "node:test";
import { getArSegMaskContourPolygons, traceArSegContour } from "../src/lib/ar-seg-contour.ts";
import type { ArSegMask } from "../src/lib/ar-seg-mask.ts";

function fixture(values: number[], width: number, extra: Partial<ArSegMask> = {}) {
  const probabilities = Float32Array.from(values);
  const mask: ArSegMask = { width, height: values.length / width,
    data: Uint8Array.from(probabilities, p => p >= 0.5 ? 1 : 0), originX: 0, originY: 0,
    scaleX: 1, scaleY: 1, sourceWidth: width, sourceHeight: values.length / width, ...extra };
  return { mask, probabilities };
}
function area(polygons: ReturnType<typeof getArSegMaskContourPolygons>) {
  return polygons.reduce((total, p) => total + p.reduce((sum, a, i) => {
    const b = p[(i + 1) % p.length];
    return sum + a.x * b.y - b.x * a.y;
  }, 0) / 2, 0);
}
function contains(polygons: ReturnType<typeof getArSegMaskContourPolygons>, x: number, y: number) {
  return polygons.some(p => {
    let inside = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      if ((p[i].y > y) !== (p[j].y > y) &&
          x < (p[j].x - p[i].x) * (y - p[i].y) / (p[j].y - p[i].y) + p[i].x) inside = !inside;
    }
    return inside;
  });
}

test("linear probability ramp locates a fractional edge at pixel-center coordinates", () => {
  const { mask, probabilities } = fixture([0.875, 0.375, 0.875, 0.375], 2);
  const polygons = getArSegMaskContourPolygons(mask, probabilities);
  assert.ok(polygons.length);
  assert.ok(Math.abs(area(polygons) - 2.5) < 1e-10);
  assert.equal(Math.max(...polygons.flat().map(p => p.x)), 1.25);
  assert.equal(contains(polygons, 1.2, 0.7), true);
  assert.equal(contains(polygons, 1.3, 0.7), false);
  assert.deepEqual(Array.from(mask.data), [1, 0, 1, 0]);
});

test("mask decision threshold controls contour validation and interpolation", () => {
  const probabilities = Float32Array.from([0.4, 0.6]);
  const areas = new Map<number, number>();
  for (const threshold of [0.3, 0.5, 0.7]) {
    const mask: ArSegMask = {
      width: 2, height: 1,
      data: Uint8Array.from(probabilities, value => value >= threshold ? 1 : 0),
      probabilityThreshold: threshold,
      originX: 0, originY: 0, scaleX: 1, scaleY: 1, sourceWidth: 2, sourceHeight: 1,
    };
    const polygons = getArSegMaskContourPolygons(mask, probabilities);
    areas.set(threshold, area(polygons));
    assert.equal(polygons.length > 0, mask.data.some(value => value > 0));
  }
  assert.ok(Math.abs(areas.get(0.3)! - 2) < 1e-5);
  assert.ok(Math.abs(areas.get(0.5)! - 1) < 1e-5);
  assert.equal(areas.get(0.7), 0);

  const legacyMask: ArSegMask = {
    width: 2, height: 1, data: Uint8Array.from(probabilities, value => value >= 0.3 ? 1 : 0),
    originX: 0, originY: 0, scaleX: 1, scaleY: 1, sourceWidth: 2, sourceHeight: 1,
  };
  assert.deepEqual(getArSegMaskContourPolygons(legacyMask, probabilities), []);
});

test("independent XY letterbox mapping clips all pieces at source boundaries", () => {
  const { mask, probabilities } = fixture([1, 1, 1, 1], 2,
    { originX: -0.5, originY: -1, scaleX: 2, scaleY: 3, sourceWidth: 3, sourceHeight: 4 });
  const polygons = getArSegMaskContourPolygons(mask, probabilities);
  assert.ok(Math.abs(area(polygons) - 12) < 1e-10);
  assert.ok(polygons.flat().every(p => p.x >= 0 && p.x <= 3 && p.y >= 0 && p.y <= 4));
});

test("holes and disconnected components retain empty interiors", () => {
  const { mask, probabilities } = fixture([
    1, 1, 1, 0, 1,
    1, 0, 1, 0, 1,
    1, 1, 1, 0, 1,
  ], 5);
  const polygons = getArSegMaskContourPolygons(mask, probabilities);
  assert.equal(contains(polygons, 1.51, 1.51), false);
  assert.equal(contains(polygons, 3.51, 1.51), false);
  assert.equal(contains(polygons, 4.51, 1.51), true);
  assert.ok(area(polygons) > 0);
});

test("ambiguous saddle uses the sampled center and keeps negative corners empty", () => {
  const { mask, probabilities } = fixture([0.9, 0.05, 0.05, 0.9], 2);
  const polygons = getArSegMaskContourPolygons(mask, probabilities);
  assert.equal(contains(polygons, 0.51, 0.51), true);
  assert.equal(contains(polygons, 1.49, 0.51), false);
  assert.equal(contains(polygons, 1.01, 0.99), false);
  assert.equal(contains(polygons, 1.49, 1.49), true);
});

test("invalid probabilities, mismatched binary samples and complexity reject the whole contour", () => {
  const { mask, probabilities } = fixture([1, 0, 0, 1], 2);
  for (const values of [undefined, new Float32Array(1), Float32Array.from([1, NaN, 0, 1]),
    Float32Array.from([1, -0.1, 0, 1]), Float32Array.from([1, 0.9, 0, 1])]) {
    assert.deepEqual(getArSegMaskContourPolygons(mask, values), []);
  }
  assert.deepEqual(getArSegMaskContourPolygons(mask, probabilities, 1), []);
  assert.deepEqual(getArSegMaskContourPolygons(mask, probabilities, Infinity), []);
});

test("merged positive row runs still consume the original per-cell complexity budget", () => {
  const { mask, probabilities } = fixture([1, 1, 1, 1], 2);
  assert.deepEqual(getArSegMaskContourPolygons(mask, probabilities, 8), []);
  assert.ok(getArSegMaskContourPolygons(mask, probabilities, 9).length > 0);
});

test("one same-winding path carries all pieces for a single union fill", () => {
  const { mask, probabilities } = fixture([1, 1], 2);
  const polygons = getArSegMaskContourPolygons(mask, probabilities);
  let moves = 0, closes = 0, lines = 0;
  traceArSegContour({ moveTo() { moves++; }, lineTo() { lines++; }, closePath() { closes++; } }, polygons);
  assert.equal(moves, polygons.length);
  assert.equal(closes, moves);
  assert.equal(lines, polygons.reduce((sum, p) => sum + p.length - 1, 0));
});
