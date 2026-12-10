import { hasUsableArSegMask, type ArSegMask } from "./ar-seg-mask.ts";

export type ArSegContourPolygon = { x: number; y: number }[];
type Sample = { x: number; y: number; value: number };

/**
 * Piecewise-linear contour of model probabilities sampled at pixel centers.
 * Each mixed cell uses its bilinear center and four triangles, keeping ambiguous
 * saddles deterministic. Same-winding filled pieces preserve holes and islands.
 * Border samples extend to the content edge; all output is clipped to source bounds.
 * This improves grid decoding only; it supplies no new image or occlusion evidence.
 */
export function getArSegMaskContourPolygons(
  mask: ArSegMask | undefined,
  probabilities: Float32Array | undefined,
  maxPolygons = 16_384,
): ArSegContourPolygon[] {
  const threshold = mask?.probabilityThreshold ?? 0.5;
  if (!hasUsableArSegMask(mask) || mask.width > 512 || mask.height > 512 ||
      !Number.isFinite(mask.originX + mask.width * mask.scaleX) ||
      !Number.isFinite(mask.originY + mask.height * mask.scaleY) ||
      !Number.isFinite(threshold) || threshold < 0 || threshold > 1 ||
      !(probabilities instanceof Float32Array) || probabilities.length !== mask.data.length ||
      !Number.isSafeInteger(maxPolygons) || maxPolygons <= 0 || maxPolygons > 65_536) return [];
  // Reject malformed samples, including rounded values that change a binary decision.
  let minColumn = mask.width, maxColumn = -1, minRow = mask.height, maxRow = -1;
  for (let i = 0; i < probabilities.length; i++) {
    const value = probabilities[i];
    if (!Number.isFinite(value) || value < 0 || value > 1 ||
        (value >= threshold) !== !!mask.data[i]) return [];
    if (mask.data[i]) {
      const column = i % mask.width, row = Math.floor(i / mask.width);
      minColumn = Math.min(minColumn, column); maxColumn = Math.max(maxColumn, column);
      minRow = Math.min(minRow, row); maxRow = Math.max(maxRow, row);
    }
  }
  const polygons: ArSegContourPolygon[] = [];
  let originalPieceCount = 0;
  const sample = (column: number, row: number): Sample => ({
    x: column < 0 ? 0 : column >= mask.width ? mask.width : column + 0.5,
    y: row < 0 ? 0 : row >= mask.height ? mask.height : row + 0.5,
    value: probabilities[Math.max(0, Math.min(mask.height - 1, row)) * mask.width +
      Math.max(0, Math.min(mask.width - 1, column))],
  });
  const append = (vertices: Sample[]): boolean => {
    const clipped: Sample[] = [];
    for (let i = 0; i < vertices.length; i++) {
      const a = vertices[i], b = vertices[(i + 1) % vertices.length];
      const inside = a.value >= threshold;
      if (inside) clipped.push(a);
      if (inside !== (b.value >= threshold)) {
        const t = (threshold - a.value) / (b.value - a.value);
        clipped.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, value: threshold });
      }
    }
    if (clipped.length < 3) return true;
    if (originalPieceCount >= maxPolygons) return false;
    // Explicit clipping avoids corner bridges when letterbox extends offscreen.
    let mapped = clipped.map(p => ({ x: mask.originX + p.x * mask.scaleX, y: mask.originY + p.y * mask.scaleY }));
    for (const [axis, bound, keepGreater] of [
      ["x", 0, true], ["x", mask.sourceWidth, false],
      ["y", 0, true], ["y", mask.sourceHeight, false],
    ] as const) {
      const next: ArSegContourPolygon = [];
      for (let i = 0; i < mapped.length; i++) {
        const a = mapped[i], b = mapped[(i + 1) % mapped.length];
        const aIn = keepGreater ? a[axis] >= bound : a[axis] <= bound;
        const bIn = keepGreater ? b[axis] >= bound : b[axis] <= bound;
        if (aIn) next.push(a);
        if (aIn !== bIn) {
          const t = (bound - a[axis]) / (b[axis] - a[axis]);
          next.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        }
      }
      mapped = next;
    }
    if (mapped.length >= 3) {
      polygons.push(mapped);
      originalPieceCount++;
    }
    return true;
  };
  // A cell with four negative corners has a negative bilinear center too.
  // Visit only the positive support plus one neighbor, retaining the exact contour.
  for (let row = minRow - 1; row <= maxRow; row++) {
    for (let column = minColumn - 1; column <= maxColumn; column++) {
      const corners = [sample(column, row), sample(column + 1, row),
        sample(column + 1, row + 1), sample(column, row + 1)];
      const positive = corners.filter(p => p.value >= threshold).length;
      if (!positive) continue;
      if (positive === 4) {
        // Merge adjacent full cells into one path while preserving the original
        // cell count for the complexity guard. Mixed cells keep the exact path.
        const sourceLeft = mask.originX + corners[0].x * mask.scaleX;
        const sourceTop = mask.originY + corners[0].y * mask.scaleY;
        const sourceBottom = mask.originY + corners[2].y * mask.scaleY;
        let last = column;
        if (sourceLeft >= 0 && sourceTop >= 0 && sourceBottom <= mask.sourceHeight) {
          while (last < maxColumn) {
            const topRight = sample(last + 2, row);
            const bottomRight = sample(last + 2, row + 1);
            if (topRight.value < threshold || bottomRight.value < threshold ||
                mask.originX + topRight.x * mask.scaleX > mask.sourceWidth) break;
            last++;
          }
        }
        if (last > column) {
          const count = last - column + 1;
          if (originalPieceCount + count > maxPolygons) return [];
          if (!append([corners[0], sample(last + 1, row),
              sample(last + 1, row + 1), corners[3]])) return [];
          originalPieceCount += count - 1;
          column = last;
        } else if (!append(corners)) return [];
        continue;
      }
      const center: Sample = { x: (corners[0].x + corners[2].x) / 2,
        y: (corners[0].y + corners[2].y) / 2,
        value: corners.reduce((sum, p) => sum + p.value, 0) / 4 };
      for (let i = 0; i < 4; i++) {
        if (!append([corners[i], corners[(i + 1) % 4], center])) return [];
      }
    }
  }
  return polygons;
}

/** Append the entire union in one path, avoiding per-piece alpha seams. */
export function traceArSegContour(
  path: Pick<Path2D, "moveTo" | "lineTo" | "closePath">,
  polygons: readonly ArSegContourPolygon[],
): void {
  for (const polygon of polygons) {
    if (polygon.length < 3) continue;
    path.moveTo(polygon[0].x, polygon[0].y);
    for (let i = 1; i < polygon.length; i++) path.lineTo(polygon[i].x, polygon[i].y);
    path.closePath();
  }
}
