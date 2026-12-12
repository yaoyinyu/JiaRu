import assert from "node:assert/strict";
import test from "node:test";
import { selectImageMotion } from "../src/lib/ar-image-motion-fit.ts";

const bounds = { x: 100, y: 200, width: 100, height: 80 };
const points = Array.from({ length: 12 }, (_, i) => ({ x: 110 + (i % 4) * 26, y: 208 + Math.floor(i / 4) * 30 }));

test("精确平移保持常量表示，空间变化选仿射且四角重建一致", () => {
  const translation = selectImageMotion(12, points.map(p => ({ ...p, dx: .5, dy: -1.25 })), bounds);
  assert.ok(translation.accepted);
  assert.deepEqual([translation.a, translation.b, translation.c, translation.d, translation.e, translation.f], [1, 0, 0, 1, .5, -1.25]);
  const result = selectImageMotion(12, points.map(p => ({ ...p, dx: .02 * (p.x - 150) + .03 * (p.y - 240), dy: -.03 * (p.x - 150) })), bounds);
  assert.ok(result.accepted);assert.ok(result.maximumLeaveOneOutCornerChangePx! < 1e-10);
  for (const x of [100, 200]) for (const y of [200, 280]) {
    assert.ok(Math.abs((result.a - 1) * x + result.c * y + result.e - (.02 * (x - 150) + .03 * (y - 240))) < 1e-10);
    assert.ok(Math.abs(result.b * x + (result.d - 1) * y + result.f + .03 * (x - 150)) < 1e-10);
  }
});

test("源匹配不足或双轴支持不足不能通过，支持的反射不能回退平移", () => {
  assert.deepEqual(selectImageMotion(20, points.slice(0, 6).map(p => ({ ...p, dx: 1, dy: 2 })), bounds),
    { accepted: false, reason: "insufficient_unique_consistent_patches", features: 20, matches: 6 });
  const narrow = selectImageMotion(12, points.map(p => ({ ...p, x: 150, dx: 1, dy: 2 })), bounds);
  assert.equal(narrow.accepted, false);
  if (!narrow.accepted) assert.equal(narrow.reason, "insufficient_spatial_support");
  const reflected = selectImageMotion(12, points.map(p => ({ ...p, dx: -2 * (p.x - 150), dy: 0 })), bounds);
  assert.equal(reflected.accepted, false);
  if (!reflected.accepted) assert.equal(reflected.reason, "unsupported_affine_scale");
});
