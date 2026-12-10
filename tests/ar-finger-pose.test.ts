import assert from "node:assert/strict";
import test from "node:test";
import { createArHandRenderState, resetArHandRenderGeometry, retireArHandRenderState } from "../src/lib/ar-hand-render-state.ts";
import { prepareArFingerPoseFrame, isArFingerPoseBackFacing, isArFingerPoseFrameCurrent } from "../src/lib/ar-finger-pose.ts";

const identity = { sessionEpoch: 1, sequence: 1, mediaTime: 1, capturedAt: 1000,
  sourceWidth: 1000, sourceHeight: 500, layoutKey: "1000:500" };
const landmarks = () => Array.from({ length: 21 }, (_, index) => ({ x: .5, y: .8 - index * .02, z: 0 }));

test("同源姿态冻结四关节且重复准备不再次推进平滑", () => {
  const state = createArHandRenderState("a");
  const points = landmarks();
  const first = prepareArFingerPoseFrame(state, points, identity, 1000, 500, 1000, { x: 0, y: 0, z: 1 });
  assert.equal(isArFingerPoseBackFacing(first.fingers[1]), true);
  const previous = structuredClone(first);
  points.forEach(point => point.x += .1);
  const second = prepareArFingerPoseFrame(state, points, { ...identity, sequence: 2 }, 1000, 500, 1000, { x: 0, y: 0, z: 1 });
  assert.equal(second.fingers[1]!.joints.mcp.x, .566);
  assert.deepEqual(first, previous);
  const before = structuredClone(state.smooth);
  prepareArFingerPoseFrame(state, points, { ...identity, sequence: 2 }, 1000, 500, 1000, { x: 0, y: 0, z: 1 });
  assert.deepEqual(state.smooth, before);
  assert.equal(first.identity.capturedAt, 1000);
});

test("姿态绑定全部源帧身份，重置与结束会话释放旧时序", () => {
  const state = createArHandRenderState("a");
  const pose = prepareArFingerPoseFrame(state, landmarks(), identity, 1000, 500, 1000, null);
  assert.equal(isArFingerPoseFrameCurrent(pose, "a", identity), true);
  assert.equal(isArFingerPoseFrameCurrent(pose, "b", identity), false);
  for (const key of Object.keys(identity) as (keyof typeof identity)[]) {
    const value = identity[key];
    assert.equal(isArFingerPoseFrameCurrent(pose, "a", { ...identity, [key]: typeof value === "number" ? value + 1 : `${value}-changed` }), false);
  }
  assert.equal(isArFingerPoseBackFacing(pose.fingers[0]), false);
  resetArHandRenderGeometry(state);
  assert.ok(state.smoothingSequence.every(value => value === undefined));
  retireArHandRenderState(state, () => {});
  assert.ok(prepareArFingerPoseFrame(state, landmarks(), identity, 1000, 500, 1000, null).fingers.every(value => value === null));
});

test("侧缘、未知与正向姿态均保留遮罩竞争资格", () => {
  for (const normal of [null, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }]) {
    const state = createArHandRenderState("a");
    const pose = prepareArFingerPoseFrame(state, landmarks(), identity, 1000, 500, 1000, normal);
    assert.equal(isArFingerPoseBackFacing(pose.fingers[1]), false);
  }
});
