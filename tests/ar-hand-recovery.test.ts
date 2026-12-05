import assert from "node:assert/strict";
import test from "node:test";
import {
  createArHandRecoverySelector,
  mergeArHandRecovery,
  type ArHandRecoveryInput,
} from "../src/lib/ar-hand-recovery.ts";
import type { ArHandIdentityDetection } from "../src/lib/ar-hand-identity.ts";

function hand(x = 0.5, y = 0.5, handedness: string | null = "Right", scale = 1): ArHandIdentityDetection {
  const anchors: Record<number, [number, number]> = {
    0: [0, 0.08], 5: [-0.04, 0], 9: [-0.015, -0.01], 13: [0.015, -0.005], 17: [0.04, 0.01],
  };
  return {
    handedness,
    landmarks: Array.from({ length: 21 }, (_, index) => {
      const [dx, dy] = anchors[index] ?? [(index % 4) * 0.012, -0.04];
      return { x: x + dx * scale, y: y + dy * scale, z: -index * 0.001 };
    }),
  };
}

function frame(mediaTime: number, hands: readonly ArHandIdentityDetection[], layoutVersion?: string | number): ArHandRecoveryInput {
  return { mediaTime, hands, layoutVersion };
}

test("按稳定 handId 跟踪两手，检测顺序和左右标签变化不改变框归属", () => {
  const selector = createArHandRecoverySelector();
  const first = selector.update(frame(0, [hand(0.25, 0.5, "Right"), hand(0.75, 0.5, "Left")]));
  const left = first.detected.find(item => item.box.x < 0.5);
  const right = first.detected.find(item => item.box.x > 0.5);
  assert.ok(left && right);

  const next = selector.update(frame(0.033, [hand(0.75, 0.5, "Right"), hand(0.25, 0.5, "Left")]));
  assert.equal(next.detected[0].handId, right.handId);
  assert.equal(next.detected[1].handId, left.handId);
  assert.equal(next.target, null);
});

test("一只手连续缺失三帧时选它恢复，另一只仍保持为当前主检测", () => {
  const selector = createArHandRecoverySelector();
  const initial = selector.update(frame(0, [hand(0.25), hand(0.75, 0.5, "Left")]));
  const missing = initial.detected.find(item => item.box.x > 0.5);
  const visible = initial.detected.find(item => item.box.x < 0.5);
  assert.ok(missing && visible);

  for (const mediaTime of [0.033, 0.066]) {
    const update = selector.update(frame(mediaTime, [hand(0.25)]));
    assert.equal(update.detected[0].handId, visible.handId);
    assert.equal(update.target, null);
  }
  const update = selector.update(frame(0.099, [hand(0.25)]));
  assert.equal(update.detected[0].handId, visible.handId);
  assert.deepEqual(update.target, missing);
});

test("两只手同时丢失时轮流安排恢复，并限制每只手的重复扫描频率", () => {
  const selector = createArHandRecoverySelector();
  const initial = selector.update(frame(0, [hand(0.25), hand(0.75, 0.5, "Left")]));
  const ids = initial.detected.map(item => item.handId);
  selector.update(frame(0.033, []));
  selector.update(frame(0.066, []));

  const first = selector.update(frame(0.099, []));
  const second = selector.update(frame(0.132, []));
  const third = selector.update(frame(0.165, []));
  const fourth = selector.update(frame(0.22, []));
  const fifth = selector.update(frame(0.263, []));
  assert.equal(first.detected.length, 0);
  assert.equal(first.target?.handId, ids[0]);
  assert.equal(second.target?.handId, ids[1]);
  assert.equal(third.target, null);
  assert.equal(fourth.target?.handId, ids[0]);
  assert.equal(fifth.target?.handId, ids[1]);
});

test("单手局部重找在120ms冷却内不重复运行", () => {
  const selector = createArHandRecoverySelector();
  const handId = selector.update(frame(0, [hand()])).detected[0].handId;
  selector.update(frame(0.033, []));
  selector.update(frame(0.066, []));
  assert.equal(selector.update(frame(0.099, [])).target?.handId, handId);
  assert.equal(selector.update(frame(0.15, [])).target, null);
  assert.equal(selector.update(frame(0.218, [])).target, null);
  assert.equal(selector.update(frame(0.22, [])).target?.handId, handId);
});

test("已恢复的手清零缺失计数并从候选中移除", () => {
  const selector = createArHandRecoverySelector();
  const first = selector.update(frame(0, [hand()]));
  const handId = first.detected[0].handId;
  selector.update(frame(0.033, []));
  selector.update(frame(0.066, []));
  assert.equal(selector.update(frame(0.099, [])).target?.handId, handId);

  const recovered = selector.update(frame(0.132, [hand()]));
  assert.equal(recovered.detected[0].handId, handId);
  assert.equal(recovered.target, null);
  assert.equal(selector.update(frame(0.165, [])).target, null);
  assert.equal(selector.update(frame(0.198, [])).target, null);
});

test("超过0.75秒的更新空窗清除旧轨迹", () => {
  const selector = createArHandRecoverySelector();
  const first = selector.update(frame(0, [hand()]));
  selector.update(frame(0.8, []));
  assert.equal(selector.update(frame(0.833, [])).target, null);
  const next = selector.update(frame(0.866, [hand()]));
  assert.notEqual(next.detected[0].handId, first.detected[0].handId);
});

test("保留时效在0.75秒边界有效，越界后清除", () => {
  const selector = createArHandRecoverySelector();
  const first = selector.update(frame(0, [hand()])).detected[0];
  selector.update(frame(0.25, []));
  selector.update(frame(0.5, []));
  assert.equal(selector.update(frame(0.75, [])).target?.handId, first.handId);
  assert.equal(selector.update(frame(0.751, [])).target, null);
});

test("布局变化或显式reset会清除旧恢复目标并建立新身份", () => {
  const selector = createArHandRecoverySelector();
  const first = selector.update(frame(1, [hand()], "layout-a")).detected[0];
  selector.update(frame(1.033, [] , "layout-a"));
  selector.update(frame(1.066, [] , "layout-a"));

  const afterLayout = selector.update(frame(0.5, [hand()], "layout-b"));
  assert.notEqual(afterLayout.detected[0].handId, first.handId);
  assert.equal(afterLayout.target, null);

  selector.update(frame(0.533, [] , "layout-b"));
  selector.update(frame(0.566, [] , "layout-b"));
  selector.reset();
  assert.equal(selector.update(frame(0, [])).target, null);
  assert.notEqual(selector.update(frame(0.033, [hand()])).detected[0].handId, afterLayout.detected[0].handId);
});

test("无效输入不会推进缺失计数、清空框或污染后续身份", () => {
  const selector = createArHandRecoverySelector();
  const initial = selector.update(frame(1, [hand()]));
  const handId = initial.detected[0].handId;
  selector.update(frame(1.033, []));

  const invalid = hand();
  invalid.landmarks[20].x = NaN;
  assert.throws(() => selector.update(frame(1.066, [invalid])), TypeError);
  assert.throws(() => selector.update(frame(1.066, [], Number.NaN)), TypeError);

  assert.equal(selector.update(frame(1.066, [])).target, null);
  assert.equal(selector.update(frame(1.099, [])).target?.handId, handId);
});

test("输出框为副本，调用方改写不会污染内部恢复轨迹", () => {
  const selector = createArHandRecoverySelector();
  const first = selector.update(frame(0, [hand()]));
  const expectedX = first.detected[0].box.x;
  first.detected[0].box.x = 0.9;
  selector.update(frame(0.033, []));
  selector.update(frame(0.066, []));
  const recovery = selector.update(frame(0.099, []));
  assert.equal(recovery.target?.box.x, expectedX);
});

test("恢复结果与可见主手高度重叠时拒绝，避免重复实例", () => {
  const visible = hand(0.3, 0.5);
  const duplicate = hand(0.302, 0.5, "Left");
  assert.equal(mergeArHandRecovery([visible], duplicate, { x: 0.2, y: 0.3, w: 0.3, h: 0.4 }), null);
});

test("恢复结果中心偏出目标框外扩区域时拒绝", () => {
  assert.equal(mergeArHandRecovery([], hand(0.05, 0.5), { x: 0.65, y: 0.3, w: 0.2, h: 0.4 }), null);
});

test("目标框内且与主检测独立的有效恢复手可接纳", () => {
  const recovered = hand(0.75, 0.5, "Left");
  assert.equal(
    mergeArHandRecovery([hand(0.25)], recovered, { x: 0.65, y: 0.3, w: 0.2, h: 0.4 }),
    recovered,
  );
});

test("ROI合并拒绝无效关键点、退化框和非法目标窗口", () => {
  const invalid = { ...hand(), landmarks: hand().landmarks.slice(0, 20) };
  assert.equal(mergeArHandRecovery([], invalid, { x: 0.2, y: 0.2, w: 0.3, h: 0.3 }), null);
  assert.equal(mergeArHandRecovery([], hand(), { x: 0.9, y: 0.2, w: 0.3, h: 0.3 }), null);
  assert.equal(mergeArHandRecovery([hand(0.25), invalid], hand(0.75), { x: 0.6, y: 0.2, w: 0.3, h: 0.3 }), null);
  assert.equal(mergeArHandRecovery([], hand(), { x: NaN, y: 0.2, w: 0.3, h: 0.3 }), null);
});
