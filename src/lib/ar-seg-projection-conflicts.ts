import type { ArSegMaskProjection, ArSegMaskRunRectangle } from "./ar-seg-projection.ts";
import type { ArSegContourPolygon } from "./ar-seg-contour.ts";

interface Point { x: number; y: number }
interface Bounds { left: number; top: number; right: number; bottom: number }
interface ConvexPiece extends Bounds { points: Point[] }

export interface ArSegProjectedRegion {
  runs: readonly ArSegMaskRunRectangle[];
  projection: ArSegMaskProjection;
  /** The actual filled convex contour pieces, when continuous clipping is used. */
  contour?: readonly ArSegContourPolygon[];
}

function bounds(points: readonly Point[]): Bounds {
  return {
    left: Math.min(...points.map(p => p.x)), top: Math.min(...points.map(p => p.y)),
    right: Math.max(...points.map(p => p.x)), bottom: Math.max(...points.map(p => p.y)),
  };
}

function boxesOverlap(a: Bounds, b: Bounds): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** Separating axes distinguish a real area intersection from rotated box overlap. */
function piecesOverlap(a: ConvexPiece, b: ConvexPiece): boolean {
  if (!boxesOverlap(a, b)) return false;
  for (const points of [a.points, b.points]) {
    for (let i = 0; i < points.length; i += 1) {
      const next = points[(i + 1) % points.length];
      const nx = -(next.y - points[i].y), ny = next.x - points[i].x;
      let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
      for (const p of a.points) {
        const value = p.x * nx + p.y * ny;
        aMin = Math.min(aMin, value); aMax = Math.max(aMax, value);
      }
      for (const p of b.points) {
        const value = p.x * nx + p.y * ny;
        bMin = Math.min(bMin, value); bMax = Math.max(bMax, value);
      }
      if (aMax <= bMin || bMax <= aMin) return false;
    }
  }
  return true;
}

function project(region: ArSegProjectedRegion): { pieces: ConvexPiece[]; bounds: Bounds } | null {
  const m = region.projection;
  if ((!region.contour && !region.runs.length) || region.runs.length > 16_384 ||
      ![m.a, m.b, m.c, m.d, m.e, m.f].every(Number.isFinite) ||
      Math.abs(m.a * m.d - m.b * m.c) < 1e-12) return null;
  const projected: ConvexPiece[] = [];
  const pieces: Point[][] = [];
  if (region.contour) {
    if (!region.contour.length || region.contour.length > 16_384) return null;
    for (const polygon of region.contour) {
      if (polygon.length < 3 || polygon.length > 16 ||
          !polygon.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
      const points = polygon.filter((p, i) => {
        const previous = polygon[(i + polygon.length - 1) % polygon.length];
        return p.x !== previous.x || p.y !== previous.y;
      });
      // Contour generation can emit zero-area threshold contacts. They fill no pixels.
      let sign = 0;
      // Every vertex must lie on the same side of every edge. Checking only
      // adjacent turns also accepts self-intersecting stars.
      for (let i = 0; i < points.length; i += 1) {
        const a = points[i], b = points[(i + 1) % points.length];
        for (const c of points) {
          const left = (b.x - a.x) * (c.y - a.y), right = (b.y - a.y) * (c.x - a.x);
          const cross = left - right;
          if (!Number.isFinite(cross)) return null;
          // Ignore only arithmetic roundoff, without a source-pixel tolerance.
          if (Math.abs(cross) <= 8 * Number.EPSILON * (Math.abs(left) + Math.abs(right))) continue;
          const direction = Math.sign(cross);
          if (sign && sign !== direction) return null;
          sign = direction;
        }
      }
      if (sign) pieces.push(points);
    }
  } else for (const run of region.runs) {
    if (![run.x, run.y, run.width, run.height].every(Number.isFinite) || run.width <= 0 || run.height <= 0) return null;
    pieces.push([{ x: run.x, y: run.y }, { x: run.x + run.width, y: run.y },
      { x: run.x + run.width, y: run.y + run.height }, { x: run.x, y: run.y + run.height }]);
  }
  if (!pieces.length) return null;
  for (const piece of pieces) {
    const points = piece.map(({ x, y }) => ({
      x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f,
    }));
    if (!points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
    projected.push({ points, ...bounds(points) });
  }
  return { pieces: projected, bounds: {
    left: Math.min(...projected.map(q => q.left)), top: Math.min(...projected.map(q => q.top)),
    right: Math.max(...projected.map(q => q.right)), bottom: Math.max(...projected.map(q => q.bottom)),
  } };
}

/** Pause every colliding target, including cross-hand chains. Preserve all others.
 * Runs and transforms share source-pixel coordinates. Age/identity admission is
 * enforced by the caller. Invalid geometry and excessive pair work fail closed.
 */
export function getArSegProjectionConflicts(regions: readonly ArSegProjectedRegion[]): Set<number> {
  const blocked = new Set<number>();
  if (regions.length > 10) return new Set(regions.map((_, index) => index));
  const projected = regions.map(project);
  projected.forEach((region, index) => { if (!region) blocked.add(index); });
  for (let i = 0; i < projected.length; i += 1) {
    const a = projected[i];
    if (!a) continue;
    for (let j = i + 1; j < projected.length; j += 1) {
      const b = projected[j];
      if (!b || !boxesOverlap(a.bounds, b.bounds)) continue;
      let work = 0, conflict = false;
      for (const first of a.pieces) {
        if (!boxesOverlap(first, b.bounds)) continue;
        for (const second of b.pieces) {
          if (++work > 65_536 || piecesOverlap(first, second)) { conflict = true; break; }
        }
        if (conflict) break;
      }
      if (conflict) { blocked.add(i); blocked.add(j); }
    }
  }
  return blocked;
}
