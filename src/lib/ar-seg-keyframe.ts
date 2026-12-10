import type { NailCoarseInstance } from "./nail-texture-recognition/stage-a-coarse.ts";
import { hasUsableArSegMask, type ArSegMask } from "./ar-seg-mask.ts";
import { NAIL_LENGTH_RATIOS, NAIL_WIDTH_RATIOS, resolveNailDistalProjection, type NailLandmark } from "./nail-geometry.ts";
import { arSegMasksOverlap } from "./ar-seg-mask-overlap.ts";

export {
  getArSegEvidenceRejectionReason,
  hasUsableArSegMask,
  isArSegEvidenceCurrent,
} from "./ar-seg-mask.ts";
export type { ArSegFrameIdentity, ArSegMask } from "./ar-seg-mask.ts";

/** 逐指分割命中滞回状态：hit 为当前是否计入融合，streak 为剩余保持帧数。 */
export interface SegFingerHit {
  hit: boolean;
  streak: number;
}

export interface TipPoint {
  x: number;
  y: number;
}

/** 实例中心落在指尖半径内，或指尖落在实例外扩盒内，视为该指命中。 */
export function instanceMatchesTip(
  instance: NailCoarseInstance,
  tip: TipPoint,
  radius: number,
): boolean {
  const dx = instance.cx - tip.x;
  const dy = instance.cy - tip.y;
  if (dx * dx + dy * dy <= radius * radius) return true;
  const halfW = instance.w / 2 + radius;
  const halfH = instance.h / 2 + radius;
  return Math.abs(dx) <= halfW && Math.abs(dy) <= halfH;
}

/** @deprecated 仅保留历史工程兼容；自动贴图须使用有遮罩的逐手逐指关联。 */
export function assignSegSlots<T extends { cx: number; score: number }>(
  instances: readonly T[],
  minScore = 0.35,
  slots = 5,
): { slot: number; instance: T }[] {
  return instances
    .filter(i => i.score >= minScore)
    .slice()
    .sort((a, b) => a.cx - b.cx)
    .slice(0, slots)
    .map((instance, slot) => ({ slot, instance }));
}

/**
 * 关键帧调度：距上次关键帧 ≥ intervalMs 且当前无在途请求时才调度，
 * intervalMs 为 0 时按实际新视频帧接续；单请求在途避免分割排队。
 */
export function shouldScheduleKeyframe(
  nowMs: number,
  lastKeyframeMs: number,
  intervalMs: number,
  busy: boolean,
): boolean {
  return !busy && nowMs - lastKeyframeMs >= intervalMs;
}

/**
 * @deprecated 仅保留历史工程兼容；生产正证据使用源帧时效与排他关联。
 * 实例→手指关联 + 滞回：命中即置 hit 并重置 streak=holdFrames；未命中 streak 递减，
 * streak>0 期间保持 hit，避免稀疏关键帧证据造成逐帧闪烁。
 */
export function updateSegHits(
  prev: Readonly<Record<number, SegFingerHit>>,
  tips: Readonly<Record<number, TipPoint>>,
  instances: readonly NailCoarseInstance[],
  radius: number,
  holdFrames: number,
): Record<number, SegFingerHit> {
  const next: Record<number, SegFingerHit> = {};
  for (const key of Object.keys(tips)) {
    const finger = Number(key);
    const tip = tips[finger];
    const matched = instances.some(inst => instanceMatchesTip(inst, tip, radius));
    const prevStreak = prev[finger]?.streak ?? 0;
    const streak = matched ? holdFrames : Math.max(0, prevStreak - 1);
    next[finger] = { hit: matched || streak > 0, streak };
  }
  return next;
}

export interface ArSegFingerTarget {
  bindingId: string;
  fingerId: number;
  tip: TipPoint;
  /** Joint immediately before the actual fingertip, in normalized source coordinates. */
  base: TipPoint;
  /** Same-source prepared pose: explicitly back-facing nails do not claim masks. */
  backFacing?: boolean;
  /** Optional SDK TIP.z − DIP.z; z uses the original source width as its unit. */
  distalDepth?: number;
  /** Same-source distal depth and middle-segment direction, in source pixels. */
  foreshortened?: ArSegForeshortenedHint;
}

export interface ArSegForeshortenedHint {
  direction: TipPoint;
  distalLength: number;
  /** Painter's 4px decision mapped into source pixels; omitted means 4 source pixels. */
  minimumLength?: number;
}

/** Depth resolves a short 2D distal segment; the middle segment only supplies direction. */
export function buildArSegForeshortenedHint(
  joints: { tip: NailLandmark; dip: NailLandmark; pip: NailLandmark },
  scale: { x: number; y: number; z: number },
): ArSegForeshortenedHint | undefined {
  if (![scale.x, scale.y, scale.z].every(value => Number.isFinite(value) && value > 0) ||
    ![joints.tip, joints.dip, joints.pip].every(point => Number.isFinite(point.x) &&
      Number.isFinite(point.y) && Number.isFinite(point.z ?? 0))) return undefined;
  const projection = resolveNailDistalProjection(joints.tip, joints.dip, joints.pip, scale.x, scale.y, scale.z);
  if (!projection || projection.distalLength >= 4) return undefined;
  return {
    direction: { x: projection.directionX / projection.directionLength, y: projection.directionY / projection.directionLength },
    distalLength: projection.distal3d,
  };
}

/** Shared short-axis interpretation for ownership and subsequent mask movement. */
export function getArSegForeshortenedProjection(
  hint: ArSegForeshortenedHint,
  projectedLength: number,
  sourceWidth: number,
  sourceHeight: number,
): { dx: number; dy: number; length: number; physicalLength: number } | null {
  const minimumLength = hint.minimumLength ?? 4;
  if (!Number.isFinite(minimumLength) || minimumLength <= 0 ||
    !Number.isFinite(projectedLength) || projectedLength < 0 || projectedLength >= minimumLength ||
    !finitePoint(hint.direction) || !Number.isFinite(hint.distalLength) ||
    hint.distalLength < minimumLength || hint.distalLength > Math.hypot(sourceWidth, sourceHeight) ||
    Math.abs(Math.hypot(hint.direction.x, hint.direction.y) - 1) > 1e-6) return null;
  const length = Math.max(projectedLength, hint.distalLength * 0.24);
  if (!Number.isFinite(length) || length <= 0 || length * length === 0) return null;
  return { dx: hint.direction.x * length, dy: hint.direction.y * length, length, physicalLength: hint.distalLength };
}

export interface ArSegFingerAssignment {
  bindingId: string;
  fingerId: number;
  instanceIndex: number;
  instance: NailCoarseInstance;
}

export interface ArSegAssociationOptions {
  sourceWidth: number;
  sourceHeight: number;
  minScore?: number;
  maxTipDistanceRatio?: number;
  ambiguityMargin?: number;
}

export const AR_SEG_MIN_SCORE = 0.35;
const MAX_NAIL_CENTER_LATERAL_RATIO = 0.65;

function finitePoint(point: TipPoint | undefined): point is TipPoint {
  return !!point && Number.isFinite(point.x) && Number.isFinite(point.y) &&
    Math.abs(point.x) <= 10_000 && Math.abs(point.y) <= 10_000;
}

/** Actual TIPs are 4/8/12/16/20, including the thumb. Repeated binding IDs are rejected. */
export function buildArSegFingerTargets(hands: readonly {
  bindingId: string;
  landmarks: readonly NailLandmark[];
}[], options: { physicalDistalWidth?: boolean } = {}): ArSegFingerTarget[] {
  if (!Array.isArray(hands) || hands.length > 2) return [];
  const bindingCounts = new Map<string, number>();
  hands.forEach(hand => bindingCounts.set(hand.bindingId, (bindingCounts.get(hand.bindingId) ?? 0) + 1));
  return hands.flatMap(hand => {
    if (typeof hand.bindingId !== "string" || !hand.bindingId || bindingCounts.get(hand.bindingId) !== 1 ||
        !Array.isArray(hand.landmarks) || hand.landmarks.length !== 21 ||
        !hand.landmarks.every(finitePoint)) return [];
    return [4, 8, 12, 16, 20].map((tipIndex, fingerId) => ({
      bindingId: hand.bindingId,
      fingerId,
      tip: { x: hand.landmarks[tipIndex].x, y: hand.landmarks[tipIndex].y },
      base: { x: hand.landmarks[tipIndex - 1].x, y: hand.landmarks[tipIndex - 1].y },
      ...(options.physicalDistalWidth && hand.landmarks[tipIndex].z !== undefined &&
        hand.landmarks[tipIndex - 1].z !== undefined ? {
          distalDepth: hand.landmarks[tipIndex].z! - hand.landmarks[tipIndex - 1].z!,
        } : {}),
    }));
  });
}

interface MaskGeometry {
  mask: ArSegMask;
  cx: number;
  cy: number;
}

function maskGeometry(mask: ArSegMask): MaskGeometry {
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  // A shared finite denominator keeps weights proportional to visible area,
  // including extreme finite scales whose full-cell area would overflow.
  const cellArea = Math.min(mask.scaleX, mask.sourceWidth) * Math.min(mask.scaleY, mask.sourceHeight);
  for (let index = 0; index < mask.data.length; index += 1) {
    if (!mask.data[index]) continue;
    const column = index % mask.width;
    const row = Math.floor(index / mask.width);
    const left = Math.max(0, mask.originX + column * mask.scaleX);
    const right = Math.min(mask.sourceWidth, mask.originX + (column + 1) * mask.scaleX);
    const top = Math.max(0, mask.originY + row * mask.scaleY);
    const bottom = Math.min(mask.sourceHeight, mask.originY + (row + 1) * mask.scaleY);
    if (left >= right || top >= bottom) continue;
    const centerX = mask.originX + (column + 0.5) * mask.scaleX;
    const centerY = mask.originY + (row + 0.5) * mask.scaleY;
    const complete = mask.originX + column * mask.scaleX >= 0 &&
      mask.originX + (column + 1) * mask.scaleX <= mask.sourceWidth &&
      mask.originY + row * mask.scaleY >= 0 &&
      mask.originY + (row + 1) * mask.scaleY <= mask.sourceHeight;
    // Full cells retain their original center and weight exactly; clipped cells
    // contribute only the area actually visible in the source image.
    const weight = complete ? 1 : (right - left) * (bottom - top) / cellArea;
    sumX += (complete ? centerX : (left + right) / 2) * weight;
    sumY += (complete ? centerY : (top + bottom) / 2) * weight;
    count += weight;
  }
  return { mask, cx: sumX / count, cy: sumY / count };
}

function fingerMaskCost(
  target: ArSegFingerTarget,
  geometry: MaskGeometry,
  instance: NailCoarseInstance,
  options: ArSegAssociationOptions,
): number {
  const tx = target.tip.x * options.sourceWidth;
  const ty = target.tip.y * options.sourceHeight;
  let bx = target.base.x * options.sourceWidth;
  let by = target.base.y * options.sourceHeight;
  let dx = tx - bx;
  let dy = ty - by;
  let length = Math.hypot(dx, dy);
  let physicalLength = length;
  if (target.distalDepth !== undefined) {
    if (!Number.isFinite(target.distalDepth)) return 1;
    physicalLength = Math.hypot(length, target.distalDepth * options.sourceWidth);
    if (physicalLength > Math.hypot(options.sourceWidth, options.sourceHeight)) return 1;
  }
  let foreshortened = false;
  const minimumLength = target.foreshortened?.minimumLength ?? 4;
  if (target.foreshortened && (!Number.isFinite(minimumLength) || minimumLength <= 0 || length < minimumLength)) {
    const axis = getArSegForeshortenedProjection(target.foreshortened, length, options.sourceWidth, options.sourceHeight);
    if (!axis) return 1;
    physicalLength = axis.physicalLength;
    // Keep the same minimum longitudinal projection as the painter. Physical
    // size only restores nail width; proximity remains tied to the projected axis.
    length = axis.length;
    dx = axis.dx;
    dy = axis.dy;
    bx = tx - dx;
    by = ty - dy;
    foreshortened = true;
  }
  if (length < 1 && !foreshortened) return 1;
  const projection = ((geometry.cx - bx) * dx + (geometry.cy - by) * dy) / (length * length);
  // Permit long extensions past TIP, while excluding candidates behind the distal joint.
  if (projection < -0.3 || projection > 3) return 1;
  const radius = Math.min(
    (options.maxTipDistanceRatio ?? 0.06) * Math.max(options.sourceWidth, options.sourceHeight),
    Math.max(4, length * 0.9),
  );
  const expectedX = tx - dx * 0.25;
  const expectedY = ty - dy * 0.25;
  let nearest = Infinity;
  let minAcross = Infinity;
  let maxAcross = -Infinity;
  const { mask } = geometry;
  for (let index = 0; index < mask.data.length; index += 1) {
    if (!mask.data[index]) continue;
    const column = index % mask.width;
    const row = Math.floor(index / mask.width);
    const left = Math.max(0, mask.originX + column * mask.scaleX);
    const right = Math.min(mask.sourceWidth, mask.originX + (column + 1) * mask.scaleX);
    const top = Math.max(0, mask.originY + row * mask.scaleY);
    const bottom = Math.min(mask.sourceHeight, mask.originY + (row + 1) * mask.scaleY);
    if (left >= right || top >= bottom) continue;
    const completeX = mask.originX + column * mask.scaleX >= 0 &&
      mask.originX + (column + 1) * mask.scaleX <= mask.sourceWidth;
    const completeY = mask.originY + row * mask.scaleY >= 0 &&
      mask.originY + (row + 1) * mask.scaleY <= mask.sourceHeight;
    const x = completeX ? mask.originX + (column + 0.5) * mask.scaleX : (left + right) / 2;
    const y = completeY ? mask.originY + (row + 0.5) * mask.scaleY : (top + bottom) / 2;
    const across = (-(x - bx) * dy + (y - by) * dx) / length;
    minAcross = Math.min(minAcross, across);
    maxAcross = Math.max(maxAcross, across);
    nearest = Math.min(nearest, Math.hypot(x - expectedX, y - expectedY));
  }
  if (nearest > radius) return 1;
  // A fingertip-near skin mask may span the whole finger or palm. Keep masks
  // within a generous nail-width envelope before they can become paint evidence.
  const maxNailWidth = physicalLength * (NAIL_WIDTH_RATIOS[target.fingerId] / NAIL_LENGTH_RATIOS[target.fingerId]) * 1.05 +
    Math.max(mask.scaleX, mask.scaleY) * 0.5;
  const centerAcross = Math.abs((-(geometry.cx - bx) * dy + (geometry.cy - by) * dx) / length);
  const maxCenterAcross = maxNailWidth * MAX_NAIL_CENTER_LATERAL_RATIO +
    Math.hypot(mask.scaleX, mask.scaleY) * 0.5;
  if (centerAcross > maxCenterAcross) return 1;
  if (maxAcross - minAcross > maxNailWidth) return 1;
  const centroidDistance = Math.hypot(geometry.cx - expectedX, geometry.cy - expectedY);
  return nearest / radius * 0.55 + centroidDistance / (radius + length) * 0.35 + (1 - instance.score) * 0.1;
}

/** Rectangular Hungarian assignment with one dummy/unmatched column per target. */
function solveFingerAssignment(costs: readonly number[][], instanceCount: number, forbidden?: [number, number]) {
  const rows = costs.length;
  const columns = instanceCount + rows;
  const rowPotentials = new Array<number>(rows + 1).fill(0);
  const columnPotentials = new Array<number>(columns + 1).fill(0);
  const rowAtColumn = new Array<number>(columns + 1).fill(0);
  const previousColumn = new Array<number>(columns + 1).fill(0);
  const costAt = (row: number, column: number) =>
    forbidden?.[0] === row && forbidden[1] === column ? 1_000_000 :
      column < instanceCount ? costs[row][column] : 1;
  for (let row = 1; row <= rows; row += 1) {
    rowAtColumn[0] = row;
    let currentColumn = 0;
    const minimum = new Array<number>(columns + 1).fill(Infinity);
    const used = new Array<boolean>(columns + 1).fill(false);
    do {
      used[currentColumn] = true;
      const currentRow = rowAtColumn[currentColumn];
      let delta = Infinity;
      let nextColumn = 0;
      for (let column = 1; column <= columns; column += 1) {
        if (used[column]) continue;
        const cost = costAt(currentRow - 1, column - 1) - rowPotentials[currentRow] - columnPotentials[column];
        if (cost < minimum[column]) {
          minimum[column] = cost;
          previousColumn[column] = currentColumn;
        }
        if (minimum[column] < delta) {
          delta = minimum[column];
          nextColumn = column;
        }
      }
      for (let column = 0; column <= columns; column += 1) {
        if (used[column]) {
          rowPotentials[rowAtColumn[column]] += delta;
          columnPotentials[column] -= delta;
        } else minimum[column] -= delta;
      }
      currentColumn = nextColumn;
    } while (rowAtColumn[currentColumn] !== 0);
    do {
      const nextColumn = previousColumn[currentColumn];
      rowAtColumn[currentColumn] = rowAtColumn[nextColumn];
      currentColumn = nextColumn;
    } while (currentColumn !== 0);
  }
  const assignment = new Array<number | null>(rows).fill(null);
  for (let column = 1; column <= instanceCount; column += 1) {
    const row = rowAtColumn[column] - 1;
    if (row >= 0 && costAt(row, column - 1) < 1) assignment[row] = column - 1;
  }
  return {
    assignment,
    cost: assignment.reduce<number>((sum, instanceIndex, row) =>
      sum + (instanceIndex === null ? 1 : costAt(row, instanceIndex)), 0),
  };
}

/**
 * Uses actual foreground pixels and distal-finger positions in source pixels.
 * Every instance and (bindingId, fingerId) receives at most one assignment.
 * Near-equal global alternatives are withheld, preserving uncertain ownership.
 * Evidence time/session admission must succeed before this geometric association.
 */
export function assignArSegInstancesToFingers(
  targets: readonly ArSegFingerTarget[],
  instances: readonly NailCoarseInstance[],
  options: ArSegAssociationOptions,
): ArSegFingerAssignment[] {
  const minScore = options.minScore ?? AR_SEG_MIN_SCORE;
  const radius = options.maxTipDistanceRatio ?? 0.06;
  const ambiguityMargin = options.ambiguityMargin ?? 0.05;
  if (!Array.isArray(targets) || !Array.isArray(instances) || targets.length > 10 || instances.length > 20 ||
      !Number.isSafeInteger(options.sourceWidth) || !Number.isSafeInteger(options.sourceHeight) ||
      options.sourceWidth <= 0 || options.sourceHeight <= 0 ||
      options.sourceWidth > 16_384 || options.sourceHeight > 16_384 ||
      !Number.isFinite(minScore) || minScore < 0 || minScore > 1 ||
      !Number.isFinite(radius) || radius <= 0 || radius > 0.25 ||
      !Number.isFinite(ambiguityMargin) || ambiguityMargin < 0 || ambiguityMargin >= 1) return [];
  const keys = targets.map(target => JSON.stringify([target.bindingId, target.fingerId]));
  const validTargets = targets.map((target, index) => ({ target, index })).filter(({ target, index }) =>
    typeof target.bindingId === "string" && target.bindingId.length > 0 &&
    Number.isInteger(target.fingerId) && target.fingerId >= 0 && target.fingerId < 5 &&
    finitePoint(target.tip) && finitePoint(target.base) && keys.indexOf(keys[index]) === keys.lastIndexOf(keys[index]) &&
    target.backFacing !== true,
  );
  const validInstances = instances.map((instance, index) => ({ instance, index })).filter(({ instance }) =>
    !!instance && [instance.cx, instance.cy, instance.w, instance.h, instance.angle, instance.score].every(Number.isFinite) &&
    instance.w > 0 && instance.h > 0 && instance.score >= minScore && instance.score <= 1 &&
    hasUsableArSegMask(instance.mask, options.sourceWidth, options.sourceHeight),
  );
  if (!validTargets.length || !validInstances.length) return [];
  const geometries = validInstances.map(({ instance }) => maskGeometry(instance.mask!));
  const costs = validTargets.map(({ target }) => validInstances.map(({ instance }, index) =>
    Math.min(1, fingerMaskCost(target, geometries[index], instance, options)),
  ));
  const best = solveFingerAssignment(costs, validInstances.length);
  const ambiguous = new Set<number>();
  best.assignment.forEach((instanceIndex, targetIndex) => {
    if (instanceIndex === null) return;
    const alternative = solveFingerAssignment(costs, validInstances.length, [targetIndex, instanceIndex]);
    if (alternative.cost - best.cost <= ambiguityMargin + 1e-9) {
      alternative.assignment.forEach((candidate, index) => {
        if (candidate !== best.assignment[index]) ambiguous.add(index);
      });
    }
  });
  // Exclusive finger identities do not make overlapping pixel evidence exclusive.
  // Withhold every assigned target sharing visible source pixels; unrelated nails
  // retain their assignment. Releasing one side must not silently pick a depth.
  const conflicts = new Set<number>();
  for (let left = 0; left < best.assignment.length; left++) {
    const leftInstance = best.assignment[left];
    if (leftInstance === null || ambiguous.has(left)) continue;
    for (let right = left + 1; right < best.assignment.length; right++) {
      const rightInstance = best.assignment[right];
      if (rightInstance === null || ambiguous.has(right)) continue;
      if (arSegMasksOverlap(validInstances[leftInstance].instance.mask!, validInstances[rightInstance].instance.mask!)) {
        conflicts.add(left);
        conflicts.add(right);
      }
    }
  }
  return best.assignment.flatMap((instanceIndex, targetIndex) => {
    if (instanceIndex === null || ambiguous.has(targetIndex) || conflicts.has(targetIndex)) return [];
    const { target } = validTargets[targetIndex];
    const { instance, index } = validInstances[instanceIndex];
    return [{ bindingId: target.bindingId, fingerId: target.fingerId, instanceIndex: index, instance }];
  });
}
