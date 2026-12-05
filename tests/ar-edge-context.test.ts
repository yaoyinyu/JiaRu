import assert from "node:assert/strict";
import { test } from "node:test";
import { buildArEdgeContext, decodeArEdgeContext } from "../src/lib/ar-edge-context.ts";
import { planArRefinementRoi, getArRefinementTileInputSize } from "../src/lib/ar-seg-refinement-tiles.ts";

function input(width: number, height: number, foreground: (x: number, y: number) => boolean) {
  const p = width * height, packed = new Float32Array(p * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const i = y * width + x;
    packed[i] = x / width; packed[p + i] = y / height; packed[2 * p + i] = 0.5;
    packed[3 * p + i] = foreground(x, y) ? 1 : 0;
  }
  return packed;
}

test("capped Manhattan distance matches an independent exhaustive nearest-opposite-pixel reference", () => {
  for (const [width, height] of [[17, 23], [31, 19]]) {
    const packed = input(width, height, (x, y) => (x * 17 + y * 7) % 19 < 8);
    const features = buildArEdgeContext(packed, width, height)!;
    const plane = width * height;
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
      const at = y * width + x, value = packed[3 * plane + at];
      let distance = 8;
      for (let sy = 0; sy < height; sy += 1) for (let sx = 0; sx < width; sx += 1) {
        if (packed[3 * plane + sy * width + sx] !== value) distance = Math.min(distance, Math.abs(x - sx) + Math.abs(y - sy));
      }
      assert.equal(features[7 * plane + at], (value ? distance : -distance) / 8);
    }
  }
});

test("candidate colour reference preserves RGB and distinguishes equal pixels by the prompt", () => {
  const a = input(5, 5, x => x === 1), b = input(5, 5, x => x === 3);
  const fa = buildArEdgeContext(a, 5, 5)!, fb = buildArEdgeContext(b, 5, 5)!;
  assert.deepEqual(fa.subarray(0, 75), a.subarray(0, 75));
  assert.deepEqual(fb.subarray(0, 75), a.subarray(0, 75));
  assert.notEqual(fa[3 * 25 + 12], fb[3 * 25 + 12]);
  assert.deepEqual(fa.subarray(6 * 25, 7 * 25), a.subarray(3 * 25));
  assert.equal(fa[5 * 25 + 12], 0);
});

test("uniform foreground has a finite clipped distance and zero contrast for constant colour", () => {
  const p = new Float32Array(4 * 9).fill(1), f = buildArEdgeContext(p, 3, 3)!;
  assert.ok(f.every(Number.isFinite));
  assert.ok(f.subarray(27, 54).every(x => x === 0));
  assert.ok(f.subarray(63).every(x => x === 1));
});

test("empty, corrupt, nonfinite or unbounded inputs reject feature construction", () => {
  const a = input(5, 5, x => x === 2);
  for (const [index, value] of [[0, NaN], [25, Infinity], [50, -0.1], [76, 0.5]]) {
    const b = a.slice(); b[index] = value;
    assert.equal(buildArEdgeContext(b, 5, 5), null);
  }
  assert.equal(buildArEdgeContext(new Float32Array(4 * 25), 5, 5), null);
  assert.equal(buildArEdgeContext(a, 727, 5), null);
  assert.equal(buildArEdgeContext(a, 5.5, 5), null);
});

test("negative presence explicitly clears a valid mask and keeps malformed outputs on the error path", () => {
  const seed = { candidateId: "frame-12/candidate-1", width: 13, height: 13, data: new Uint8Array(169) };
  seed.data[84] = 1;
  const plan = planArRefinementRoi(seed)!, size = getArRefinementTileInputSize(plan.tiles[0]);
  const logits = new Float32Array(size.width * size.height).fill(1);
  assert.equal(decodeArEdgeContext(plan, logits, new Float32Array([-1]))!.rejected, true);
  assert.equal(decodeArEdgeContext(plan, logits, new Float32Array([-1]))!.data.some(Boolean), false);
  assert.equal(decodeArEdgeContext(plan, logits, new Float32Array([0]))!.rejected, false);
  assert.equal(decodeArEdgeContext(plan, logits, new Float32Array([NaN])), null);
  assert.equal(decodeArEdgeContext(plan, logits, new Float32Array([1, 2])), null);
  const bad = logits.slice(); bad[0] = NaN;
  assert.equal(decodeArEdgeContext(plan, bad, new Float32Array([-1])), null);
  assert.equal(decodeArEdgeContext(plan, new Float32Array(1), new Float32Array([-1])), null);
});
