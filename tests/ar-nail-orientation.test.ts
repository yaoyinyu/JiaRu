import assert from "node:assert/strict";
import test from "node:test";
import {
  computeFingerNailOrientation,
  computeHandDorsumNormal,
  fingerJointPoints,
  NAIL_FACING_COS,
  type FingerJointPoints,
  type OrientationCoordinateScale,
  type Vec3,
} from "../src/lib/ar-nail-orientation.ts";
import { computeNailGeometry, NAIL_DIPS, NAIL_PIPS, NAIL_TIPS, type NailLandmark } from "../src/lib/nail-geometry.ts";

const Z = 1;

function joints(m3: Vec3, d3: Vec3, p3: Vec3 | null) {
  const pip = { x: 0.5, y: 0.45, z: 0 };
  const dip = { x: pip.x + m3.x, y: pip.y + m3.y, z: pip.z + m3.z };
  const tip = { x: dip.x + d3.x, y: dip.y + d3.y, z: dip.z + d3.z };
  const mcp = p3 ? { x: pip.x - p3.x, y: pip.y - p3.y, z: pip.z - p3.z } : undefined;
  return { tip, dip, pip, mcp };
}

function openHand(): NailLandmark[] {
  const points = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  points[0] = { x: 0.5, y: 0.78, z: 0 };
  points[5] = { x: 0.38, y: 0.58, z: 0 };
  points[9] = { x: 0.5, y: 0.54, z: 0 };
  points[17] = { x: 0.62, y: 0.58, z: 0 };
  points[NAIL_PIPS[2]] = { x: 0.5, y: 0.45, z: 0 };
  points[NAIL_DIPS[2]] = { x: 0.5, y: 0.35, z: 0 };
  points[NAIL_TIPS[2]] = { x: 0.5, y: 0.25, z: 0 };
  return points;
}

function near(actual: number, expected: number, message = "", tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${message}: ${actual} ≈ ${expected}`);
}

function nearVector(actual: Vec3, expected: Vec3) {
  near(actual.x, expected.x, "x");
  near(actual.y, expected.y, "y");
  near(actual.z, expected.z, "z");
}

function mapJoints(points: FingerJointPoints, map: (point: NailLandmark) => NailLandmark): FingerJointPoints {
  return {
    tip: map(points.tip),
    dip: map(points.dip),
    pip: map(points.pip),
    mcp: points.mcp ? map(points.mcp) : undefined,
  };
}

test("四关节平滑使用同一时点的MCP，旧三关节调用仍可继承原MCP", () => {
  const landmarks = openHand();
  const distal = { tip: landmarks[12], dip: landmarks[11], pip: landmarks[10] };
  assert.equal(fingerJointPoints(landmarks, 2, distal).mcp, landmarks[9]);
  const smoothedMcp = { x: 0.4, y: 0.6, z: 0.02 };
  const current = fingerJointPoints(landmarks, 2, { ...distal, mcp: smoothedMcp });
  assert.equal(current.mcp, smoothedMcp);
  assert.equal(current.tip, distal.tip);
  assert.equal(current.dip, distal.dip);
  assert.equal(current.pip, distal.pip);
});

test("手背法向符号随全局朝向定向", () => {
  const lm = openHand();
  const dorsum = computeHandDorsumNormal(lm, "dorsum", -0.01, Z);
  const palm = computeHandDorsumNormal(lm, "palm", 0.01, Z);
  assert.ok(dorsum && dorsum.z < 0);
  assert.ok(palm && palm.z > 0);
});

test("伸展开掌背：甲板朝镜头", () => {
  const fo = computeFingerNailOrientation(
    joints({ x: 0, y: -0.1, z: 0 }, { x: 0, y: -0.1, z: 0 }, { x: 0, y: -0.1, z: 0 }),
    { x: 0, y: 0, z: -1 },
    Z,
  );
  assert.ok(fo);
  assert.ok(fo.curl < 0.05);
  assert.equal(fo.facingCamera, true);
});

test("握拳抓握（中度蜷曲、甲面朝镜头）：先验渲染", () => {
  const fo = computeFingerNailOrientation(
    joints({ x: 0, y: -0.1, z: 0 }, { x: 0, y: -0.05, z: 0.0866 }, { x: 0, y: -0.1, z: 0 }),
    { x: 0, y: 0, z: -1 },
    Z,
  );
  assert.ok(fo);
  assert.ok(fo.curl > 0.6);
  assert.equal(fo.facingCamera, true);
});

test("蜷指钩指（手背朝上镜头、大屈曲）：先验渲染", () => {
  const fo = computeFingerNailOrientation(
    joints({ x: 0, y: 0.1, z: 0 }, { x: 0, y: 0.05, z: 0.0866 }, { x: 0, y: 0.1, z: -0.05 }),
    { x: 0, y: -0.5, z: -0.866 },
    Z,
  );
  assert.ok(fo);
  assert.equal(fo.facingCamera, true);
});

test("掌面伸直指：甲板背向镜头，隐藏", () => {
  const fo = computeFingerNailOrientation(
    joints({ x: 0, y: -0.1, z: 0 }, { x: 0, y: -0.1, z: 0 }, { x: 0, y: -0.1, z: 0 }),
    { x: 0, y: 0, z: 1 },
    Z,
  );
  assert.ok(fo);
  assert.equal(fo.facingCamera, false);
  assert.equal(fo.edgeOn, false);
});

test("掌面回蜷（深度蜷曲、指尖回朝镜头）：先验渲染", () => {
  const folded = { x: 0, y: .05, z: -Math.sqrt(3) * .05 };
  const fo = computeFingerNailOrientation(
    joints(folded, folded, { x: 0, y: -.1, z: 0 }),
    { x: 0, y: 0, z: 1 },
    Z,
  );
  assert.ok(fo);
  assert.ok(fo.curl > 1.5);
  assert.equal(fo.facingCamera, true);
});

test("两关节角之和不代表甲板朝前：近段已倾斜的浅回蜷仍背向", () => {
  const fo = computeFingerNailOrientation(
    joints({ x: 0, y: -.1, z: 0 }, { x: 0, y: -.05, z: -.0866 }, { x: 0, y: -.05, z: .0866 }),
    { x: 0, y: 0, z: 1 }, Z,
  );
  assert.ok(fo);
  assert.ok(fo.curl > 1.5);
  assert.equal(fo.facingCamera, false);
  assert.equal(fo.edgeOn, false);
});

test("比耶蜷曲指（约90°侧缘）：edge-on 交佐证信号", () => {
  const fo = computeFingerNailOrientation(
    joints({ x: 0, y: -0.1, z: 0 }, { x: 0, y: 0, z: 0.1 }, { x: 0, y: -0.1, z: 0 }),
    { x: 0, y: 0, z: -1 },
    Z,
  );
  assert.ok(fo);
  assert.equal(fo.facingCamera, false);
  assert.equal(fo.edgeOn, true);
  assert.ok(Math.abs(fo.nailNormal.z) <= NAIL_FACING_COS);
});

test("仅PIP回蜷120°、DIP共线：仍传递掌面法向并识别朝镜头甲面", () => {
  const middle = { x: 0, y: 0.05, z: -Math.sqrt(3) * 0.05 };
  const fo = computeFingerNailOrientation(
    joints(middle, middle, { x: 0, y: -0.1, z: 0 }),
    { x: 0, y: 0, z: 1 },
    Z,
  );
  assert.ok(fo);
  near(fo.curl, 2 * Math.PI / 3);
  nearVector(fo.nailNormal, { x: 0, y: -Math.sqrt(3) / 2, z: -0.5 });
  assert.equal(fo.facingCamera, true);
});

test("仅PIP弯曲90°、DIP共线：侧缘仍保守保留", () => {
  const middle = { x: 0, y: 0, z: 0.1 };
  const fo = computeFingerNailOrientation(
    joints(middle, middle, { x: 0, y: -0.1, z: 0 }),
    { x: 0, y: 0, z: -1 },
    Z,
  );
  assert.ok(fo);
  near(fo.curl, Math.PI / 2);
  assert.equal(fo.facingCamera, false);
  assert.equal(fo.edgeOn, true);
});

test("指根前倾后继续屈指：法向随完整骨段朝镜头，保持垂直远段", () => {
  const direction = (degrees: number) => {
    const angle = degrees * Math.PI / 180;
    return { x: 0, y: -Math.cos(angle) * .1, z: -Math.sin(angle) * .1 };
  };
  const fo = computeFingerNailOrientation(
    joints(direction(120), direction(150), direction(60)),
    { x: 0, y: 0, z: 1 }, Z,
  );
  assert.ok(fo);
  nearVector(fo.nailNormal, { x: 0, y: -.5, z: -Math.sqrt(3) / 2 });
  near(fo.curl, Math.PI / 2);
  assert.equal(fo.facingCamera, true);
  const distal = direction(150);
  near(fo.nailNormal.x * distal.x + fo.nailNormal.y * distal.y + fo.nailNormal.z * distal.z, 0);

  // 掌面伸直指仍背向；不因指根倾斜或有骨架就放行。
  const straight = computeFingerNailOrientation(
    joints(direction(60), direction(60), direction(60)), { x: 0, y: 0, z: 1 }, Z,
  );
  assert.ok(straight);
  assert.equal(straight.facingCamera, false);
  assert.equal(straight.edgeOn, false);
});

test("近段平行掌面法向时保留未知，避免用退化投影硬判朝向", () => {
  for (const x of [0, 1e-12]) {
    assert.equal(computeFingerNailOrientation(
      joints({ x: 0, y: .1, z: 0 }, { x: 0, y: .1, z: 0 }, { x, y: 0, z: .1 }),
      { x: 0, y: 0, z: 1 }, Z,
    ), null);
  }
});

test("真实屈指源帧：指根倾斜不能把仍需像素佐证的侧缘硬判背向", () => {
  // 完整运动源第177请求的同源平滑四关节，源图620×1080、cover画布812×992。
  const points = {
    tip: { x: .4688962398958704, y: .4409297684954968, z: -.12142465668713683 },
    dip: { x: .48804027271629696, y: .39119442887821676, z: -.09929347244759071 },
    pip: { x: .5425307968327436, y: .35687263890142723, z: -.05612070181619488 },
    mcp: { x: .587909361667177, y: .4386401558800534, z: -.00719429233805838 },
  };
  const fo = computeFingerNailOrientation(points,
    { x: .1323278201619803, y: .06043038946356467, z: .9893621763744864 },
    { x: 812, y: 992, z: 811.9999999999999 });
  assert.ok(fo);
  assert.equal(fo.edgeOn, true);
  assert.equal(fo.facingCamera, false);
  const dx = (points.tip.x - points.dip.x) * 812;
  const dy = (points.tip.y - points.dip.y) * 992;
  const dz = (points.tip.z - points.dip.z) * 812;
  near(fo.nailNormal.x * dx + fo.nailNormal.y * dy + fo.nailNormal.z * dz, 0);
});

test("PIP与DIP反向弯曲：法向旋转抵消，累计角仍保留两次关节运动", () => {
  const straight = { x: 0, y: -0.1, z: 0 };
  const fo = computeFingerNailOrientation(
    joints({ x: 0, y: -0.05, z: Math.sqrt(3) * 0.05 }, straight, straight),
    { x: 0, y: 0, z: 1 },
    Z,
  );
  assert.ok(fo);
  near(fo.curl, 2 * Math.PI / 3);
  nearVector(fo.nailNormal, { x: 0, y: 0, z: 1 });
  assert.equal(fo.facingCamera, false);
  assert.equal(fo.edgeOn, false);
});

test("关节不同旋转轴：法向依次通过PIP和DIP旋转", () => {
  const fo = computeFingerNailOrientation(
    joints({ x: 0.1, y: 0, z: 0 }, { x: 0, y: 0, z: 0.1 }, { x: 0, y: -0.1, z: 0 }),
    { x: 0, y: 0, z: -1 },
    Z,
  );
  assert.ok(fo);
  nearVector(fo.nailNormal, { x: 1, y: 0, z: 0 });
  near(fo.curl, Math.PI);
  assert.equal(fo.edgeOn, true);
});

test("缺省MCP只应用DIP；法向非单位输入归一化，缺省z按平面处理", () => {
  const fo = computeFingerNailOrientation(
    { pip: { x: 0.5, y: 0.5 }, dip: { x: 0.5, y: 0.4 }, tip: { x: 0.5, y: 0.3 } },
    { x: 0, y: 0, z: -7 },
    { x: 1000, y: 1000, z: 1000 },
  );
  assert.ok(fo);
  near(fo.curl, 0);
  nearVector(fo.nailNormal, { x: 0, y: 0, z: -1 });
  near(fo.distal2DLength, 100);
  near(fo.distal3DLength, 100);
});

test("三轴统一缩放从微小到像素量级保持角度、法向、朝向与方向", () => {
  const points = joints(
    { x: 0.01, y: -0.1, z: 0.03 },
    { x: 0.03, y: -0.05, z: 0.08 },
    { x: 0.01, y: -0.1, z: 0 },
  );
  const normal = { x: 0, y: 0, z: -1 };
  const expected = computeFingerNailOrientation(points, normal, 1);
  assert.ok(expected);
  for (const scale of [1e-12, 0.01, 1, 1000, 1e9]) {
    for (const contract of [scale, { x: scale, y: scale, z: scale }]) {
      const actual = computeFingerNailOrientation(points, normal, contract);
      assert.ok(actual);
      nearVector(actual.nailNormal, expected.nailNormal);
      near(actual.curl, expected.curl);
      near(actual.distal2D.x, expected.distal2D.x);
      near(actual.distal2D.y, expected.distal2D.y);
      near(actual.distal3DLength / scale, expected.distal3DLength);
      assert.equal(actual.facingCamera, expected.facingCamera);
    }
    const hand = openHand();
    const actualHand = computeHandDorsumNormal(hand, "dorsum", -0.01, scale);
    assert.ok(actualHand);
    nearVector(actualHand, { x: 0, y: 0, z: -1 });
  }
});

test("真实cover调用的三轴尺度：横竖视频与画布比例变化保持同一物理手形", () => {
  // 物理点以视频中心为原点；z仍按源视频宽归一化，x/y已映射到cover画布。
  const physical = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  physical[0] = { x: 0, y: 120, z: -20 };
  physical[5] = { x: -70, y: 20, z: 15 };
  physical[9] = { x: 0, y: 0, z: 5 };
  physical[17] = { x: 70, y: 20, z: -10 };
  physical[10] = { x: 0, y: -40, z: 10 };
  physical[11] = { x: 10, y: -65, z: 40 };
  physical[12] = { x: 20, y: -60, z: 75 };
  const encode = (width: number, height: number, videoWidth: number, cover: number) => (
    point: NailLandmark,
  ): NailLandmark => ({
    x: 0.5 + point.x * cover / width,
    y: 0.5 + point.y * cover / height,
    z: (point.z ?? 0) / videoWidth,
  });
  const reference = physical.map(encode(1000, 1000, 1000, 1));
  const normal = computeHandDorsumNormal(reference, "palm", 0.01, 1000);
  assert.ok(normal);
  const referenceJoints = { mcp: reference[9], pip: reference[10], dip: reference[11], tip: reference[12] };
  const expected = computeFingerNailOrientation(referenceJoints, normal, 1000);
  assert.ok(expected);
  for (const [vw, vh, cw, ch] of [
    [1920, 1080, 390, 844], [1080, 1920, 844, 390], [1280, 1280, 512, 512],
    [1920, 1080, 844, 390], [1080, 1920, 390, 844],
  ]) {
    const cover = Math.max(cw / vw, ch / vh);
    const lm = physical.map(encode(cw, ch, vw, cover));
    const scale = { x: cw, y: ch, z: vw * cover };
    const actualNormal = computeHandDorsumNormal(lm, "palm", 0.01, scale);
    assert.ok(actualNormal);
    nearVector(actualNormal, normal);
    const actual = computeFingerNailOrientation(
      { mcp: lm[9], pip: lm[10], dip: lm[11], tip: lm[12] }, actualNormal, scale,
    );
    assert.ok(actual);
    nearVector(actual.nailNormal, expected.nailNormal);
    near(actual.curl, expected.curl);
    near(actual.distal3DLength / cover, expected.distal3DLength);
    near(actual.distal2DLength / cover, expected.distal2DLength);
    assert.equal(actual.facingCamera, expected.facingCamera);
    assert.equal(actual.edgeOn, expected.edgeOn);
  }
});

test("退化骨段与反向共线180°缺少唯一旋转轴时返回null", () => {
  const straight = { x: 0, y: -0.1, z: 0 };
  const normal = { x: 0, y: 0, z: -1 };
  for (const points of [
    joints(straight, { x: 0, y: 0, z: 0 }, straight),
    joints({ x: 0, y: 0, z: 0 }, straight, straight),
    joints(straight, straight, { x: 0, y: 0, z: 0 }),
    joints(straight, { x: 0, y: 0.1, z: 0 }, straight),
    joints(straight, straight, { x: 0, y: 0.1, z: 0 }),
  ]) {
    assert.equal(computeFingerNailOrientation(points, normal, 1000), null);
  }
  const hand = openHand();
  hand[9] = { x: 0.5, y: 0.58, z: 0 };
  hand[0] = { x: 0.5, y: 0.58, z: 0 };
  assert.equal(computeHandDorsumNormal(hand, "dorsum", -0.01, 1000), null);
  hand[0] = { x: 0.4, y: 0.58, z: 0 };
  assert.equal(computeHandDorsumNormal(hand, "dorsum", -0.01, 1000), null);
});

test("无效尺度、坐标与法向返回null，避免NaN进入可见性状态", () => {
  const straight = { x: 0, y: -0.1, z: 0 };
  const points = joints(straight, straight, straight);
  const normal = { x: 0, y: 0, z: -1 };
  const badScales: OrientationCoordinateScale[] = [0, -1, NaN, Infinity,
    { x: 1000, y: 0, z: 1000 }, { x: NaN, y: 1000, z: 1000 },
    { x: 1000, y: 1000, z: Infinity }];
  for (const scale of badScales) {
    assert.equal(computeFingerNailOrientation(points, normal, scale), null);
    assert.equal(computeHandDorsumNormal(openHand(), "dorsum", -0.01, scale), null);
  }
  for (const bad of [NaN, Infinity, -Infinity]) {
    for (const key of ["x", "y", "z"] as const) {
      for (const joint of ["tip", "dip", "pip", "mcp"] as const) {
        const invalid = mapJoints(points, point => ({ ...point }));
        invalid[joint] = { ...invalid[joint]!, [key]: bad };
        assert.equal(computeFingerNailOrientation(invalid, normal, 1000), null);
      }
      assert.equal(computeFingerNailOrientation(points, { ...normal, [key]: bad }, 1000), null);
      for (const index of [0, 5, 9, 17]) {
        const invalidHand = openHand();
        invalidHand[index] = { ...invalidHand[index], [key]: bad };
        assert.equal(computeHandDorsumNormal(invalidHand, "dorsum", -0.01, 1000), null);
      }
    }
    assert.equal(computeHandDorsumNormal(openHand(), "ambiguous", bad, 1000), null);
  }
  assert.equal(computeFingerNailOrientation(points, { x: 0, y: 0, z: 0 }, 1000), null);
});

test("蜷曲几何分支：横轴垂直远端2D轴、横向投影按朝镜头因子收紧", () => {
  const lm = openHand();
  // 构造蜷曲远端：DIP→TIP 指向画面下方偏右
  lm[NAIL_DIPS[2]] = { x: 0.5, y: 0.4, z: 0 };
  lm[NAIL_TIPS[2]] = { x: 0.54, y: 0.5, z: 0.05 };
  const curled = computeNailGeometry(lm, 2, 1000, 1000, {
    zScale: Z,
    curled: { curl: 1.2, facingFactor: 0.5 },
  });
  assert.ok(curled);
  assert.ok(Math.abs((curled.transverseProjection ?? 1) - 0.5) < 1e-9);
  const plain = computeNailGeometry(lm, 2, 1000, 1000, { zScale: Z });
  assert.ok(plain);
  // 蜷曲分支宽度应窄于未收紧（facingFactor<1）的同输入几何
  assert.ok(curled.width <= plain.width + 1e-6);
});
