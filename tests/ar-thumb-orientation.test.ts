import assert from "node:assert/strict";
import test from "node:test";
import { computeFingerNailOrientation, computeThumbNailOrientation, type FingerJointPoints, type Vec3 } from "../src/lib/ar-nail-orientation.ts";
import { prepareArFingerPoseFrame, isArFingerPoseBackFacing } from "../src/lib/ar-finger-pose.ts";
import { createArHandRenderState } from "../src/lib/ar-hand-render-state.ts";

const palm = { x: 0, y: 0, z: 1 };
const direction = (angle: number) => ({ x: 0, y: -Math.cos(angle), z: -Math.sin(angle) });
function points(angles: number[]): FingerJointPoints {
  const p = [{ x: 0, y: 0, z: 0 }];
  for (const angle of angles) {
    const v = direction(angle), previous = p.at(-1)!;
    p.push({ x: previous.x + v.x, y: previous.y + v.y, z: previous.z + v.z });
  }
  return { mcp: p[0], pip: p[1], dip: p[2], tip: p[3] };
}
function mapPoints(input: FingerJointPoints, transform: (p: Vec3) => Vec3): FingerJointPoints {
  return Object.fromEntries(Object.entries(input).map(([key, p]) => [key, transform({ ...p, z: p.z ?? 0 })])) as unknown as FingerJointPoints;
}
function nearVector(actual: Vec3, expected: Vec3) {
  for (const key of ["x", "y", "z"] as const) assert.ok(Math.abs(actual[key] - expected[key]) < 1e-12);
}

test("同向屈曲的拇指法向垂直末段，正向与背向仍分别判断", () => {
  for (const sign of [-1, 1]) {
    const result = computeThumbNailOrientation(points([0, sign * .4, sign * .8]), palm, 100);
    assert.ok(result);
    nearVector(result.nailNormal, { x: 0, y: -Math.sin(.8), z: sign * Math.cos(.8) });
    assert.equal(result.facingCamera, sign < 0);
    assert.equal(result.edgeOn, false);
    assert.ok(Math.abs(result.nailNormal.y * -Math.cos(.8) + result.nailNormal.z * -sign * Math.sin(.8)) < 1e-12);
    assert.equal(result.curl, computeFingerNailOrientation(points([0, sign * .4, sign * .8]), palm, 100)!.curl);
  }
});

test("直指、小角度、单关节和反向弯曲精确沿用既有法向", () => {
  for (const angles of [[0, 0, 0], [0, -.1, -.2], [0, 0, -.8], [0, -.8, -.4]]) {
    const input = points(angles);
    assert.deepEqual(computeThumbNailOrientation(input, palm, 100), computeFingerNailOrientation(input, palm, 100));
  }
});

test("缺少近段关节或非有限/退化输入保持原拒绝结果", () => {
  const good = points([0, -.4, -.8]);
  const missing = { ...good, mcp: undefined };
  assert.deepEqual(computeThumbNailOrientation(missing, palm, 100), computeFingerNailOrientation(missing, palm, 100));
  for (const bad of [{ ...good, tip: { x: NaN, y: 0, z: 0 } }, { ...good, dip: good.tip }]) {
    assert.equal(computeThumbNailOrientation(bad, palm, 100), null);
  }
  for (const scale of [0, -1, NaN, { x: 100, y: 0, z: 100 }]) {
    assert.equal(computeThumbNailOrientation(good, palm, scale), null);
  }
});

test("平移、左右镜像与非正方画布的三轴单位保持一致", () => {
  const input = points([0, -.4, -.8]);
  const baseline = computeThumbNailOrientation(input, palm, 1)!;
  const mapped = mapPoints(input, p => ({ x: p.x / 812 + .2, y: p.y / 992 + .4, z: p.z / 1414 - .1 }));
  const result = computeThumbNailOrientation(mapped, palm, { x: 812, y: 992, z: 1414 })!;
  nearVector(result.nailNormal, baseline.nailNormal);
  const rotated = mapPoints(input, p => ({ x: -p.y, y: p.x, z: p.z }));
  const mirrored = mapPoints(rotated, p => ({ x: -p.x, y: p.y, z: p.z }));
  const a = computeThumbNailOrientation(rotated, palm, 1)!, b = computeThumbNailOrientation(mirrored, palm, 1)!;
  nearVector(b.nailNormal, { x: -a.nailNormal.x, y: a.nailNormal.y, z: a.nailNormal.z });
  assert.equal(a.facingCamera, b.facingCamera);
  assert.equal(a.edgeOn, b.edgeOn);
});

test("实际屈指关节方向保持有限值，局部候选不再直接判拇指背向", () => {
  const p = { x: -.08050329406499626, y: -.9795937453373103, z: -.18416110811109368 };
  const m = { x: -.6242599849898833, y: -.7749949340376105, z: -.09839879753569195 };
  const d = { x: -.8029058986948259, y: -.596051771405469, z: -.008025188188206717 };
  const input = { mcp: { x: 0, y: 0, z: 0 }, pip: p,
    dip: { x: p.x + m.x, y: p.y + m.y, z: p.z + m.z },
    tip: { x: p.x + m.x + d.x, y: p.y + m.y + d.y, z: p.z + m.z + d.z } };
  const original = computeFingerNailOrientation(input, palm, 1)!, candidate = computeThumbNailOrientation(input, palm, 1)!;
  assert.equal(original.facingCamera || original.edgeOn, false);
  assert.equal(candidate.facingCamera || candidate.edgeOn, true);
  assert.ok(Object.values(candidate.nailNormal).every(Number.isFinite));
});

test("姿态候选显式开启且只改拇指，重复源帧不重复推进平滑", () => {
  const input = points([0, -.4, -.8]);
  const landmarks = Array.from({ length: 21 }, (_, i) => ({ x: .5, y: .8 - i * .02, z: 0 }));
  for (const [i, point] of [input.mcp!, input.pip, input.dip, input.tip].entries()) landmarks[i + 1] = { x: point.x, y: point.y, z: point.z ?? 0 };
  const state = createArHandRenderState("thumb");
  const identity = { sessionEpoch: 1, sequence: 1, mediaTime: 1, capturedAt: 1000, sourceWidth: 100, sourceHeight: 100, layoutKey: "100:100:100:100" };
  const baseline = prepareArFingerPoseFrame(state, landmarks, identity, 100, 100, 100, palm);
  const joints = structuredClone(state.smooth);
  const explicitOff = prepareArFingerPoseFrame(state, landmarks, identity, 100, 100, 100, palm, undefined, { thumbFlexion: false });
  assert.deepEqual(baseline, explicitOff);
  const candidate = prepareArFingerPoseFrame(state, landmarks, identity, 100, 100, 100, palm, undefined, { thumbFlexion: true });
  assert.equal(isArFingerPoseBackFacing(baseline.fingers[0]), true);
  assert.equal(isArFingerPoseBackFacing(candidate.fingers[0]), false);
  assert.deepEqual(candidate.fingers.slice(1), baseline.fingers.slice(1));
  assert.deepEqual(candidate.identity, baseline.identity);
  assert.deepEqual(state.smooth, joints);
  assert.deepEqual(candidate.fingers[0]!.joints, baseline.fingers[0]!.joints);
});
