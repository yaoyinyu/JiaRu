import { getArSegForeshortenedProjection, type ArSegFingerTarget } from "./ar-seg-keyframe.ts";
import { hasUsableArSegMask, type ArSegMask } from "./ar-seg-mask.ts";

/** Canvas transform: x' = a*x + c*y + e; y' = b*x + d*y + f. */
export interface ArSegMaskProjection {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export interface ArSegProjectionOptions {
  sourceWidth: number;
  sourceHeight: number;
  minScale?: number;
  maxScale?: number;
  maxRotationDegrees?: number;
  maxTipDisplacementRatio?: number;
}

export interface ArSegMaskRunRectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

function validTarget(target: ArSegFingerTarget): boolean {
  return !!target && typeof target.bindingId === "string" && target.bindingId.length > 0 &&
    Number.isInteger(target.fingerId) && target.fingerId >= 0 && target.fingerId < 5 &&
    !!target.tip && !!target.base &&
    [target.tip.x, target.tip.y, target.base.x, target.base.y].every(value =>
      Number.isFinite(value) && Math.abs(value) <= 10_000,
    );
}

/**
 * Conservative similarity transform from the original segmentation frame to a
 * currently observed distal finger. Both targets use the same source dimensions.
 * Guards default to scale 0.75..1.33, rotation <=25 degrees, and TIP displacement
 * <=0.75 of the original distal-segment length. These are engineering guards.
 *
 * This transforms only the clipping evidence; retain full-nail UVs and the original
 * evidence identity/time. Caller must independently enforce the source-frame age.
 */
export function getArSegMaskProjection(
  sourceTarget: ArSegFingerTarget,
  currentTarget: ArSegFingerTarget,
  options: ArSegProjectionOptions,
): ArSegMaskProjection | null {
  const minScale = options.minScale ?? 0.75;
  const maxScale = options.maxScale ?? 1.33;
  const maxRotationDegrees = options.maxRotationDegrees ?? 25;
  const maxTipDisplacementRatio = options.maxTipDisplacementRatio ?? 0.75;
  if (!validTarget(sourceTarget) || !validTarget(currentTarget) ||
      sourceTarget.bindingId !== currentTarget.bindingId || sourceTarget.fingerId !== currentTarget.fingerId ||
      !Number.isSafeInteger(options.sourceWidth) || !Number.isSafeInteger(options.sourceHeight) ||
      options.sourceWidth <= 0 || options.sourceHeight <= 0 ||
      options.sourceWidth > 16_384 || options.sourceHeight > 16_384 ||
      ![minScale, maxScale, maxRotationDegrees, maxTipDisplacementRatio].every(Number.isFinite) ||
      minScale <= 0 || maxScale < minScale || maxRotationDegrees < 0 || maxRotationDegrees > 180 ||
      maxTipDisplacementRatio < 0 || maxTipDisplacementRatio > 2) return null;
  const sourceTipX = sourceTarget.tip.x * options.sourceWidth;
  const sourceTipY = sourceTarget.tip.y * options.sourceHeight;
  const currentTipX = currentTarget.tip.x * options.sourceWidth;
  const currentTipY = currentTarget.tip.y * options.sourceHeight;
  let sourceDx = (sourceTarget.tip.x - sourceTarget.base.x) * options.sourceWidth;
  let sourceDy = (sourceTarget.tip.y - sourceTarget.base.y) * options.sourceHeight;
  let currentDx = (currentTarget.tip.x - currentTarget.base.x) * options.sourceWidth;
  let currentDy = (currentTarget.tip.y - currentTarget.base.y) * options.sourceHeight;
  let sourceLength = Math.hypot(sourceDx, sourceDy);
  let currentLength = Math.hypot(currentDx, currentDy);
  let sourceForeshortened = false;
  let currentForeshortened = false;
  const sourceMinimum = sourceTarget.foreshortened?.minimumLength ?? 4;
  const currentMinimum = currentTarget.foreshortened?.minimumLength ?? 4;
  if (sourceTarget.foreshortened && (!Number.isFinite(sourceMinimum) || sourceMinimum <= 0 || sourceLength < sourceMinimum)) {
    const axis = getArSegForeshortenedProjection(sourceTarget.foreshortened, sourceLength, options.sourceWidth, options.sourceHeight);
    if (!axis) return null;
    sourceDx = axis.dx; sourceDy = axis.dy; sourceLength = axis.length;
    sourceForeshortened = true;
  }
  if (currentTarget.foreshortened && (!Number.isFinite(currentMinimum) || currentMinimum <= 0 || currentLength < currentMinimum)) {
    const axis = getArSegForeshortenedProjection(currentTarget.foreshortened, currentLength, options.sourceWidth, options.sourceHeight);
    if (!axis) return null;
    currentDx = axis.dx; currentDy = axis.dy; currentLength = axis.length;
    currentForeshortened = true;
  }
  if ((sourceLength < 1 && !sourceForeshortened) || (currentLength < 1 && !currentForeshortened)) return null;
  const scale = currentLength / sourceLength;
  const a = (sourceDx * currentDx + sourceDy * currentDy) / (sourceLength * sourceLength);
  const b = (sourceDx * currentDy - sourceDy * currentDx) / (sourceLength * sourceLength);
  const rotation = Math.abs(Math.atan2(b, a));
  const tipDisplacement = Math.hypot(currentTipX - sourceTipX, currentTipY - sourceTipY);
  if (scale < minScale - 1e-12 || scale > maxScale + 1e-12 ||
      rotation > maxRotationDegrees * Math.PI / 180 + 1e-12 ||
      tipDisplacement > sourceLength * maxTipDisplacementRatio + 1e-9) return null;
  const projection = {
    a,
    b,
    c: -b,
    d: a,
    e: currentTipX - a * sourceTipX + b * sourceTipY,
    f: currentTipY - b * sourceTipX - a * sourceTipY,
  };
  return Object.values(projection).every(Number.isFinite) ? projection : null;
}

/**
 * Real nonzero horizontal pixel runs, mapped to source-pixel rectangles for Path2D.
 * These rectangles clip the existing complete-nail rendering; they never redefine
 * its texture UVs. Excessive path complexity fails closed rather than truncating.
 */
export function getArSegMaskRunRectangles(
  mask: ArSegMask | undefined,
  maxRectangles = 16_384,
): ArSegMaskRunRectangle[] {
  if (!hasUsableArSegMask(mask) || !Number.isSafeInteger(maxRectangles) ||
      maxRectangles <= 0 || maxRectangles > 65_536) return [];
  const rectangles: ArSegMaskRunRectangle[] = [];
  for (let row = 0; row < mask.height; row += 1) {
    const y = Math.max(0, mask.originY + row * mask.scaleY);
    const bottom = Math.min(mask.sourceHeight, mask.originY + (row + 1) * mask.scaleY);
    if (bottom <= y) continue;
    let column = 0;
    while (column < mask.width) {
      if (!mask.data[row * mask.width + column]) { column += 1; continue; }
      const start = column;
      while (column < mask.width && mask.data[row * mask.width + column]) column += 1;
      const x = Math.max(0, mask.originX + start * mask.scaleX);
      const right = Math.min(mask.sourceWidth, mask.originX + column * mask.scaleX);
      if (right <= x) continue;
      if (rectangles.length >= maxRectangles) return [];
      rectangles.push({ x, y, width: right - x, height: bottom - y });
    }
  }
  return rectangles;
}
