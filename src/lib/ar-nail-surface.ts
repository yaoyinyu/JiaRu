import { createNailAffineTransform, type NailGeometry } from "./nail-geometry.ts";
import type { ArSegMaskProjection, ArSegMaskRunRectangle } from "./ar-seg-projection.ts";

/** Full-nail UV extent in the distal finger's current affine coordinate system.
 * This is a geometry prior, never fresh evidence that pixels may be painted.
 */
export interface ArNailSurface {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  sequence: number;
  /** Exact source-pixel run identity; projection jitter must not grow the prior. */
  observationKey?: string;
  observedArea?: number;
}

export interface ArNailSurfaceObservation {
  runs: readonly ArSegMaskRunRectangle[];
  transform: ArSegMaskProjection;
  sequence: number;
}

const BASE = { minX: -0.5, maxX: 0.5, minY: -0.5, maxY: 0.5 };
// Bounded correction of an associated skeleton estimate. This never expands the
// visible mask or substitutes for its identity/orientation/150ms admission gates.
const MAX_EXTENT = 3;

function usableSurface(surface: ArNailSurface): boolean {
  return Number.isSafeInteger(surface.sequence) && surface.sequence >= 0 &&
    [surface.minX, surface.maxX, surface.minY, surface.maxY].every(Number.isFinite) &&
    surface.minX <= -0.5 && surface.maxX >= 0.5 && surface.minY <= -0.5 && surface.maxY >= 0.5 &&
    surface.maxX - surface.minX <= MAX_EXTENT && surface.maxY - surface.minY <= MAX_EXTENT &&
    (surface.observedArea === undefined || (Number.isFinite(surface.observedArea) && surface.observedArea > 0));
}

/** Keep previously observed full-nail coordinates when a later mask is occluded.
 * Only new source sequences can enlarge the prior; redrawing the same mask cannot
 * accumulate skeletal smoothing drift. Bounds never contract to a partial mask.
 */
export function fitArNailSurface(
  geometry: NailGeometry,
  previous: ArNailSurface | undefined,
  observation?: ArNailSurfaceObservation,
): { geometry: NailGeometry; surface?: ArNailSurface; updated: boolean } {
  const matrix = createNailAffineTransform(geometry);
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  if (![...Object.values(matrix), geometry.width, geometry.length].every(Number.isFinite) ||
      geometry.width < 1 || geometry.length < 1 || Math.abs(determinant) < 0.1) {
    return { geometry, updated: false };
  }
  let surface = previous && usableSurface(previous) ? previous : undefined;
  let updated = false;
  if (observation && Number.isSafeInteger(observation.sequence) && observation.sequence >= 0 &&
      (!surface || observation.sequence > surface.sequence) &&
      observation.runs.length > 0 && observation.runs.length <= 16_384 &&
      observation.runs.every(run => [run.x, run.y, run.width, run.height].every(Number.isFinite) &&
        run.width > 0 && run.height > 0) &&
      Object.values(observation.transform).every(Number.isFinite) &&
      Math.abs(observation.transform.a * observation.transform.d -
        observation.transform.b * observation.transform.c) > 1e-10) {
    const observationKey = JSON.stringify(observation.runs.map(run => [run.x, run.y, run.width, run.height]));
    const observedArea = observation.runs.reduce((area, run) => area + run.width * run.height, 0);
    if (surface && (surface.observationKey === observationKey ||
        (surface.observedArea !== undefined && observedArea < surface.observedArea))) {
      // A newer exposure may decode to the same visible source pixels. Follow the
      // finger transform without accumulating its landmark noise. A reduced
      // visible area keeps the fuller prior, including through an occlusion cycle.
      surface = { ...surface, sequence: observation.sequence };
    } else {
      const bounds = { ...(surface ?? BASE) };
      const t = observation.transform;
      for (const run of observation.runs) {
        for (const x of [run.x, run.x + run.width]) for (const y of [run.y, run.y + run.height]) {
          const dx = t.a * x + t.c * y + t.e - matrix.e;
          const dy = t.b * x + t.d * y + t.f - matrix.f;
          const u = (matrix.d * dx - matrix.c * dy) / determinant / geometry.width;
          const v = (-matrix.b * dx + matrix.a * dy) / determinant / geometry.length;
          bounds.minX = Math.min(bounds.minX, u);
          bounds.maxX = Math.max(bounds.maxX, u);
          bounds.minY = Math.min(bounds.minY, v);
          bounds.maxY = Math.max(bounds.maxY, v);
        }
      }
      const proposed = { ...bounds, sequence: observation.sequence, observationKey, observedArea };
      if (usableSurface(proposed)) {
        surface = proposed;
        updated = true;
      }
    }
  }
  if (!surface) return { geometry, updated: false };
  const offsetX = (surface.minX + surface.maxX) / 2 * geometry.width;
  const offsetY = (surface.minY + surface.maxY) / 2 * geometry.length;
  return {
    surface, updated,
    geometry: {
      ...geometry,
      cx: matrix.e + matrix.a * offsetX + matrix.c * offsetY,
      cy: matrix.f + matrix.b * offsetX + matrix.d * offsetY,
      width: geometry.width * (surface.maxX - surface.minX),
      length: geometry.length * (surface.maxY - surface.minY),
    },
  };
}
