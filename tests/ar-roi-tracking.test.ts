import assert from "node:assert/strict";
import test from "node:test";
import {
  bboxFromLandmarks,
  createRoiRequestSnapshot,
  expandRoi,
  isRoiRequestCurrent,
  remapLandmarks,
  roiSanity,
  segBootstrapBox,
  type RoiRequestSnapshot,
} from "../src/lib/ar-roi-tracking.ts";

test("包围盒外扩并夹取到 [0,1]", () => {
  const lm = [
    { x: 0.02, y: 0.1, z: 0 },
    { x: 0.5, y: 0.4, z: 0 },
    { x: 0.98, y: 0.9, z: 0 },
  ];
  const box = bboxFromLandmarks(lm, 0.08);
  assert.ok(box);
  assert.equal(box.x, 0);
  assert.ok(box.y >= 0 && box.y <= 0.0200001);
  assert.ok(box.x + box.w <= 1);
  assert.ok(box.y + box.h <= 1);
});

test("空关键点返回 null", () => {
  assert.equal(bboxFromLandmarks([]), null);
});

test("裁剪窗夹取到源尺寸且不小于 8px", () => {
  const box = { x: 0.4, y: 0.4, w: 0.2, h: 0.2 };
  const crop = expandRoi(box, 640, 480, 1.35);
  assert.ok(crop);
  assert.ok(crop.sx >= 0 && crop.sy >= 0);
  assert.ok(crop.sx + crop.sw <= 640);
  assert.ok(crop.sy + crop.sh <= 480);
  assert.ok(crop.sw >= 8 && crop.sh >= 8);
});

test("裁剪窗内关键点映射回全帧归一化", () => {
  const crop = { sx: 100, sy: 50, sw: 200, sh: 200 };
  const remapped = remapLandmarks([{ x: 0.5, y: 0.5, z: 0.1 }], crop, 640, 480);
  assert.ok(Math.abs(remapped[0].x - 200 / 640) < 1e-9);
  assert.ok(Math.abs(remapped[0].y - 150 / 480) < 1e-9);
  assert.equal(remapped[0].z, 0.1 * 200 / 640);
});

test("宽高不等的裁窗按各自轴回映，z始终使用宽度比例", () => {
  const remapped = remapLandmarks([
    { x: 0, y: 0, z: -0.2 },
    { x: 0.5, y: 0.25, z: 0.1 },
    { x: 1, y: 1 },
  ], { sx: 120, sy: 80, sw: 480, sh: 240 }, 1920, 1080);
  assert.deepEqual(remapped, [
    { x: 120 / 1920, y: 80 / 1080, z: -0.05 },
    { x: 360 / 1920, y: 140 / 1080, z: 0.025 },
    { x: 600 / 1920, y: 320 / 1080, z: 0 },
  ]);
});

test("同一物理深度经过不同裁窗宽和横竖源尺寸后保持源宽单位", () => {
  for (const [vw, vh] of [[1920, 1080], [1080, 1920]]) {
    for (const sw of [120, 360, 720]) {
      const physicalDepth = -24;
      const [mapped] = remapLandmarks([{ x: 0.5, y: 0.5, z: physicalDepth / sw }],
        { sx: 60, sy: 80, sw, sh: 240 }, vw, vh);
      assert.ok(mapped);
      assert.ok(Math.abs(mapped.z - physicalDepth / vw) < 1e-12);
      assert.equal(mapped.x, (60 + sw / 2) / vw);
      assert.equal(mapped.y, 200 / vh);
    }
  }
});

test("全帧裁窗z不变，有限的画外关键点保持原xy外推规则", () => {
  const [mapped] = remapLandmarks([{ x: -0.1, y: 1.1, z: 0.2 }],
    { sx: 0, sy: 0, sw: 640, sh: 480 }, 640, 480);
  assert.ok(mapped);
  assert.equal(mapped.x, -0.1);
  assert.equal(mapped.y, 1.1);
  assert.equal(mapped.z, 0.2);
});

test("无效源尺寸、退化或越界裁窗拒绝整批回映", () => {
  const point = [{ x: 0.5, y: 0.5, z: 0.1 }];
  const crop = { sx: 100, sy: 50, sw: 200, sh: 100 };
  for (const bad of [0, -1, NaN, Infinity, -Infinity]) {
    assert.deepEqual(remapLandmarks(point, crop, bad, 480), []);
    assert.deepEqual(remapLandmarks(point, crop, 640, bad), []);
  }
  for (const invalid of [
    { ...crop, sx: -1 }, { ...crop, sy: -1 }, { ...crop, sw: 0 }, { ...crop, sh: -1 },
    { ...crop, sx: 500 }, { ...crop, sy: 450 },
    { ...crop, sw: 641 }, { ...crop, sh: 481 },
  ]) assert.deepEqual(remapLandmarks(point, invalid, 640, 480), []);
  for (const key of ["sx", "sy", "sw", "sh"] as const) {
    for (const bad of [NaN, Infinity, -Infinity]) {
      assert.deepEqual(remapLandmarks(point, { ...crop, [key]: bad }, 640, 480), []);
    }
  }
});

test("任一关键点非有限或映射溢出时拒绝整批，缺省z补0", () => {
  const crop = { sx: 100, sy: 50, sw: 200, sh: 100 };
  const good = { x: 0.5, y: 0.5, z: 0.1 };
  for (const key of ["x", "y", "z"] as const) {
    for (const bad of [NaN, Infinity, -Infinity]) {
      assert.deepEqual(remapLandmarks([good, { ...good, [key]: bad }], crop, 640, 480), []);
    }
  }
  assert.deepEqual(remapLandmarks([{ x: Number.MAX_VALUE, y: 0.5, z: 0 }], crop, 640, 480), []);
  assert.equal(remapLandmarks([{ x: 0.5, y: 0.5 }], crop, 640, 480)[0].z, 0);
  assert.deepEqual(remapLandmarks([], crop, 640, 480), []);
});

function requestInput(): RoiRequestSnapshot {
  return {
    box: { x: 0.2, y: 0.2, w: 0.3, h: 0.4 },
    crop: { sx: 100, sy: 50, sw: 300, sh: 300 },
    sourceWidth: 640,
    sourceHeight: 480,
    mediaTime: 2,
    capturedAt: 1000,
    epoch: 4,
  };
}

test("请求快照复制并冻结box与crop，后续窗口改写不影响原回包上下文", () => {
  const input = requestInput();
  const snapshot = createRoiRequestSnapshot(input);
  assert.ok(snapshot);
  assert.notEqual(snapshot, input);
  assert.notEqual(snapshot.box, input.box);
  assert.notEqual(snapshot.crop, input.crop);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.box), true);
  assert.equal(Object.isFrozen(snapshot.crop), true);
  const mutableBox = input.box as { x: number };
  const mutableCrop = input.crop as { sx: number };
  mutableBox.x = 0.4;
  mutableCrop.sx = 200;
  assert.equal(snapshot.box.x, 0.2);
  assert.equal(snapshot.crop.sx, 100);
  assert.equal(isRoiRequestCurrent(snapshot, input, 1100), false);
});

test("窗口、源帧、尺寸或epoch任一变化都拒绝旧请求，清空活动请求立即失效", () => {
  const snapshot = createRoiRequestSnapshot(requestInput());
  assert.ok(snapshot);
  assert.equal(isRoiRequestCurrent(snapshot, { ...snapshot }, 1100), true);
  for (const key of ["sourceWidth", "sourceHeight", "mediaTime", "capturedAt", "epoch"] as const) {
    const changed: RoiRequestSnapshot = { ...requestInput(), [key]: snapshot[key] + 1 };
    assert.equal(isRoiRequestCurrent(snapshot, changed, 1100), false, key);
  }
  for (const key of ["x", "y", "w", "h"] as const) {
    const changed: RoiRequestSnapshot = { ...requestInput(), box: { ...snapshot.box, [key]: snapshot.box[key] + 0.01 } };
    assert.equal(isRoiRequestCurrent(snapshot, changed, 1100), false, `box.${key}`);
  }
  for (const key of ["sx", "sy", "sw", "sh"] as const) {
    const changed: RoiRequestSnapshot = { ...requestInput(), crop: { ...snapshot.crop, [key]: snapshot.crop[key] + 1 } };
    assert.equal(isRoiRequestCurrent(snapshot, changed, 1100), false, `crop.${key}`);
  }
  assert.equal(isRoiRequestCurrent(snapshot, null, 1100), false);
  assert.equal(isRoiRequestCurrent(snapshot, undefined, 1100), false);
});

test("请求时效沿用采集时间：150ms边界有效，过期、未来时间与非有限时钟拒绝", () => {
  const snapshot = createRoiRequestSnapshot(requestInput());
  assert.ok(snapshot);
  assert.equal(isRoiRequestCurrent(snapshot, snapshot, 1000), true);
  assert.equal(isRoiRequestCurrent(snapshot, snapshot, 1150), true);
  assert.equal(isRoiRequestCurrent(snapshot, snapshot, 1150.001), false);
  assert.equal(isRoiRequestCurrent(snapshot, snapshot, 999), false);
  assert.equal(isRoiRequestCurrent(snapshot, snapshot, 1100, 50), false);
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.equal(isRoiRequestCurrent(snapshot, snapshot, bad), false);
    assert.equal(isRoiRequestCurrent(snapshot, snapshot, 1100, bad), false);
  }
  assert.equal(isRoiRequestCurrent(snapshot, snapshot, 1100, -1), false);
});

test("快照拒绝无效窗口、源尺寸、时间与epoch；expandRoi拒绝产生无效裁窗", () => {
  for (const key of ["sourceWidth", "sourceHeight", "mediaTime", "capturedAt", "epoch"] as const) {
    for (const bad of [NaN, Infinity, -Infinity, -1]) {
      assert.equal(createRoiRequestSnapshot({ ...requestInput(), [key]: bad }), null);
    }
  }
  assert.equal(createRoiRequestSnapshot({ ...requestInput(), epoch: 1.5 }), null);
  assert.equal(createRoiRequestSnapshot({ ...requestInput(), sourceWidth: 0 }), null);
  assert.equal(createRoiRequestSnapshot({ ...requestInput(), crop: { sx: 500, sy: 0, sw: 300, sh: 100 } }), null);
  assert.equal(createRoiRequestSnapshot({ ...requestInput(), box: { x: 0.9, y: 0, w: 0.2, h: 0.2 } }), null);
  for (const bad of [0, -1, NaN, Infinity]) {
    assert.equal(expandRoi(requestInput().box, bad, 480), null);
    assert.equal(expandRoi(requestInput().box, 640, bad), null);
    assert.equal(expandRoi(requestInput().box, 640, 480, bad), null);
  }
  assert.equal(expandRoi({ x: NaN, y: 0, w: 0.2, h: 0.2 }, 640, 480), null);
  assert.equal(expandRoi({ x: 0.9, y: 0, w: 0.2, h: 0.2 }, 640, 480), null);
});

test("冷启动 bootstrap：粗分割实例并集外扩，低分实例剔除，空集返回 null", () => {
  const box = segBootstrapBox([
    { cx: 0.5, cy: 0.4, w: 0.1, h: 0.1, score: 0.8 },
    { cx: 0.6, cy: 0.45, w: 0.1, h: 0.1, score: 0.7 },
    { cx: 0.1, cy: 0.1, w: 0.1, h: 0.1, score: 0.1 },
  ]);
  assert.ok(box);
  assert.ok(box.x <= 0.45 && box.x + box.w >= 0.65);
  assert.ok(box.y <= 0.35 && box.y + box.h >= 0.5);
  assert.ok(box.x >= 0.3 && box.y >= 0.2);
  assert.equal(segBootstrapBox([]), null);
  assert.equal(segBootstrapBox([{ cx: 0.5, cy: 0.5, w: 0.1, h: 0.1, score: 0.1 }]), null);
});

test("漂移守卫：质心在上一帧包围盒外扩域内且跨度合理才通过", () => {
  const prev = { x: 0.3, y: 0.3, w: 0.3, h: 0.3 };
  const good = [
    { x: 0.35, y: 0.35, z: 0 },
    { x: 0.5, y: 0.5, z: 0 },
    { x: 0.55, y: 0.55, z: 0 },
  ];
  assert.equal(roiSanity(good, prev), true);
  const drifted = good.map(p => ({ ...p, x: p.x + 0.6, y: p.y + 0.6 }));
  assert.equal(roiSanity(drifted, prev), false);
  assert.equal(roiSanity([], prev), false);
});
