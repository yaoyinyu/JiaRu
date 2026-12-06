import assert from "node:assert/strict";
import test from "node:test";
import { fitArNailSurface } from "../src/lib/ar-nail-surface.ts";
import { computeTextureRenderPlan } from "../src/lib/ar-nail-shape.ts";
import { textureDrawRect } from "../src/lib/ar-texture-fit.ts";
import { adjustNailGeometry, type NailGeometry } from "../src/lib/nail-geometry.ts";

const geometry: NailGeometry = { cx: 100, cy: 100, width: 20, length: 40, angle: 0 };
const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const full = { runs: [{ x: 80, y: 70, width: 40, height: 40 }], transform: identity, sequence: 1 };

test("observed nail extent repairs a narrow skeletal estimate without inventing a visible region", () => {
  const fit = fitArNailSurface(geometry, undefined, full);
  assert.equal(fit.updated, true);
  assert.deepEqual(fit.geometry, { ...geometry, cx: 100, cy: 95, width: 40, length: 50 });
  const { observationKey, observedArea, ...extent } = fit.surface!;
  assert.equal(typeof observationKey, "string");
  assert.equal(observedArea, 1600);
  assert.deepEqual(extent, { minX: -1, maxX: 1, minY: -0.75, maxY: 0.5, sequence: 1 });
  assert.deepEqual(full.runs, [{ x: 80, y: 70, width: 40, height: 40 }]);
});

test("an oversized coarse mask cannot stretch the full texture surface", () => {
  const broad = { ...full, runs: [{ x: 76, y: 70, width: 48, height: 40 }] };
  const fit = fitArNailSurface(geometry, undefined, broad);
  assert.equal(fit.updated, false);
  assert.equal(fit.surface, undefined);
  assert.deepEqual(fit.geometry, geometry);
});

test("partial occlusion preserves the complete texture mapping, including its root and pattern coordinates", () => {
  const first = fitArNailSurface(geometry, undefined, full);
  const covered = fitArNailSurface(geometry, first.surface, {
    ...full, sequence: 2, runs: [{ x: 83, y: 71, width: 12, height: 10 }],
  });
  assert.deepEqual(covered.geometry, first.geometry);
  const frame = { left: 10, top: 6, width: 40, height: 50, rootX: 30, bodyWidth: 40, shaped: true };
  const mapping = (g: NailGeometry) => {
    const plan = computeTextureRenderPlan(g, frame.height / frame.bodyWidth);
    return { ...plan, rect: textureDrawRect(frame, 80, 80, g.width, plan.length) };
  };
  assert.deepEqual(mapping(covered.geometry), mapping(first.geometry));
  assert.equal(mapping(covered.geometry).cy + mapping(covered.geometry).length / 2, 120);
});

test("same or older source mask cannot accumulate geometry drift or overwrite a newer full surface", () => {
  const first = fitArNailSurface(geometry, undefined, full);
  for (const sequence of [0, 1]) {
    const repeated = fitArNailSurface({ ...geometry, cx: 105 }, first.surface, { ...full, sequence });
    assert.equal(repeated.updated, false);
    assert.equal(repeated.surface, first.surface);
    assert.deepEqual(repeated.geometry, { ...first.geometry, cx: 105 });
  }
});

test("identical visible source pixels in newer exposures cannot accumulate landmark jitter into UVs", () => {
  const first = fitArNailSurface(geometry, undefined, full);
  let surface = first.surface;
  for (let sequence = 2; sequence <= 200; sequence++) {
    const noisy = { ...geometry, cx: 100 + 4 * Math.sin(sequence), width: 20 + Math.cos(sequence) };
    const result = fitArNailSurface(noisy, surface, { ...full, sequence,
      runs: sequence % 2 ? full.runs : [{ x: 82, y: 72, width: 15, height: 21 }] });
    assert.equal(result.updated, false);
    assert.equal(result.surface?.minX, first.surface?.minX);
    assert.equal(result.surface?.maxX, first.surface?.maxX);
    assert.equal(result.surface?.minY, first.surface?.minY);
    assert.equal(result.surface?.maxY, first.surface?.maxY);
    assert.equal(result.surface?.sequence, sequence);
    surface = result.surface;
  }
});

test("user calibration remains relative to the observed full nail and anchors length at its root", () => {
  const fullNail = fitArNailSurface(geometry, undefined, full).geometry;
  const adjusted = adjustNailGeometry(fullNail, 1.2, 0.1, 0.8);
  assert.equal(adjusted.width, 32);
  assert.equal(adjusted.length, 60);
  assert.equal(adjusted.cy + adjusted.length / 2, 125);
  assert.equal(adjusted.cx, 100);
});

test("surface follows finger scale and rotation instead of retaining screen coordinates", () => {
  const first = fitArNailSurface(geometry, undefined, full);
  const moved = fitArNailSurface({ cx: 200, cy: 300, width: 40, length: 80, angle: Math.PI / 2 }, first.surface);
  assert.equal(moved.geometry.width, 80);
  assert.equal(moved.geometry.length, 100);
  assert.equal(moved.geometry.cx, 210);
  assert.equal(moved.geometry.cy, 300);
});

test("source-to-display crop, anisotropic scale and mirroring produce the same local extent", () => {
  const reference = fitArNailSurface(geometry, undefined, full);
  const transformed = fitArNailSurface(geometry, undefined, {
    sequence: 1, runs: [{ x: 20, y: 30, width: 20, height: 80 }],
    transform: { a: -2, b: 0, c: 0, d: 0.5, e: 160, f: 55 },
  });
  assert.deepEqual(transformed.geometry, reference.geometry);
});

test("sheared nail axes invert independently and retain their orientation", () => {
  const sheared = { ...geometry, transverseAngle: Math.PI / 6 };
  const fit = fitArNailSurface(sheared, undefined, {
    sequence: 1, runs: [{ x: -20, y: -30, width: 40, height: 40 }],
    transform: { a: Math.cos(Math.PI / 6), b: 0.5, c: 0, d: 1, e: 100, f: 100 },
  });
  assert.ok(fit.surface);
  assert.ok(Math.abs(fit.geometry.width - 40) < 1e-10);
  assert.ok(Math.abs(fit.geometry.length - 50) < 1e-10);
  assert.equal(fit.geometry.transverseAngle, Math.PI / 6);
});

test("empty, nonfinite or implausibly distant observations retain the last full mapping", () => {
  const first = fitArNailSurface(geometry, undefined, full);
  const bad = [
    { ...full, sequence: 2, runs: [] },
    { ...full, sequence: 2, runs: [{ x: 0, y: 0, width: -1, height: 3 }] },
    { ...full, sequence: 2, transform: { ...identity, e: NaN } },
    { ...full, sequence: 2, transform: { ...identity, a: 0 } },
    { ...full, sequence: 2, runs: [{ x: 1000, y: 1000, width: 100, height: 100 }] },
    { ...full, sequence: NaN },
  ];
  for (const observation of bad) {
    const result = fitArNailSurface(geometry, first.surface, observation);
    assert.equal(result.updated, false);
    assert.equal(result.surface, first.surface);
    assert.deepEqual(result.geometry, first.geometry);
  }
  assert.deepEqual(fitArNailSurface(geometry, undefined), { geometry, updated: false });
});

test("nonfinite or collapsed geometry cannot inherit a corrected surface", () => {
  const first = fitArNailSurface(geometry, undefined, full);
  for (const invalid of [{ ...geometry, width: 0 }, { ...geometry, angle: NaN },
    { ...geometry, transverseAngle: Math.PI / 2 }]) {
    assert.equal(fitArNailSurface(invalid, first.surface, full).surface, undefined);
  }
});
