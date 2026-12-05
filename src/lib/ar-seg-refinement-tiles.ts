/** Pixel-preserving inputs for the isolated edge-refinement candidate. */
export const AR_REFINEMENT_TILE_CORE = 64;
export const AR_REFINEMENT_TILE_HALO = 3;
export const AR_REFINEMENT_TILE_SIDE = 70;
export const AR_REFINEMENT_MAX_TILES = 64;
export const AR_REFINEMENT_FRAME_PIXEL_BUDGET = 64 * AR_REFINEMENT_TILE_SIDE ** 2;

export interface ArRefinementSeed {
  candidateId: string;
  width: number;
  height: number;
  data: Uint8Array;
}

export interface ArRefinementTile {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ArRefinementTilePlan {
  readonly mode: "tiled" | "roi";
  readonly candidateId: string;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly roi: Readonly<{ x: number; y: number; width: number; height: number }>;
  readonly tiles: readonly Readonly<ArRefinementTile>[];
}

const seeds = new WeakMap<ArRefinementTilePlan, Uint8Array>();
const seedCenters = new WeakMap<ArRefinementTilePlan, Readonly<{ x: number; y: number }>>();
const normalizedBytes = Float32Array.from({ length: 256 }, (_, value) => value / 255);

export interface ArRefinementCoordinates {
  mode: "relative" | "zero";
  /** Frozen ROI side in source pixels, shared by every tile of this candidate. */
  normalizationSide: number;
}

export function getArRefinementTileInputSize(tile: Readonly<ArRefinementTile>) {
  return { width: tile.width + 2 * AR_REFINEMENT_TILE_HALO,
    height: tile.height + 2 * AR_REFINEMENT_TILE_HALO };
}

function validSeed(seed: ArRefinementSeed): boolean {
  return !!seed && typeof seed.candidateId === "string" && seed.candidateId.length > 0 &&
    seed.candidateId.length <= 256 && Number.isSafeInteger(seed.width) && seed.width > 0 &&
    seed.width <= 720 && Number.isSafeInteger(seed.height) && seed.height > 0 && seed.height <= 720 &&
    seed.data instanceof Uint8Array && seed.data.length === seed.width * seed.height;
}

/** The ROI depends solely on this candidate's coarse pixels, never on its reference mask. */
function planRefinement(seed: ArRefinementSeed, mode: "tiled" | "roi"): ArRefinementTilePlan | null {
  if (!validSeed(seed)) return null;
  let left = seed.width, top = seed.height, right = 0, bottom = 0;
  let count = 0, sumX = 0, sumY = 0;
  for (let i = 0; i < seed.data.length; i += 1) {
    const value = seed.data[i];
    if (value === 0) continue;
    if (value !== 1) return null;
    const x = i % seed.width, y = Math.floor(i / seed.width);
    count += 1; sumX += x; sumY += y;
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
  }
  if (right <= left || bottom <= top) return null;
  const margin = Math.max(12, Math.ceil(Math.max(right - left, bottom - top) / 4));
  left = Math.max(0, left - margin); top = Math.max(0, top - margin);
  right = Math.min(seed.width, right + margin); bottom = Math.min(seed.height, bottom + margin);
  const tiles: ArRefinementTile[] = [];
  if (mode === "roi") {
    tiles.push({ x: left, y: top, width: right - left, height: bottom - top });
  } else {
    for (let y = top; y < bottom; y += AR_REFINEMENT_TILE_CORE) {
      for (let x = left; x < right; x += AR_REFINEMENT_TILE_CORE) {
        tiles.push({ x, y, width: Math.min(AR_REFINEMENT_TILE_CORE, right - x),
          height: Math.min(AR_REFINEMENT_TILE_CORE, bottom - y) });
      }
    }
  }
  if (tiles.length > AR_REFINEMENT_MAX_TILES) return null;
  const plan: ArRefinementTilePlan = Object.freeze({ mode, candidateId: seed.candidateId,
    sourceWidth: seed.width, sourceHeight: seed.height,
    roi: Object.freeze({ x: left, y: top, width: right - left, height: bottom - top }),
    tiles: Object.freeze(tiles.map(tile => Object.freeze(tile))) });
  seeds.set(plan, seed.data.slice());
  // Reuse the mandatory validation scan; no second mask traversal per candidate.
  seedCenters.set(plan, Object.freeze({ x: (sumX + 0.5 * count) / count,
    y: (sumY + 0.5 * count) / count }));
  return plan;
}

export function planArRefinementTiles(seed: ArRefinementSeed): ArRefinementTilePlan | null {
  return planRefinement(seed, "tiled");
}

export function planArRefinementRoi(seed: ArRefinementSeed): ArRefinementTilePlan | null {
  return planRefinement(seed, "roi");
}

/** Admit a whole frame atomically; duplicates and oversized work never yield a partial set. */
export function planArRefinementFrame(candidates: readonly ArRefinementSeed[], mode: "tiled" | "roi" = "tiled"):
readonly ArRefinementTilePlan[] | null {
  if (!Array.isArray(candidates) || !candidates.length || candidates.length > 10 ||
      (mode !== "tiled" && mode !== "roi")) return null;
  const plans: ArRefinementTilePlan[] = [];
  const ids = new Set<string>();
  let pixels = 0;
  for (const candidate of candidates) {
    const plan = planRefinement(candidate, mode);
    if (!plan || ids.has(plan.candidateId) || (plans.length &&
        (plan.sourceWidth !== plans[0].sourceWidth || plan.sourceHeight !== plans[0].sourceHeight))) return null;
    ids.add(plan.candidateId);
    for (const tile of plan.tiles) {
      const size = getArRefinementTileInputSize(tile);
      pixels += size.width * size.height;
    }
    if (pixels > AR_REFINEMENT_FRAME_PIXEL_BUDGET) return null;
    plans.push(plan);
  }
  return Object.freeze(plans);
}

/** NCHW RGB / 255 + seed, optionally followed by candidate-relative u/v. No resize.
 * Coordinates use the full frozen seed, float64 arithmetic then float32 storage,
 * including the out-of-image halo; only RGB and seed are zero-padded there.
 */
export function packArRefinementTile(
  rgba: Uint8ClampedArray,
  plan: ArRefinementTilePlan,
  tileIndex: number,
  coordinates?: Readonly<ArRefinementCoordinates>,
): Float32Array | null {
  const seed = seeds.get(plan);
  if (!seed || !(rgba instanceof Uint8ClampedArray) ||
      rgba.length !== plan.sourceWidth * plan.sourceHeight * 4 ||
      !Number.isSafeInteger(tileIndex) || tileIndex < 0 || tileIndex >= plan.tiles.length ||
      (coordinates !== undefined && (!coordinates ||
        (coordinates.mode !== "relative" && coordinates.mode !== "zero") ||
        !Number.isSafeInteger(coordinates.normalizationSide) ||
        coordinates.normalizationSide <= 0 || coordinates.normalizationSide > 720))) return null;
  const tile = plan.tiles[tileIndex], size = getArRefinementTileInputSize(tile);
  const plane = size.width * size.height;
  const input = new Float32Array((coordinates === undefined ? 4 : 6) * plane);
  if (coordinates?.mode === "relative") {
    const center = seedCenters.get(plan), side = coordinates.normalizationSide;
    if (!center) return null;
    const u = new Float32Array(size.width);
    for (let x = 0; x < size.width; x += 1) {
      u[x] = (tile.x + x - AR_REFINEMENT_TILE_HALO + 0.5 - center.x) / side;
    }
    for (let y = 0; y < size.height; y += 1) {
      input.set(u, 4 * plane + y * size.width);
      input.fill((tile.y + y - AR_REFINEMENT_TILE_HALO + 0.5 - center.y) / side,
        5 * plane + y * size.width, 5 * plane + (y + 1) * size.width);
    }
  }
  const xStart = Math.max(0, AR_REFINEMENT_TILE_HALO - tile.x);
  const xEnd = Math.min(size.width, plan.sourceWidth + AR_REFINEMENT_TILE_HALO - tile.x);
  const yStart = Math.max(0, AR_REFINEMENT_TILE_HALO - tile.y);
  const yEnd = Math.min(size.height, plan.sourceHeight + AR_REFINEMENT_TILE_HALO - tile.y);
  for (let y = yStart; y < yEnd; y += 1) {
    const sy = tile.y + y - AR_REFINEMENT_TILE_HALO;
    let i = sy * plan.sourceWidth + tile.x + xStart - AR_REFINEMENT_TILE_HALO;
    let at = y * size.width + xStart;
    for (let x = xStart; x < xEnd; x += 1, i += 1, at += 1) {
      input[at] = normalizedBytes[rgba[i * 4]];
      input[plane + at] = normalizedBytes[rgba[i * 4 + 1]];
      input[2 * plane + at] = normalizedBytes[rgba[i * 4 + 2]];
      input[3 * plane + at] = seed[i];
    }
  }
  return input;
}

/** Every core pixel is written once. Valid empty output explicitly rejects this candidate.
 * Valid convolutions return only the core; pointwise models retain the input halo.
 * The caller declares the layout so an unexpected output shape always fails closed.
 */
export function assembleArRefinementMask(
  plan: ArRefinementTilePlan,
  logits: readonly Float32Array[],
  outputLayout: "padded" | "core" = "padded",
): { data: Uint8Array; rejected: boolean } | null {
  if ((outputLayout !== "padded" && outputLayout !== "core") ||
      !plan || !seeds.has(plan) || !Array.isArray(plan.tiles) || !plan.tiles.length ||
      plan.tiles.length > AR_REFINEMENT_MAX_TILES || !Array.isArray(logits) ||
      logits.length !== plan.tiles.length || ![plan.sourceWidth, plan.sourceHeight].every(n =>
        Number.isSafeInteger(n) && n > 0 && n <= 720)) return null;
  const { x: left, y: top, width, height } = plan.roi;
  if (![left, top, width, height].every(Number.isSafeInteger) || left < 0 || top < 0 ||
      width <= 0 || height <= 0 || left + width > plan.sourceWidth ||
      top + height > plan.sourceHeight) return null;
  const data = new Uint8Array(plan.sourceWidth * plan.sourceHeight);
  const written = new Uint8Array(width * height);
  let foreground = 0;
  for (let i = 0; i < plan.tiles.length; i += 1) {
    const tile: Readonly<ArRefinementTile> = plan.tiles[i];
    const output = logits[i];
    const size = getArRefinementTileInputSize(tile);
    const outputWidth = outputLayout === "core" ? tile.width : size.width;
    const outputHeight = outputLayout === "core" ? tile.height : size.height;
    const offset = outputLayout === "core" ? 0 : AR_REFINEMENT_TILE_HALO;
    if (!(output instanceof Float32Array) || output.length !== outputWidth * outputHeight ||
        !output.every(Number.isFinite) ||
        ![tile.x, tile.y, tile.width, tile.height].every(Number.isSafeInteger) ||
        tile.x < left || tile.y < top || tile.width <= 0 || tile.height <= 0 ||
        tile.width > (plan.mode === "roi" ? 720 : AR_REFINEMENT_TILE_CORE) ||
        tile.height > (plan.mode === "roi" ? 720 : AR_REFINEMENT_TILE_CORE) ||
        tile.x + tile.width > left + width || tile.y + tile.height > top + height) return null;
    for (let y = 0; y < tile.height; y += 1) {
      for (let x = 0; x < tile.width; x += 1) {
        const roiAt = (tile.y + y - top) * width + tile.x + x - left;
        if (written[roiAt]) return null;
        written[roiAt] = 1;
        const value = output[(y + offset) * outputWidth + x + offset] >= 0 ? 1 : 0;
        data[(tile.y + y) * plan.sourceWidth + tile.x + x] = value;
        foreground += value;
      }
    }
  }
  if (written.some(value => !value)) return null;
  return { data, rejected: foreground === 0 };
}
