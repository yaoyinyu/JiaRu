import assert from "node:assert/strict";
import test from "node:test";
import { scoreArVisibleMask } from "../scripts/lib/ar-visible-mask-quality.ts";

function mask(width: number, height: number, x: number, y: number, w: number, h: number) {
  const result = new Uint8Array(width * height);
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) result[yy * width + xx] = 1;
  return result;
}

test("exact native mask has perfect overlap, boundary and weighted coverage", () => {
  const reference = mask(20, 18, 4, 3, 8, 10);
  const result = scoreArVisibleMask({ width: 20, height: 18, reference, alpha: reference.map(v => v * 255) });
  assert.equal(result.referencePixels, 80);
  assert.equal(result.iou, 1);
  assert.equal(result.boundaryIou2px, 1);
  assert.equal(result.boundaryF1_2px, 1);
  assert.equal(result.visibleCoverage, 1);
  assert.equal(result.outsideAlphaFraction, 0);
  assert.equal(result.referenceContourPixels, 32);
});

test("missing positive output scores zero and preserves its full reference denominator", () => {
  const result = scoreArVisibleMask({ width: 3, height: 3, reference: new Uint8Array(9).fill(1), alpha: new Uint8Array(9) });
  assert.equal(result.falseNegativePixels, 9);
  assert.equal(result.iou, 0);
  assert.equal(result.visibleCoverage, 0);
  assert.equal(result.boundaryIou2px, 0);
  assert.equal(result.boundaryF1_2px, 0);
});

test("transparent fringe contributes alpha leakage even below the binary prediction threshold", () => {
  const result = scoreArVisibleMask({ width: 3, height: 1,
    reference: Uint8Array.of(0, 1, 0), alpha: Uint8Array.of(127, 128, 0) });
  assert.equal(result.predictedPixels, 1);
  assert.equal(result.iou, 1);
  assert.equal(result.visibleCoverage, 128 / 255);
  assert.equal(result.outsideAlphaFraction, 127 / 255);
});

test("F1 matches four-neighbor contour points, rather than two-pixel inner bands", () => {
  const reference = mask(15, 15, 3, 3, 9, 9);
  const prediction = mask(15, 15, 5, 5, 5, 5);
  const result = scoreArVisibleMask({ width: 15, height: 15, reference, alpha: prediction.map(v => v * 255) });
  assert.equal(result.predictionContourPixels, 16);
  assert.equal(result.referenceContourPixels, 32);
  assert.equal(result.predictionContourHits2px, 16);
  assert.equal(result.referenceContourHits2px, 20);
  assert.equal(result.boundaryPrecision2px, 1);
  assert.equal(result.boundaryRecall2px, 20 / 32);
  assert.equal(result.boundaryF1_2px, 10 / 13);
  assert.equal(result.boundaryIou2px, 0);
});

test("boundary tolerance is a Euclidean disk of radius two source pixels", () => {
  const reference = mask(9, 9, 2, 2, 1, 1);
  for (const [dx, dy, expected] of [[2, 0, 1], [1, 1, 1], [2, 1, 0], [2, 2, 0]] as const) {
    const prediction = mask(9, 9, 2 + dx, 2 + dy, 1, 1);
    const result = scoreArVisibleMask({ width: 9, height: 9, reference, alpha: prediction.map(v => v * 255) });
    assert.equal(result.boundaryF1_2px, expected);
  }
});

test("image edges remain background and disconnected predictions count as leakage", () => {
  const reference = mask(12, 12, 0, 0, 4, 4);
  const alpha = reference.map(v => v * 255);
  alpha[11 * 12 + 11] = 255;
  const result = scoreArVisibleMask({ width: 12, height: 12, reference, alpha });
  assert.equal(result.referenceContourPixels, 12);
  assert.equal(result.falsePositivePixels, 1);
  assert.equal(result.outsideAlphaFraction, 1 / 17);
  assert.equal(result.boundaryPrecision2px, 12 / 13);
});

test("negative references keep false positives visible and empty masks avoid NaN", () => {
  const reference = new Uint8Array(4);
  const empty = scoreArVisibleMask({ width: 2, height: 2, reference, alpha: new Uint8Array(4) });
  assert.ok(Object.values(empty).every(Number.isFinite));
  assert.equal(empty.iou, 0);
  const falsePositive = scoreArVisibleMask({ width: 2, height: 2, reference, alpha: Uint8Array.of(255, 0, 0, 0) });
  assert.equal(falsePositive.falsePositivePixels, 1);
  assert.equal(falsePositive.outsideAlphaFraction, 1);
});

test("mismatched dimensions and ambiguous reference encoding are rejected without mutating inputs", () => {
  const input = { width: 2, height: 2, reference: Uint8Array.of(0, 1, 1, 0), alpha: Uint8Array.of(0, 255, 255, 0) };
  const before = structuredClone(input);
  scoreArVisibleMask(input);
  assert.deepEqual(input, before);
  assert.throws(() => scoreArVisibleMask({ ...input, width: 1.5 }), RangeError);
  assert.throws(() => scoreArVisibleMask({ ...input, alpha: new Uint8Array(3) }), RangeError);
  assert.throws(() => scoreArVisibleMask({ ...input, reference: Uint8Array.of(0, 255, 0, 0) }), RangeError);
  assert.throws(() => scoreArVisibleMask({ ...input, width: 16_384, height: 16_384 }), RangeError);
});
