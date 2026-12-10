export interface NailLandmark {
  x: number;
  y: number;
  z?: number;
}

export interface NailGeometry {
  cx: number;
  cy: number;
  length: number;
  width: number;
  angle: number;
  /** 甲面横轴在画面中的方向；与 angle 不垂直时表示透视剪切。 */
  transverseAngle?: number;
  /** 长宽投影比例独立保存，供摄影纹理在侧转/前倾时保持物理比例。 */
  longitudinalProjection?: number;
  transverseProjection?: number;
}

export interface NailGeometryOptions {
  /** MediaPipe z=1 对应的显示像素数；object-cover 裁切时应传入缩放后源视频宽度。 */
  zScale?: number;
  /**
   * 蜷曲分支（甲板朝向先验给出）：横轴改用远端 2D 轴垂直方向，
   * 横向投影按甲板朝镜头因子收紧，不再用手背平面法向构横轴。
   */
  curled?: { curl: number; facingFactor: number };
}

export interface NailAffineTransform {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const NAIL_TIPS = [4, 8, 12, 16, 20] as const;
export const NAIL_DIPS = [3, 7, 11, 15, 19] as const;
export const NAIL_PIPS = [2, 6, 10, 14, 18] as const;
// MediaPipe TIP→DIP 是远端指骨长度。以下比例按真实甲面通常覆盖远端指骨
// 约 2/3 的视觉关系校正，避免旧参数在高清摄像头下呈现为指尖小圆点。
export const NAIL_OFFSET_RATIOS = [0.3, 0.34, 0.34, 0.33, 0.31] as const;
export const NAIL_LENGTH_RATIOS = [0.68, 0.72, 0.74, 0.7, 0.64] as const;
export const NAIL_WIDTH_RATIOS = [0.62, 0.56, 0.54, 0.52, 0.45] as const;
// 远端指骨 / 中段指骨的近似解剖比例，用中段指骨稳定远端深度尺度。
const DISTAL_TO_MIDDLE_RATIOS = [0.86, 0.76, 0.74, 0.73, 0.72] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function normalizeAngle(angle: number): number {
  let result = angle;
  while (result > Math.PI) result -= Math.PI * 2;
  while (result <= -Math.PI) result += Math.PI * 2;
  return result;
}

export function smoothAngle(previous: number, current: number, alpha: number): number {
  return normalizeAngle(previous + normalizeAngle(current - previous) * alpha);
}

/** 在甲根坐标中平滑，避免角度和长度独立插值使固定甲根画出弧线。 */
export function smoothNailGeometry(previous: NailGeometry, current: NailGeometry, alpha: number): NailGeometry {
  const amount = Math.max(0, Math.min(1, alpha));
  const mix = (a: number, b: number) => a + (b - a) * amount;
  const root = (g: NailGeometry) => ({
    x: g.cx - Math.sin(g.angle) * g.length / 2,
    y: g.cy + Math.cos(g.angle) * g.length / 2,
  });
  const before = root(previous), after = root(current);
  const angle = smoothAngle(previous.angle, current.angle, amount);
  const length = mix(previous.length, current.length);
  return {
    ...current,
    cx: mix(before.x, after.x) + Math.sin(angle) * length / 2,
    cy: mix(before.y, after.y) - Math.cos(angle) * length / 2,
    angle, length, width: mix(previous.width, current.width),
    transverseAngle: smoothAngle(previous.transverseAngle ?? previous.angle,
      current.transverseAngle ?? current.angle, amount),
    ...(current.longitudinalProjection == null ? {} : {
      longitudinalProjection: mix(previous.longitudinalProjection ?? current.longitudinalProjection, current.longitudinalProjection),
    }),
    ...(current.transverseProjection == null ? {} : {
      transverseProjection: mix(previous.transverseProjection ?? current.transverseProjection, current.transverseProjection),
    }),
  };
}

/** 远段保留真实三轴尺寸；投影过短时，仅借中段提供画面方向。 */
export function resolveNailDistalProjection(
  tip: NailLandmark,
  dip: NailLandmark,
  pip: NailLandmark | undefined,
  width: number,
  height: number,
  zScale: number,
): { vx: number; vy: number; distalDepth: number; distalLength: number; distal3d: number;
  directionX: number; directionY: number; directionLength: number } | null {
  const vx = (tip.x - dip.x) * width;
  const vy = (tip.y - dip.y) * height;
  const distalLength = Math.hypot(vx, vy);
  const distalDepth = ((tip.z ?? 0) - (dip.z ?? 0)) * zScale;
  const distal3d = Math.hypot(vx, vy, distalDepth);
  if (distal3d < 4) return null;
  let directionX = vx;
  let directionY = vy;
  let directionLength = distalLength;
  if (directionLength < 4 && pip) {
    directionX = (dip.x - pip.x) * width;
    directionY = (dip.y - pip.y) * height;
    directionLength = Math.hypot(directionX, directionY);
  }
  if (directionLength < 4) return null;
  return { vx, vy, distalDepth, distalLength, distal3d, directionX, directionY, directionLength };
}

/** 计算目标像素坐标系中的指甲几何。指甲路径的局部 -Y 方向指向指尖。 */
export function computeNailGeometry(
  landmarks: readonly NailLandmark[],
  finger: number,
  width: number,
  height: number,
  options: NailGeometryOptions = {},
): NailGeometry | null {
  if (finger < 0 || finger > 4) return null;
  const tip = landmarks[NAIL_TIPS[finger]];
  const dip = landmarks[NAIL_DIPS[finger]];
  const pip = landmarks[NAIL_PIPS[finger]];
  if (!tip || !dip) return null;

  const tx = tip.x * width;
  const ty = tip.y * height;
  const zScale = options.zScale ?? width;
  const projection = resolveNailDistalProjection(tip, dip, pip, width, height, zScale);
  if (!projection) return null;
  const { vx, vy, distalDepth, distalLength, distal3d, directionX, directionY, directionLength } = projection;

  // 轻量融合中段方向，减少 TIP 单点抖动；弯折过大时仍以远端方向为准。
  let ux = directionX / directionLength;
  let uy = directionY / directionLength;
  if (pip) {
    const middleX = (dip.x - pip.x) * width;
    const middleY = (dip.y - pip.y) * height;
    const middle2d = Math.hypot(middleX, middleY);
    if (middle2d >= 4) {
      const middleUx = middleX / middle2d;
      const middleUy = middleY / middle2d;
      if (ux * middleUx + uy * middleUy > 0.6) {
        const blendedX = ux * 0.82 + middleUx * 0.18;
        const blendedY = uy * 0.82 + middleUy * 0.18;
        const blendedLength = Math.hypot(blendedX, blendedY);
        ux = blendedX / blendedLength;
        uy = blendedY / blendedLength;
      }
    }
  }

  let stableDistal3d = distal3d;
  if (pip) {
    const middleX = (dip.x - pip.x) * width;
    const middleY = (dip.y - pip.y) * height;
    const middleDepth = ((dip.z ?? 0) - (pip.z ?? 0)) * zScale;
    const middle3d = Math.hypot(middleX, middleY, middleDepth);
    if (middle3d >= 4) {
      const anatomicalEstimate = middle3d * DISTAL_TO_MIDDLE_RATIOS[finger];
      // 远端定位保留主要权重，中段只抑制单帧深度噪声与透视缩短。
      stableDistal3d = distal3d * 0.68 + anatomicalEstimate * 0.32;
    }
  }

  const longitudinalProjection = clamp(distalLength / Math.max(distal3d, 0.001), 0.24, 1);
  const nailLength = stableDistal3d * NAIL_LENGTH_RATIOS[finger] * longitudinalProjection;

  // 用手背平面法向与远端指骨轴构造甲面横轴。这样手指侧转时甲面会自然
  // 变窄并产生剪切，而不是始终绘制一个正对镜头的旋转椭圆。
  let transverseAngle = normalizeAngle(Math.atan2(uy, ux) + Math.PI / 2);
  let transverseProjection = 1;
  const wrist = landmarks[0];
  const indexMcp = landmarks[5];
  const middleMcp = landmarks[9];
  const pinkyMcp = landmarks[17];
  if (!options.curled && indexMcp && middleMcp && pinkyMcp) {
    const across = {
      x: (indexMcp.x - pinkyMcp.x) * width,
      y: (indexMcp.y - pinkyMcp.y) * height,
      z: ((indexMcp.z ?? 0) - (pinkyMcp.z ?? 0)) * zScale,
    };
    // 手腕贴近/越过画面边缘时（近景整手构图）其估计不可靠，改由三 MCP 自身
    // 构面：along 取中 MCP 相对食指/小指 MCP 中点的方向。手腕在画面内时沿用
    // 腕→中 MCP 方向，保持历史几何不变。
    const wristInFrame = wrist != null
      && wrist.x >= 0.05 && wrist.x <= 0.95
      && wrist.y >= 0.05 && wrist.y <= 0.95;
    const alongBaseX = wristInFrame && wrist ? wrist.x : (indexMcp.x + pinkyMcp.x) / 2;
    const alongBaseY = wristInFrame && wrist ? wrist.y : (indexMcp.y + pinkyMcp.y) / 2;
    const alongBaseZ = wristInFrame && wrist
      ? (wrist.z ?? 0)
      : ((indexMcp.z ?? 0) + (pinkyMcp.z ?? 0)) / 2;
    const along = {
      x: (middleMcp.x - alongBaseX) * width,
      y: (middleMcp.y - alongBaseY) * height,
      z: ((middleMcp.z ?? 0) - alongBaseZ) * zScale,
    };
    const normal = {
      x: across.y * along.z - across.z * along.y,
      y: across.z * along.x - across.x * along.z,
      z: across.x * along.y - across.y * along.x,
    };
    const normalLength = Math.hypot(normal.x, normal.y, normal.z);
    if (normalLength > 0.001 && distal3d > 0.001) {
      const nx = normal.x / normalLength;
      const ny = normal.y / normalLength;
      const nz = normal.z / normalLength;
      const ax = vx / distal3d;
      const ay = vy / distal3d;
      const az = distalDepth / distal3d;
      let crossX = ny * az - nz * ay;
      let crossY = nz * ax - nx * az;
      const crossZ = nx * ay - ny * ax;
      const crossLength = Math.hypot(crossX, crossY, crossZ);
      if (crossLength > 0.001) {
        crossX /= crossLength;
        crossY /= crossLength;
        transverseProjection = clamp(Math.hypot(crossX, crossY), 0.3, 1);
        const defaultCrossX = Math.cos(transverseAngle);
        const defaultCrossY = Math.sin(transverseAngle);
        if (crossX * defaultCrossX + crossY * defaultCrossY < 0) {
          crossX *= -1;
          crossY *= -1;
        }
        transverseAngle = normalizeAngle(Math.atan2(crossY, crossX));
      }
    }
  }

  if (options.curled) {
    // 蜷曲态：横轴保持远端 2D 轴垂直方向，横向投影按甲板朝镜头因子收紧。
    transverseProjection = clamp(options.curled.facingFactor, 0.3, 1);
  }

  const centerOffset = nailLength * (
    NAIL_OFFSET_RATIOS[finger] / NAIL_LENGTH_RATIOS[finger]
  );

  return {
    cx: tx - ux * centerOffset,
    cy: ty - uy * centerOffset,
    length: nailLength,
    width: stableDistal3d * NAIL_WIDTH_RATIOS[finger] * transverseProjection,
    angle: normalizeAngle(Math.atan2(uy, ux) + Math.PI / 2),
    transverseAngle,
    longitudinalProjection,
    transverseProjection,
  };
}

export function mapGeometryScale(geometry: NailGeometry, scale: number): NailGeometry {
  return {
    ...geometry,
    cx: geometry.cx * scale,
    cy: geometry.cy * scale,
    length: geometry.length * scale,
    width: geometry.width * scale,
    angle: geometry.angle,
    ...(geometry.transverseAngle == null
      ? {}
      : { transverseAngle: geometry.transverseAngle }),
  };
}

/** Canvas 2D 仿射矩阵：局部 -Y 为指尖方向，局部 +X 为甲面横轴。 */
export function createNailAffineTransform(
  geometry: NailGeometry,
): NailAffineTransform {
  const transverseAngle = geometry.transverseAngle ?? geometry.angle;
  return {
    a: Math.cos(transverseAngle),
    b: Math.sin(transverseAngle),
    c: -Math.sin(geometry.angle),
    d: Math.cos(geometry.angle),
    e: geometry.cx,
    f: geometry.cy,
  };
}

/** 长度在甲根处锚定，延长朝甲尖；正 offset 沿甲面长轴向指根移动。 */
export function adjustNailGeometry(
  geometry: NailGeometry,
  scale: number,
  rootOffset: number,
  widthScale: number = scale,
  sideOffset: number = 0,
  rotationOffset: number = 0,
): NailGeometry {
  const safeScale = clamp(scale, 0.75, 1.4);
  const safeWidthScale = clamp(widthScale, 0.7, 1.45);
  const safeOffset = clamp(rootOffset, -0.2, 0.2);
  const safeSide = clamp(sideOffset, -0.4, 0.4);
  const rotation = clamp(rotationOffset, -Math.PI / 6, Math.PI / 6);
  const rootDirectionX = -Math.sin(geometry.angle);
  const rootDirectionY = Math.cos(geometry.angle);
  const rootX = geometry.cx + rootDirectionX * geometry.length * (0.5 + safeOffset)
    + Math.cos(geometry.transverseAngle ?? geometry.angle) * geometry.width * safeSide;
  const rootY = geometry.cy + rootDirectionY * geometry.length * (0.5 + safeOffset)
    + Math.sin(geometry.transverseAngle ?? geometry.angle) * geometry.width * safeSide;
  const angle = normalizeAngle(geometry.angle + rotation);
  return {
    ...geometry,
    cx: rootX + Math.sin(angle) * geometry.length * safeScale / 2,
    cy: rootY - Math.cos(angle) * geometry.length * safeScale / 2,
    length: geometry.length * safeScale,
    width: geometry.width * safeWidthScale,
    angle,
    ...(geometry.transverseAngle == null
      ? {}
      : { transverseAngle: normalizeAngle(geometry.transverseAngle + rotation) }),
  };
}
