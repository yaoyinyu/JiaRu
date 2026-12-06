import assert from "node:assert/strict";
import test from "node:test";
import {
  assignSegSlots,
  instanceMatchesTip,
  shouldScheduleKeyframe,
  updateSegHits,
  assignArSegInstancesToFingers,
  buildArSegFingerTargets,
  type ArSegFingerTarget,
} from "../src/lib/ar-seg-keyframe.ts";
import type { ArSegMask } from "../src/lib/ar-seg-mask.ts";

const inst = (cx: number, cy: number, w = 0.05, h = 0.08, score = 0.8) => ({ cx, cy, w, h, angle: 0, score });

test("实例中心在指尖半径内命中", () => {
  assert.equal(instanceMatchesTip(inst(0.5, 0.5), { x: 0.52, y: 0.5 }, 0.06), true);
  assert.equal(instanceMatchesTip(inst(0.9, 0.9), { x: 0.5, y: 0.5 }, 0.06), false);
});

test("指尖落在实例外扩盒内命中（中心距超半径但盒覆盖）", () => {
  assert.equal(instanceMatchesTip(inst(0.5, 0.5, 0.2, 0.2), { x: 0.58, y: 0.5 }, 0.02), true);
});

test("关键帧调度：间隔不足或在途时不调度", () => {
  assert.equal(shouldScheduleKeyframe(1000, 0, 400, false), true);
  assert.equal(shouldScheduleKeyframe(300, 0, 400, false), false);
  assert.equal(shouldScheduleKeyframe(1000, 0, 400, true), false);
  assert.equal(shouldScheduleKeyframe(1001, 1000, 0, false), true);
  assert.equal(shouldScheduleKeyframe(1001, 1000, 0, true), false);
});

test("命中置 hit 并重置滞回；未命中递减保持后清除", () => {
  const tips = { 1: { x: 0.5, y: 0.5 } };
  let hits = updateSegHits({}, tips, [inst(0.5, 0.5)], 0.06, 3);
  assert.equal(hits[1].hit, true);
  assert.equal(hits[1].streak, 3);
  hits = updateSegHits(hits, tips, [], 0.06, 3);
  assert.equal(hits[1].hit, true);
  assert.equal(hits[1].streak, 2);
  hits = updateSegHits(hits, tips, [], 0.06, 3);
  hits = updateSegHits(hits, tips, [], 0.06, 3);
  assert.equal(hits[1].hit, false);
  assert.equal(hits[1].streak, 0);
});

test("兜底槽位按水平位置左→右分配并剔除低分", () => {
  const assigned = assignSegSlots([
    inst(0.7, 0.5, 0.05, 0.08, 0.8),
    inst(0.3, 0.5, 0.05, 0.08, 0.9),
    inst(0.5, 0.5, 0.05, 0.08, 0.1),
  ]);
  assert.deepEqual(assigned.map(a => a.slot), [0, 1]);
  assert.equal(assigned[0].instance.cx, 0.3);
  assert.equal(assigned[1].instance.cx, 0.7);
});

test("无关键点手指不产生条目", () => {
  const hits = updateSegHits({}, {}, [inst(0.5, 0.5)], 0.06, 3);
  assert.deepEqual(hits, {});
});

function pixelMask(cx: number, cy: number, width = 8, height = 8): ArSegMask {
  return {
    width, height, data: new Uint8Array(width * height).fill(1),
    originX: cx - width / 2, originY: cy - height / 2, scaleX: 1, scaleY: 1,
    sourceWidth: 1000, sourceHeight: 500,
  };
}

function target(bindingId = "hand-a", fingerId = 0, x = 0.5, y = 0.5): ArSegFingerTarget {
  return { bindingId, fingerId, tip: { x, y }, base: { x, y: y + 0.08 } };
}

const sourceOptions = { sourceWidth: 1000, sourceHeight: 500 };
const maskedInstance = (cx: number, cy: number) => ({ ...inst(cx, cy), mask: pixelMask(cx * 1000, cy * 500) });

test("新关联使用真正五枚TIP并按手绑定，包含拇指", () => {
  const landmarks = Array.from({ length: 21 }, (_, index) => ({ x: index / 100, y: index / 200 }));
  const targets = buildArSegFingerTargets([{ bindingId: "a", landmarks }, { bindingId: "b", landmarks }]);
  assert.equal(targets.length, 10);
  assert.deepEqual(targets.slice(0, 5).map(item => item.tip.x), [0.04, 0.08, 0.12, 0.16, 0.2]);
  assert.deepEqual(targets.slice(0, 5).map(item => item.base.x), [0.03, 0.07, 0.11, 0.15, 0.19]);
  assert.deepEqual(targets.map(item => item.bindingId), [...Array(5).fill("a"), ...Array(5).fill("b")]);
  landmarks[4].x = 0.9;
  assert.equal(targets[0].tip.x, 0.04);
});

test("重复手绑定和无效关键点不会建立分割指位", () => {
  const landmarks = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5 }));
  assert.deepEqual(buildArSegFingerTargets([{ bindingId: "a", landmarks }, { bindingId: "a", landmarks }]), []);
  assert.deepEqual(buildArSegFingerTargets([{ bindingId: "a", landmarks: [] }]), []);
  landmarks[20].x = NaN;
  assert.deepEqual(buildArSegFingerTargets([{ bindingId: "a", landmarks }]), []);
});

test("无实际mask及空mask都不给自动逐指正证据", () => {
  assert.deepEqual(assignArSegInstancesToFingers([target()], [inst(0.5, 0.5)], sourceOptions), []);
  const empty = maskedInstance(0.5, 0.5);
  empty.mask.data.fill(0);
  assert.deepEqual(assignArSegInstancesToFingers([target()], [empty], sourceOptions), []);
});

test("两手实例顺序交换仍按binding和真实指位关联", () => {
  const targets = [target("left", 4, 0.2), target("right", 0, 0.8)];
  const result = assignArSegInstancesToFingers(targets, [maskedInstance(0.8, 0.5), maskedInstance(0.2, 0.5)], sourceOptions);
  assert.deepEqual(result.map(item => [item.bindingId, item.fingerId, item.instanceIndex]), [["left", 4, 1], ["right", 0, 0]]);
});

test("一个实例只分配给最接近的一指", () => {
  const result = assignArSegInstancesToFingers(
    [target("a", 0, 0.5), target("a", 1, 0.53)], [maskedInstance(0.5, 0.5)], sourceOptions,
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].fingerId, 0);
});

test("两指等距争用或两枚重合mask的歧义保持拒贴", () => {
  assert.deepEqual(assignArSegInstancesToFingers(
    [target("a", 0), target("b", 0)], [maskedInstance(0.5, 0.5)], sourceOptions,
  ), []);
  assert.deepEqual(assignArSegInstancesToFingers(
    [target()], [maskedInstance(0.5, 0.5), maskedInstance(0.5, 0.5)], sourceOptions,
  ), []);
});

test("同一指有多个候选时只选择一个真实局部mask", () => {
  const result = assignArSegInstancesToFingers([target()], [maskedInstance(0.5, 0.5), maskedInstance(0.53, 0.5)], sourceOptions);
  assert.equal(result.length, 1);
  assert.equal(result[0].instanceIndex, 0);
});

test("矩形靠近指尖但真实前景远离时拒绝", () => {
  const misleading = { ...inst(0.5, 0.5, 0.3, 0.3), mask: pixelMask(800, 100) };
  assert.equal(instanceMatchesTip(misleading, target().tip, 0.06), true);
  assert.deepEqual(assignArSegInstancesToFingers([target()], [misleading], sourceOptions), []);
});

test("wide skin masks near the fingertip are rejected as nail evidence", () => {
  const wide = { ...inst(0.5, 0.5), mask: pixelMask(500, 250, 40, 8) };
  assert.deepEqual(assignArSegInstancesToFingers([target("hand-a", 2)], [wide], sourceOptions), []);
});

test("mask edges near the nail anchor cannot assign a mask centered beside the finger", () => {
  const offsetMask = { ...inst(0.532, 0.52), mask: pixelMask(532, 260, 16, 8) };
  assert.deepEqual(assignArSegInstancesToFingers([target()], [offsetMask], sourceOptions), []);
});

test("斜向弯曲的末节允许甲心偏离骨轴但仍处于甲宽范围", () => {
  const angled = target("hand-a", 2, 0.5, 0.5);
  angled.base = { x: 0.53, y: 0.58 };
  const visibleNail = { ...inst(0.514, 0.51), mask: pixelMask(514, 255, 12, 12) };
  assert.equal(assignArSegInstancesToFingers([angled], [visibleNail], sourceOptions).length, 1);

  // A tilted distal segment can place the nail center well off the bone axis.
  const angledEdge = { ...inst(0.526, 0.492), mask: pixelMask(526, 246, 4, 4) };
  assert.equal(assignArSegInstancesToFingers([angled], [angledEdge], sourceOptions).length, 1);
});

test("前景在长延长甲方向时仍可关联，甲面在末节后方时拒绝", () => {
  // A long nail includes its visible root near TIP as well as the extension.
  const long = { ...inst(0.5, 0.46, 0.008, 0.128), mask: pixelMask(500, 230, 8, 64) };
  assert.equal(assignArSegInstancesToFingers([target()], [long], sourceOptions).length, 1);
  assert.deepEqual(assignArSegInstancesToFingers([target()], [maskedInstance(0.5, 0.65)], sourceOptions), []);
});

test("重复指位、错源尺寸及退化末节不产生归属", () => {
  const instance = maskedInstance(0.5, 0.5);
  assert.deepEqual(assignArSegInstancesToFingers([target(), target()], [instance], sourceOptions), []);
  assert.deepEqual(assignArSegInstancesToFingers([target()], [instance], { ...sourceOptions, sourceWidth: 500 }), []);
  const degenerate = target();
  degenerate.base = { ...degenerate.tip };
  assert.deepEqual(assignArSegInstancesToFingers([degenerate], [instance], sourceOptions), []);
});

test("自动分割关联是确定且一对一的", () => {
  const targets = [target("a", 0, 0.2), target("a", 1, 0.4), target("b", 4, 0.8)];
  const instances = [maskedInstance(0.8, 0.5), maskedInstance(0.2, 0.5), maskedInstance(0.4, 0.5)];
  const first = assignArSegInstancesToFingers(targets, instances, sourceOptions);
  assert.deepEqual(assignArSegInstancesToFingers(targets, instances, sourceOptions), first);
  assert.equal(first.length, 3);
  assert.equal(new Set(first.map(item => item.instanceIndex)).size, 3);
  assert.equal(new Set(first.map(item => `${item.bindingId}:${item.fingerId}`)).size, 3);
});

test("两手十指容量各自归属，检测水平顺序不决定手指", () => {
  const targets = Array.from({ length: 10 }, (_, index) => target(
    index < 5 ? "a" : "b", index % 5, 0.1 + index % 5 * 0.18, index < 5 ? 0.25 : 0.75,
  ));
  const instances = targets.map(item => maskedInstance(item.tip.x, item.tip.y)).reverse();
  const result = assignArSegInstancesToFingers(targets, instances, sourceOptions);
  assert.equal(result.length, 10);
  assert.deepEqual(result.map(item => item.instanceIndex), [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
});

test("不同指位的mask共享源像素时同时暂停，无关甲面继续", () => {
  const targets = [target("a", 0, 0.5), target("b", 0, 0.52), target("a", 4, 0.8)];
  const left = { ...inst(0.5, 0.5), mask: pixelMask(500, 250, 8, 10) };
  const right = { ...inst(0.52, 0.5), mask: pixelMask(520, 250, 8, 10) };
  // Each centroid still has an unambiguous nearest finger, yet one model cell
  // also belongs to the neighboring instance. Identity matching alone misses it.
  left.mask = { ...pixelMask(510, 250, 28, 10), data: new Uint8Array(280) };
  for (let row = 0; row < 10; row++) {
    for (let x = 0; x < 8; x++) left.mask.data[row * 28 + x] = 1;
  }
  left.mask.data[5 * 28 + 20] = 1;
  const other = maskedInstance(0.8, 0.5);
  assert.equal(assignArSegInstancesToFingers([targets[0]], [left], sourceOptions).length, 1);
  assert.equal(assignArSegInstancesToFingers([targets[1]], [right], sourceOptions).length, 1);
  for (const instances of [[left, right, other], [other, right, left]]) {
    const result = assignArSegInstancesToFingers(targets, instances, sourceOptions);
    assert.deepEqual(result.map(item => [item.bindingId, item.fingerId]), [["a", 4]]);
  }
});

test("相邻mask仅接触边缘时仍允许两指各自关联", () => {
  const targets = [target("a", 0, 0.5), target("a", 1, 0.54)];
  const instances = [
    { ...inst(0.5, 0.5), mask: pixelMask(510, 250, 20, 8) },
    { ...inst(0.54, 0.5), mask: pixelMask(530, 250, 20, 8) },
  ];
  assert.equal(assignArSegInstancesToFingers(targets, instances, sourceOptions).length, 2);
});

test("冲突链上的三指都暂停，不按检测顺序保留一端", () => {
  const targets = [target("a", 0, 0.3), target("a", 1, 0.32), target("a", 2, 0.34)];
  const instances = targets.map(item => ({ ...inst(item.tip.x, 0.5), mask: pixelMask(item.tip.x * 1000, 250, 8, 8) }));
  // Sparse bridges keep each component centered on its own finger.
  for (let i = 0; i < 2; i++) {
    const data = new Uint8Array(28 * 8);
    for (let row = 0; row < 8; row++) for (let x = 0; x < 8; x++) data[row * 28 + x] = 1;
    data[4 * 28 + 20] = 1;
    instances[i].mask = { ...pixelMask(targets[i].tip.x * 1000 + 10, 250, 28, 8), data };
  }
  instances.forEach((instance, index) => assert.equal(
    assignArSegInstancesToFingers([targets[index]], [instance], sourceOptions).length, 1,
  ));
  assert.deepEqual(assignArSegInstancesToFingers(targets, instances, sourceOptions), []);
});
