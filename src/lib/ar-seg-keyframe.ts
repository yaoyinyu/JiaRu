import type { NailCoarseInstance } from "./nail-texture-recognition/stage-a-coarse.ts";
import { hasUsableArSegMask, type ArSegMask } from "./ar-seg-mask.ts";
import { NAIL_LENGTH_RATIOS, NAIL_WIDTH_RATIOS } from "./nail-geometry.ts";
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
  landmarks: readonly TipPoint[];
}[]): ArSegFingerTarget[] {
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
  for (let index = 0; index < mask.data.length; index += 1) {
    if (!mask.data[index]) continue;
    const x = mask.originX + (index % mask.width + 0.5) * mask.scaleX;
    const y = mask.originY + (Math.floor(index / mask.width) + 0.5) * mask.scaleY;
    if (x < 0 || x >= mask.sourceWidth || y < 0 || y >= mask.sourceHeight) continue;
    sumX += x;
    sumY += y;
    count += 1;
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
  const bx = target.base.x * options.sourceWidth;
  const by = target.base.y * options.sourceHeight;
  const dx = tx - bx;
  const dy = ty - by;
  const length = Math.hypot(dx, dy);
  if (length < 1) return 1;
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
    const x = mask.originX + (index % mask.width + 0.5) * mask.scaleX;
    const y = mask.originY + (Math.floor(index / mask.width) + 0.5) * mask.scaleY;
    if (x < 0 || x >= mask.sourceWidth || y < 0 || y >= mask.sourceHeight) continue;
    const across = (-(x - bx) * dy + (y - by) * dx) / length;
    minAcross = Math.min(minAcross, across);
    maxAcross = Math.max(maxAcross, across);
    nearest = Math.min(nearest, Math.hypot(x - expectedX, y - expectedY));
  }
  if (nearest > radius) return 1;
  // A fingertip-near skin mask may span the whole finger or palm. Keep masks
  // within a generous nail-width envelope before they can become paint evidence.
  const maxNailWidth = length * (NAIL_WIDTH_RATIOS[target.fingerId] / NAIL_LENGTH_RATIOS[target.fingerId]) * 1.05 +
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
    finitePoint(target.tip) && finitePoint(target.base) && keys.indexOf(keys[index]) === keys.lastIndexOf(keys[index]),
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
