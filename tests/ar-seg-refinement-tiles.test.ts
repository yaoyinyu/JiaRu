import assert from "node:assert/strict";
import { test } from "node:test";
import { assembleArRefinementMask, packArRefinementTile, planArRefinementTiles,
  getArRefinementTileInputSize, planArRefinementFrame, planArRefinementRoi } from "../src/lib/ar-seg-refinement-tiles.ts";

function emptyOutput(tile: Parameters<typeof getArRefinementTileInputSize>[0], value: number) {
  const size = getArRefinementTileInputSize(tile);
  return new Float32Array(size.width * size.height).fill(value);
}

function fixture(width = 133, height = 91) {
  const data = new Uint8Array(width * height);
  const rgba = new Uint8ClampedArray(data.length * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      data[y * width + x] = x >= 11 && x < width - 10 && y >= 9 && y < height - 8 ? 1 : 0;
      rgba[(y * width + x) * 4] = (x * 13 + y * 7) % 256;
      rgba[(y * width + x) * 4 + 1] = x % 256;
      rgba[(y * width + x) * 4 + 2] = y % 256;
      rgba[(y * width + x) * 4 + 3] = 255;
    }
  }
  return { seed: { candidateId: "frame-7/nail-3", width, height, data }, rgba };
}

test("tile halos and partial cores preserve a nonzero spatial operator across every seam", () => {
  const { seed, rgba } = fixture();
  const plan = planArRefinementTiles(seed)!;
  assert.ok(plan.tiles.length > 1);

  // An independent spatial control uses pixels three places to either side of each output.
  const outputs = plan.tiles.map((tile, i) => {
    const { width: side, height } = getArRefinementTileInputSize(tile);
    const plane = side * height;
    const input = packArRefinementTile(rgba, plan, i)!;
    const output = new Float32Array(plane).fill(-1);
    for (let y = 3; y < height - 3; y += 1) {
      for (let x = 3; x < side - 3; x += 1) {
        const at = y * side + x;
        output[at] = input[at - 3] + input[at + 3] + input[3 * plane + at] - 1;
      }
    }
    return output;
  });
  const result = assembleArRefinementMask(plan, outputs)!;
  for (let y = 0; y < seed.height; y += 1) {
    for (let x = 0; x < seed.width; x += 1) {
      const value = (sx: number) => sx < 0 || sx >= seed.width ? 0 :
        Math.fround(rgba[(y * seed.width + sx) * 4] / 255);
      const expected = value(x - 3) + value(x + 3) + seed.data[y * seed.width + x] - 1 >= 0 ? 1 : 0;
      assert.equal(result.data[y * seed.width + x], expected, `${x},${y}`);
    }
  }
});

test("RGB channels, zero padding and seed snapshot retain exact pixel locations", () => {
  const { seed, rgba } = fixture(17, 21);
  seed.data[0] = 1;
  const plan = planArRefinementTiles(seed)!;
  seed.data.fill(0);
  const input = packArRefinementTile(rgba, plan, 0)!;
  const size = getArRefinementTileInputSize(plan.tiles[0]);
  const plane = size.width * size.height, at = 3 * size.width + 3;
  assert.equal(input[3 * plane + at], 1);
  assert.equal(input[3 * plane], 0);
  assert.equal(input[plane + at + 1], Math.fround(1 / 255));
  assert.equal(input[2 * plane + at + size.width], Math.fround(1 / 255));
  assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.tiles) && Object.isFrozen(plan.tiles[0]));
});

test("empty learned output rejects the candidate and never restores its coarse seed", () => {
  const { seed } = fixture();
  const plan = planArRefinementTiles(seed)!;
  const output = plan.tiles.map(tile => emptyOutput(tile, -2));
  const result = assembleArRefinementMask(plan, output)!;
  assert.equal(result.rejected, true);
  assert.equal(result.data.some(Boolean), false);
  assert.ok(seed.data.some(Boolean));
});

test("missing, malformed and nonfinite outputs fail independently of valid empty output", () => {
  const plan = planArRefinementTiles(fixture().seed)!;
  const outputs = plan.tiles.map(tile => emptyOutput(tile, -1));
  assert.equal(assembleArRefinementMask(plan, outputs.slice(1)), null);
  const bad = outputs.map(x => x.slice());
  bad[0][0] = NaN;
  assert.equal(assembleArRefinementMask(plan, bad), null);
  bad[0][0] = Infinity;
  assert.equal(assembleArRefinementMask(plan, bad), null);
  assert.equal(assembleArRefinementMask(plan, [new Float32Array(3)]), null);
});

test("forged plans and out-of-range input requests are rejected", () => {
  const { seed, rgba } = fixture();
  const plan = planArRefinementTiles(seed)!;
  const other = { ...plan, candidateId: "other" };
  assert.equal(packArRefinementTile(rgba, other, 0), null);
  assert.equal(assembleArRefinementMask(other, []), null);
  assert.equal(packArRefinementTile(rgba, plan, -1), null);
  assert.equal(packArRefinementTile(rgba, plan, plan.tiles.length), null);
  assert.equal(packArRefinementTile(new Uint8ClampedArray(1), plan, 0), null);
});

test("empty, corrupt, oversized and excessive-tile seeds have no partial plan", () => {
  const { seed } = fixture();
  assert.equal(planArRefinementTiles({ ...seed, data: new Uint8Array(seed.data.length) }), null);
  assert.equal(planArRefinementTiles({ ...seed, data: new Uint8Array(seed.data.length).fill(2) }), null);
  assert.equal(planArRefinementTiles({ ...seed, width: 721 }), null);
  assert.equal(planArRefinementTiles({ ...seed, candidateId: "" }), null);
  assert.equal(planArRefinementTiles({ candidateId: "huge", width: 720, height: 720,
    data: new Uint8Array(720 ** 2).fill(1) }), null);
});

test("two nearby candidates preserve separate prompts and separate rejection", () => {
  const { seed, rgba } = fixture();
  const other = { ...seed, candidateId: "frame-7/nail-4", data: seed.data.slice() };
  other.data.fill(0); other.data[55 * seed.width + 65] = 1;
  const a = planArRefinementTiles(seed)!, b = planArRefinementTiles(other)!;
  const pa = packArRefinementTile(rgba, a, 0)!, pb = packArRefinementTile(rgba, b, 0)!;
  assert.notDeepEqual(pa, pb);
  const empty = b.tiles.map(tile => emptyOutput(tile, -1));
  assert.equal(assembleArRefinementMask(b, empty)!.rejected, true);
  assert.equal(a.candidateId, seed.candidateId);
});

test("whole-frame admission checks candidate identity, common source size and actual pixel work", () => {
  const small = fixture(40, 40).seed;
  const seeds = Array.from({ length: 10 }, (_, i) => ({ ...small, candidateId: String(i) }));
  assert.equal(planArRefinementFrame(seeds)!.length, 10);
  assert.equal(planArRefinementFrame([...seeds, { ...small, candidateId: "eleven" }]), null);
  assert.equal(planArRefinementFrame([small, small]), null);
  assert.equal(planArRefinementFrame([small, fixture(41, 40).seed]), null);
  const big = { candidateId: "0", width: 400, height: 400, data: new Uint8Array(400 ** 2).fill(1) };
  assert.ok(planArRefinementFrame([big]));
  assert.equal(planArRefinementFrame([big, { ...big, candidateId: "1" }]), null);
});

test("whole ROI uses the same source range and seed without imposing a 64-pixel output limit", () => {
  const { seed, rgba } = fixture();
  const tiled = planArRefinementTiles(seed)!, whole = planArRefinementRoi(seed)!;
  assert.deepEqual(whole.roi, tiled.roi);
  assert.equal(whole.tiles.length, 1);
  assert.ok(whole.tiles[0].width > 64);
  const tile = whole.tiles[0], size = getArRefinementTileInputSize(tile);
  const input = packArRefinementTile(rgba, whole, 0)!;
  const plane = size.width * size.height;
  const logits = Float32Array.from(input.subarray(3 * plane), value => value * 2 - 1);
  assert.deepEqual(assembleArRefinementMask(whole, [logits])!.data, seed.data);
  assert.ok(planArRefinementFrame([seed], "roi"));
  assert.equal(planArRefinementFrame([seed], "unknown" as "roi"), null);
});

test("valid-convolution cores map exactly across tiled seams and full ROIs without halo padding", () => {
  const { seed } = fixture();
  for (const plan of [planArRefinementTiles(seed)!, planArRefinementRoi(seed)!]) {
    const cores = plan.tiles.map(tile => {
      const a = new Float32Array(tile.width * tile.height);
      for (let y = 0; y < tile.height; y++) for (let x = 0; x < tile.width; x++) {
        // Include a hole, detached regions and exact-zero decisions at seam edges.
        a[y * tile.width + x] = ((tile.x + x) % 17 === 0 || (tile.y + y) % 13 === 0) ? 0 : -2;
      }
      return a;
    });
    const actual = assembleArRefinementMask(plan, cores, "core")!;
    assert.ok(actual && !actual.rejected);
    for (let y = 0; y < seed.height; y++) for (let x = 0; x < seed.width; x++) {
      const inside = x >= plan.roi.x && y >= plan.roi.y &&
        x < plan.roi.x + plan.roi.width && y < plan.roi.y + plan.roi.height;
      assert.equal(actual.data[y * seed.width + x], Number(inside && (x % 17 === 0 || y % 13 === 0)));
    }
    assert.equal(assembleArRefinementMask(plan, cores), null);
    assert.equal(assembleArRefinementMask(plan, plan.tiles.map(t => emptyOutput(t, -1)), "core"), null);
    assert.equal(assembleArRefinementMask(plan, cores, "unknown" as "core"), null);
    const empty = cores.map(a => new Float32Array(a.length).fill(-1));
    assert.equal(assembleArRefinementMask(plan, empty, "core")!.rejected, true);
    for (const value of [NaN, Infinity, -Infinity]) {
      const bad = cores.map(a => a.slice()); bad[0][0] = value;
      assert.equal(assembleArRefinementMask(plan, bad, "core"), null);
    }
  }
});

test("relative coordinates share the full-seed center and frozen scale across every tile and halo", () => {
  const { seed, rgba } = fixture(171, 139);
  seed.data.fill(0);
  const points = [[1, 0], [2, 1], [67, 56], [130, 90], [169, 137]];
  for (const [x, y] of points) seed.data[y * seed.width + x] = 1;
  const cx = (369 + 2.5) / 5, cy = (284 + 2.5) / 5;
  const side = 171;
  for (const plan of [planArRefinementTiles(seed)!, planArRefinementRoi(seed)!]) {
    assert.ok(plan.tiles.length === 1 || plan.tiles.length > 4);
    for (let i = 0; i < plan.tiles.length; i++) {
      const tile = plan.tiles[i], size = getArRefinementTileInputSize(tile);
      const plane = size.width * size.height;
      const old = packArRefinementTile(rgba, plan, i)!;
      const actual = packArRefinementTile(rgba, plan, i, { mode: "relative", normalizationSide: side })!;
      assert.equal(actual.length, 6 * plane);
      assert.deepEqual(actual.subarray(0, 4 * plane), old);
      for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) {
        const at = y * size.width + x, sx = tile.x + x - 3, sy = tile.y + y - 3;
        assert.equal(actual[4 * plane + at], Math.fround((sx + 0.5 - cx) / side));
        assert.equal(actual[5 * plane + at], Math.fround((sy + 0.5 - cy) / side));
        if (sx < 0 || sy < 0 || sx >= seed.width || sy >= seed.height) {
          assert.equal(actual[3 * plane + at], 0);
          assert.notEqual(actual[4 * plane + at], 0);
          assert.notEqual(actual[5 * plane + at], 0);
        }
      }
      // A coordinate-dependent spatial operation must also remain unchanged at tile seams.
      const whole = planArRefinementRoi(seed)!;
      const all = packArRefinementTile(rgba, whole, 0, { mode: "relative", normalizationSide: side })!;
      const fullSize = getArRefinementTileInputSize(whole.tiles[0]), fullPlane = fullSize.width * fullSize.height;
      for (let y = 3; y < size.height - 3; y++) for (let x = 3; x < size.width - 3; x++) {
        const at = y * size.width + x;
        const fullAt = (tile.y + y - whole.roi.y) * fullSize.width + tile.x + x - whole.roi.x;
        const spatial = actual[4 * plane + at - 3] + 2 * actual[5 * plane + at + 3 * size.width];
        assert.equal(spatial, all[4 * fullPlane + fullAt - 3] + 2 * all[5 * fullPlane + fullAt + 3 * fullSize.width]);
      }
    }
  }
});

test("coordinate prompts retain candidate identity and frozen seed bytes after caller mutation", () => {
  const { seed, rgba } = fixture(50, 41);
  seed.data.fill(0); seed.data[10 * seed.width + 15] = 1;
  const a = planArRefinementRoi(seed)!;
  seed.data.fill(0); seed.data[12 * seed.width + 19] = 1;
  const b = planArRefinementRoi({ ...seed, candidateId: "neighbor" })!;
  seed.data.fill(0);
  const options = { mode: "relative" as const, normalizationSide: 50 };
  const pa = packArRefinementTile(rgba, a, 0, options)!;
  const pb = packArRefinementTile(rgba, b, 0, options)!;
  // Same source pixel, distinct candidate centers; neighborhood prompts stay distinguishable.
  const pixel = (p: typeof a, channel: number) => {
    const size = getArRefinementTileInputSize(p.tiles[0]);
    return channel * size.width * size.height + (12 - p.roi.y + 3) * size.width + 19 - p.roi.x + 3;
  };
  assert.equal(pa[pixel(a, 4)], Math.fround(4 / 50));
  assert.equal(pa[pixel(a, 5)], Math.fround(2 / 50));
  assert.equal(pb[pixel(b, 4)], 0);
  assert.equal(pb[pixel(b, 5)], 0);
  pa.fill(123);
  assert.equal(packArRefinementTile(rgba, a, 0, options)![pixel(a, 4)], Math.fround(4 / 50));
});

test("zero-coordinate control retains RGB/seed exactly and validates explicit coordinate contracts", () => {
  const { seed, rgba } = fixture();
  const plan = planArRefinementRoi(seed)!;
  const base = packArRefinementTile(rgba, plan, 0)!;
  const zero = packArRefinementTile(rgba, plan, 0, { mode: "zero", normalizationSide: 133 })!;
  assert.deepEqual(zero.subarray(0, base.length), base);
  assert.ok(zero.subarray(base.length).every(v => v === 0));
  for (const side of [0, -1, 1.5, NaN, Infinity, 721]) {
    assert.equal(packArRefinementTile(rgba, plan, 0, { mode: "relative", normalizationSide: side }), null);
    assert.equal(packArRefinementTile(rgba, plan, 0, { mode: "zero", normalizationSide: side }), null);
  }
  assert.equal(packArRefinementTile(rgba, plan, 0, { mode: "other" as "relative", normalizationSide: 133 }), null);
  assert.equal(packArRefinementTile(rgba, plan, 0, null as unknown as undefined), null);
  assert.equal(packArRefinementTile(rgba, { ...plan }, 0, { mode: "relative", normalizationSide: 133 }), null);
});
