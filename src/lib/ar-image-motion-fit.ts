import type { ArImageMotionBounds, ArImageMotionRejection, ArImageMotionResult } from "./ar-image-motion.ts";

export interface ArImageMotionPoint { x: number; y: number; dx: number; dy: number }
type Fit = { x: number[]; y: number[] };

function solve3(matrix: number[][], vector: number[]): number[] | null {
  const rows = matrix.map((row, i) => [...row, vector[i]]);
  for (let column = 0; column < 3; column++) {
    let pivot = column;
    for (let row = column + 1; row < 3; row++) if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
    if (Math.abs(rows[pivot][column]) < 1e-10) return null;
    [rows[pivot], rows[column]] = [rows[column], rows[pivot]];
    const scale = rows[column][column];
    for (let k = column; k < 4; k++) rows[column][k] /= scale;
    for (let row = 0; row < 3; row++) if (row !== column) {
      const scale = rows[row][column];
      for (let k = column; k < 4; k++) rows[row][k] -= scale * rows[column][k];
    }
  }
  return rows.map(row => row[3]);
}

function design(point: { x: number; y: number }, bounds: ArImageMotionBounds): number[] {
  return [1, (point.x - bounds.x - bounds.width / 2) / bounds.width, (point.y - bounds.y - bounds.height / 2) / bounds.height];
}
function dot(a: number[], b: number[]): number { return a.reduce((sum, value, i) => sum + value * b[i], 0); }
function fit(points: readonly ArImageMotionPoint[], bounds: ArImageMotionBounds): Fit | null {
  const normal = Array.from({ length: 3 }, () => [0, 0, 0]), dx = [0, 0, 0], dy = [0, 0, 0];
  for (const p of points) {
    const z = design(p, bounds);
    for (let i = 0; i < 3; i++) {
      dx[i] += z[i] * p.dx; dy[i] += z[i] * p.dy;
      for (let j = 0; j < 3; j++) normal[i][j] += z[i] * z[j];
    }
  }
  const x = solve3(normal, dx), y = solve3(normal, dy);
  return x && y ? { x, y } : null;
}
function residual(p: ArImageMotionPoint, fitted: Fit, bounds: ArImageMotionBounds): number {
  const z = design(p, bounds);
  return Math.hypot(p.dx - dot(z, fitted.x), p.dy - dot(z, fitted.y));
}
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
}
function spatialSupport(points: readonly ArImageMotionPoint[], bounds: ArImageMotionBounds): boolean {
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  return Math.max(...xs) - Math.min(...xs) >= bounds.width * .35 && Math.max(...ys) - Math.min(...ys) >= bounds.height * .35;
}

/** 固定复杂度选择诊断；残差分布未经校准，不能解释为识别置信度。 */
export function selectImageMotion(features: number, matches: readonly ArImageMotionPoint[], bounds: ArImageMotionBounds): ArImageMotionResult {
  const rejected = (reason: ArImageMotionRejection): ArImageMotionResult => ({ accepted: false, reason, features, matches: matches.length });
  if (matches.length < 6 || matches.length < features * .6) return rejected("insufficient_unique_consistent_patches");
  const initial = fit(matches, bounds);
  let affine = false;
  if (initial) {
    const mx = matches.reduce((sum, p) => sum + p.dx, 0) / matches.length;
    const my = matches.reduce((sum, p) => sum + p.dy, 0) / matches.length;
    const translationSSE = matches.reduce((sum, p) => sum + (p.dx - mx) ** 2 + (p.dy - my) ** 2, 0);
    const affineSSE = matches.reduce((sum, p) => {
      const z = design(p, bounds);
      return sum + (p.dx - dot(z, initial.x)) ** 2 + (p.dy - dot(z, initial.y)) ** 2;
    }, 0);
    const n = matches.length, z = translationSSE <= 1e-12 ? 1 : Math.max(0, Math.min(1, affineSSE / translationSSE));
    const upperTail = translationSSE <= 1e-12 ? 1 : z ** (n - 3) * ((n - 2) - (n - 3) * z);
    affine = upperTail < .01;
  }
  if (!affine) {
    const dx = median(matches.map(p => p.dx)), dy = median(matches.map(p => p.dy));
    const inliers = matches.filter(p => Math.hypot(p.dx - dx, p.dy - dy) <= .5);
    if (inliers.length < 6 || inliers.length < matches.length * .8) return rejected("nontranslation_or_conflicting_motion");
    if (!spatialSupport(inliers, bounds)) return rejected("insufficient_spatial_support");
    return { accepted: true, a: 1, b: 0, c: 0, d: 1, e: median(inliers.map(p => p.dx)), f: median(inliers.map(p => p.dy)),
      features, matches: matches.length, inliers: inliers.length,
      maximumInlierResidual: Math.max(...inliers.map(p => Math.hypot(p.dx - dx, p.dy - dy))) };
  }
  // 支持仿射却不稳定时直接拒绝，不能回退平移掩盖变形。
  let fitted = initial!;
  let inliers = matches.filter(p => residual(p, fitted, bounds) <= .5);
  if (inliers.length < 6 || inliers.length < matches.length * .8) return rejected("nonaffine_or_conflicting_motion");
  const refined = fit(inliers, bounds);
  if (!refined) return rejected("singular_spatial_support");
  fitted = refined;
  inliers = matches.filter(p => residual(p, fitted, bounds) <= .5);
  if (inliers.length < 6 || inliers.length < matches.length * .8) return rejected("nonaffine_or_conflicting_motion");
  if (!spatialSupport(inliers, bounds)) return rejected("insufficient_spatial_support");
  const a = 1 + fitted.x[1] / bounds.width, c = fitted.x[2] / bounds.height;
  const b = fitted.y[1] / bounds.width, d = 1 + fitted.y[2] / bounds.height;
  const determinant = a * d - b * c, trace = a * a + b * b + c * c + d * d;
  const delta = Math.sqrt(Math.max(0, trace * trace - 4 * determinant * determinant));
  const minimumScale = Math.sqrt((trace - delta) / 2), maximumScale = Math.sqrt((trace + delta) / 2);
  if (![a, b, c, d, determinant, minimumScale, maximumScale].every(Number.isFinite) || determinant <= 0 || minimumScale < .5 || maximumScale > 2) return rejected("unsupported_affine_scale");
  const corners = [{ x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.width, y: bounds.y },
    { x: bounds.x, y: bounds.y + bounds.height }, { x: bounds.x + bounds.width, y: bounds.y + bounds.height }];
  let maximumLeaveOneOutCornerChangePx = 0;
  for (let i = 0; i < inliers.length; i++) {
    const alternate = fit(inliers.filter((_, index) => index !== i), bounds);
    if (!alternate) return rejected("unstable_affine_fit");
    for (const corner of corners) {
      const z = design(corner, bounds);
      maximumLeaveOneOutCornerChangePx = Math.max(maximumLeaveOneOutCornerChangePx,
        Math.hypot(dot(z, fitted.x) - dot(z, alternate.x), dot(z, fitted.y) - dot(z, alternate.y)));
    }
  }
  if (maximumLeaveOneOutCornerChangePx > .25) return rejected("unstable_affine_fit");
  const cx = bounds.x + bounds.width / 2, cy = bounds.y + bounds.height / 2;
  return { accepted: true, a, b, c, d, e: fitted.x[0] - fitted.x[1] * cx / bounds.width - fitted.x[2] * cy / bounds.height,
    f: fitted.y[0] - fitted.y[1] * cx / bounds.width - fitted.y[2] * cy / bounds.height, features, matches: matches.length,
    inliers: inliers.length, maximumInlierResidual: Math.max(...inliers.map(p => residual(p, fitted, bounds))), maximumLeaveOneOutCornerChangePx };
}
