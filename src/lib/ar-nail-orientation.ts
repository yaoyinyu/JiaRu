import { NAIL_DIPS, NAIL_PIPS, NAIL_TIPS, type NailLandmark } from "./nail-geometry.ts";

/** 手指 MCP 索引（拇→小）。 */
export const NAIL_MCPS = [1, 5, 9, 13, 17] as const;

/** 甲板法向朝镜头分量的判定带：|nz| 小于此值视为侧缘（edge-on）。 */
export const NAIL_FACING_COS = 0.25;
/** 累计屈曲角超过此值进入蜷曲几何分支。 */
export const CURL_GEOMETRY_THRESHOLD = 0.6;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 将输入的归一化 x/y/z 分别换算到同一单位；数字形式表示三轴统一缩放。 */
export type OrientationCoordinateScale = Vec3 | number;

export interface FingerNailOrientation {
  /** 累计屈曲角 Θ = PIP 屈曲 + DIP 屈曲（弧度）。 */
  curl: number;
  /** 甲板法向（单位向量，z 负 = 朝镜头）。 */
  nailNormal: Vec3;
  /** 甲板明确朝镜头。 */
  facingCamera: boolean;
  /** 甲板侧缘对镜头（|nz| 小），需佐证信号裁决。 */
  edgeOn: boolean;
  /** 统一尺度下远端指骨的 2D 单位方向。 */
  distal2D: { x: number; y: number };
  /** 长度使用 coordinateScale 指定的统一单位。 */
  distal2DLength: number;
  distal3DLength: number;
}

export interface FingerJointPoints {
  tip: NailLandmark;
  dip: NailLandmark;
  pip: NailLandmark;
  mcp?: NailLandmark;
}

const COLLINEAR_SIN_EPSILON = 1e-8;

function coordinateScale(value: OrientationCoordinateScale): Vec3 | null {
  const scale = typeof value === "number" ? { x: value, y: value, z: value } : value;
  return [scale.x, scale.y, scale.z].every(v => Number.isFinite(v) && v > 0) ? scale : null;
}

/** 缺省 z 按同一平面处理；显式非有限坐标拒绝计算。 */
function finitePoint(point: NailLandmark): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y)
    && Number.isFinite(point.z ?? 0);
}

function diff3(a: NailLandmark, b: NailLandmark, scale: Vec3): Vec3 {
  return {
    x: (a.x - b.x) * scale.x,
    y: (a.y - b.y) * scale.y,
    z: ((a.z ?? 0) - (b.z ?? 0)) * scale.z,
  };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function length(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

function normalize(v: Vec3): Vec3 | null {
  const len = length(v);
  if (!Number.isFinite(len) || len === 0) return null;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/** Rodrigues 旋转：v 绕单位轴 k 转 θ。 */
function rotate(v: Vec3, k: Vec3, theta: number): Vec3 {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const kv = cross(k, v);
  const kd = dot(k, v) * (1 - c);
  return {
    x: v.x * c + kv.x * s + k.x * kd,
    y: v.y * c + kv.y * s + k.y * kd,
    z: v.z * c + kv.z * s + k.z * kd,
  };
}

/** 各关节独立传递法向，避免另一关节共线时丢掉有效屈曲。 */
function transportNormal(normal: Vec3, from: Vec3, to: Vec3): { normal: Vec3; angle: number } | null {
  const hinge = cross(from, to);
  const sine = length(hinge);
  const cosine = Math.max(-1, Math.min(1, dot(from, to)));
  if (sine <= COLLINEAR_SIN_EPSILON) {
    // 180° 反向共线没有唯一旋转轴，保守交给其他可见性证据。
    return cosine < 0 ? null : { normal, angle: 0 };
  }
  const angle = Math.atan2(sine, cosine);
  const axis = { x: hinge.x / sine, y: hinge.y / sine, z: hinge.z / sine };
  const rotated = normalize(rotate(normal, axis, angle));
  return rotated ? { normal: rotated, angle } : null;
}

/**
 * 手背平面法向，定向到「手背侧」。
 *
 * 几何法向取三 MCP 三角（腕出画时由食指/小指 MCP 中点构面，与 nail-geometry 同口径）；
 * 符号由全局朝向决定：dorsum 朝镜头时手背法向 z<0，palm 朝镜头时手背法向 z>0，
 * ambiguous 用掌-指根深度差符号兜底。
 *
 * 输入 x/y 为画面归一化坐标。coordinateScale 分别换算三轴到同一单位：
 * cover 后的画面可传 {x:画布宽, y:画布高, z:源视频宽×cover缩放}。
 * 数字形式仅用于三轴原本同单位的输入；缺省 z 为 0。
 */
export function computeHandDorsumNormal(
  lm: readonly NailLandmark[],
  orientation: "dorsum" | "palm" | "ambiguous",
  palmDepthDiff: number,
  coordinateScaleValue: OrientationCoordinateScale,
): Vec3 | null {
  const scale = coordinateScale(coordinateScaleValue);
  if (!scale || (orientation === "ambiguous" && !Number.isFinite(palmDepthDiff))) return null;
  const wrist = lm[0];
  const indexMcp = lm[5];
  const middleMcp = lm[9];
  const pinkyMcp = lm[17];
  if (!indexMcp || !middleMcp || !pinkyMcp
    || ![indexMcp, middleMcp, pinkyMcp].every(finitePoint)
    || (wrist != null && !finitePoint(wrist))) return null;

  const across = normalize(diff3(indexMcp, pinkyMcp, scale));
  const wristInFrame = wrist != null
    && wrist.x >= 0.05 && wrist.x <= 0.95
    && wrist.y >= 0.05 && wrist.y <= 0.95;
  const base: NailLandmark = wristInFrame && wrist ? wrist : {
    x: (indexMcp.x + pinkyMcp.x) / 2,
    y: (indexMcp.y + pinkyMcp.y) / 2,
    z: ((indexMcp.z ?? 0) + (pinkyMcp.z ?? 0)) / 2,
  };
  const along = normalize(diff3(middleMcp, base, scale));
  if (!across || !along) return null;
  const planeNormal = cross(across, along);
  if (length(planeNormal) <= COLLINEAR_SIN_EPSILON) return null;
  let n = normalize(planeNormal);
  if (!n) return null;

  const target = orientation === "palm" ? 1 : orientation === "dorsum" ? -1 : (palmDepthDiff > 0 ? 1 : -1);
  if (n.z !== 0 && (n.z > 0 ? 1 : -1) !== target) {
    n = { x: -n.x, y: -n.y, z: -n.z };
  }
  return n;
}

/**
 * 逐指甲板朝向先验。
 *
 * 手背单位法向依次经过 PIP（近段→中段）、DIP（中段→远段）的最短弧旋转。
 * 累计屈曲角保留两关节角之和；旋转方向分别取各关节叉积，支持反向弯曲。
 * coordinateScale 与 computeHandDorsumNormal 使用同一三轴尺度合同。
 * 该先验沿骨段传递法向，手指绕自身长轴的扭转仍需额外视觉证据。
 */
export function computeFingerNailOrientation(
  points: FingerJointPoints,
  dorsumNormal: Vec3,
  coordinateScaleValue: OrientationCoordinateScale,
): FingerNailOrientation | null {
  const scale = coordinateScale(coordinateScaleValue);
  let nailNormal = normalize(dorsumNormal);
  if (!scale || !nailNormal
    || ![points.tip, points.dip, points.pip].every(finitePoint)
    || (points.mcp != null && !finitePoint(points.mcp))) return null;
  const d3 = diff3(points.tip, points.dip, scale);
  const m3 = diff3(points.dip, points.pip, scale);
  const dLen = length(d3);
  const distal = normalize(d3);
  const middle = normalize(m3);
  if (!distal || !middle) return null;

  let pipFlex = 0;
  if (points.mcp) {
    const proximal = normalize(diff3(points.pip, points.mcp, scale));
    if (!proximal) return null;
    const pipRotation = transportNormal(nailNormal, proximal, middle);
    if (!pipRotation) return null;
    nailNormal = pipRotation.normal;
    pipFlex = pipRotation.angle;
  }
  const dipRotation = transportNormal(nailNormal, middle, distal);
  if (!dipRotation) return null;
  nailNormal = dipRotation.normal;
  const curl = pipFlex + dipRotation.angle;

  const distal2DLength = Math.hypot(d3.x, d3.y);
  const distal2D = distal2DLength > 0
    ? { x: d3.x / distal2DLength, y: d3.y / distal2DLength }
    : { x: 0, y: -1 };

  return {
    curl,
    nailNormal,
    facingCamera: nailNormal.z < -NAIL_FACING_COS,
    edgeOn: Math.abs(nailNormal.z) <= NAIL_FACING_COS,
    distal2D,
    distal2DLength,
    distal3DLength: dLen,
  };
}

/** 供 ArView 以平滑关键点构造逐指关节点。 */
export function fingerJointPoints(
  lm: readonly NailLandmark[],
  finger: number,
  smoothed: { tip: NailLandmark; dip: NailLandmark; pip: NailLandmark },
): FingerJointPoints {
  return {
    tip: smoothed.tip,
    dip: smoothed.dip,
    pip: smoothed.pip,
    mcp: lm[NAIL_MCPS[finger]],
  };
}

export { NAIL_TIPS, NAIL_DIPS, NAIL_PIPS };
