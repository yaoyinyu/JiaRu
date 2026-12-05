import { assembleArRefinementMask } from "./ar-seg-refinement-tiles.ts";
import type { ArRefinementTilePlan } from "./ar-seg-refinement-tiles.ts";

export const AR_EDGE_CONTEXT_CHANNELS = 8;
export const AR_EDGE_DISTANCE_CAP = 8;

/** Capped four-neighbour distance. Integer arithmetic is identical across runtimes. */
function distanceToClass(seed: Float32Array, width: number, height: number, target: 0 | 1): Uint8Array {
  const distance = new Uint8Array(seed.length);
  for (let i = 0; i < seed.length; i += 1) distance[i] = seed[i] === target ? 0 : AR_EDGE_DISTANCE_CAP;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (x > 0) distance[i] = Math.min(distance[i], distance[i - 1] + 1);
      if (y > 0) distance[i] = Math.min(distance[i], distance[i - width] + 1);
    }
  }
  for (let y = height - 1; y >= 0; y -= 1) {
    for (let x = width - 1; x >= 0; x -= 1) {
      const i = y * width + x;
      if (x + 1 < width) distance[i] = Math.min(distance[i], distance[i + 1] + 1);
      if (y + 1 < height) distance[i] = Math.min(distance[i], distance[i + width] + 1);
    }
  }
  return distance;
}

/**
 * RGB, RGB minus the same candidate's mean colour, binary seed, signed L1 distance / 8.
 * Consume a whole-ROI four-channel input from packArRefinementTile; references are never inputs.
 */
export function buildArEdgeContext(
  packed: Float32Array,
  width: number,
  height: number,
): Float32Array | null {
  if (!(packed instanceof Float32Array) || !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 726 || height > 726 ||
      packed.length !== width * height * 4) return null;
  const plane = width * height, seed = packed.subarray(3 * plane);
  let count = 0, red = 0, green = 0, blue = 0;
  for (let i = 0; i < plane; i += 1) {
    if ((seed[i] !== 0 && seed[i] !== 1) ||
        !Number.isFinite(packed[i]) || packed[i] < 0 || packed[i] > 1 ||
        !Number.isFinite(packed[plane + i]) || packed[plane + i] < 0 || packed[plane + i] > 1 ||
        !Number.isFinite(packed[2 * plane + i]) || packed[2 * plane + i] < 0 || packed[2 * plane + i] > 1) return null;
    if (seed[i]) {
      count += 1;
      red += packed[i]; green += packed[plane + i]; blue += packed[2 * plane + i];
    }
  }
  if (!count) return null;
  red /= count; green /= count; blue /= count;
  const toBackground = distanceToClass(seed, width, height, 0);
  const toForeground = distanceToClass(seed, width, height, 1);
  const features = new Float32Array(AR_EDGE_CONTEXT_CHANNELS * plane);
  features.set(packed.subarray(0, 3 * plane));
  features.set(seed, 6 * plane);
  for (let i = 0; i < plane; i += 1) {
    features[3 * plane + i] = packed[i] - red;
    features[4 * plane + i] = packed[plane + i] - green;
    features[5 * plane + i] = packed[2 * plane + i] - blue;
    features[7 * plane + i] = (seed[i] ? toBackground[i] : -toForeground[i]) / AR_EDGE_DISTANCE_CAP;
  }
  return features;
}

/** Reject a valid negative candidate; invalid/nonfinite outputs retain the error path. */
export function decodeArEdgeContext(
  plan: ArRefinementTilePlan,
  logits: Float32Array,
  presenceLogits: Float32Array,
): { data: Uint8Array; rejected: boolean } | null {
  if (!plan || plan.mode !== "roi" || !(presenceLogits instanceof Float32Array) ||
      presenceLogits.length !== 1 || !Number.isFinite(presenceLogits[0])) return null;
  const assembled = assembleArRefinementMask(plan, [logits]);
  if (!assembled) return null;
  if (presenceLogits[0] < 0) {
    assembled.data.fill(0);
    return { data: assembled.data, rejected: true };
  }
  return assembled;
}
