import { hasUsableArSegMask, type ArSegMask } from "./ar-seg-mask.ts";

/** Positive source-pixel area shared by two masks; edge contact is disjoint. */
export function arSegMasksOverlap(a: ArSegMask, b: ArSegMask): boolean {
  if (!hasUsableArSegMask(a) || !hasUsableArSegMask(b, a.sourceWidth, a.sourceHeight)) return false;
  // Stage-A normally reuses one source grid. Its cells have disjoint interiors,
  // so only equal indices can intersect; keep the more general path below for
  // cropped or differently scaled masks.
  if (a.width === b.width && a.height === b.height && a.originX === b.originX && a.originY === b.originY &&
      a.scaleX === b.scaleX && a.scaleY === b.scaleY) {
    for (let index = 0; index < a.data.length; index += 1) {
      if (!a.data[index] || !b.data[index]) continue;
      const column = index % a.width, row = Math.floor(index / a.width);
      if (Math.max(0, a.originX + column * a.scaleX) <
          Math.min(a.sourceWidth, a.originX + (column + 1) * a.scaleX) &&
          Math.max(0, a.originY + row * a.scaleY) <
          Math.min(a.sourceHeight, a.originY + (row + 1) * a.scaleY)) return true;
    }
    return false;
  }
  // Compare actual source-pixel areas, matching the rectangles used to draw the
  // masks. Center sampling misses thin intersections on different/fractional grids.
  for (let row = 0; row < a.height; row += 1) {
    const top = Math.max(0, a.originY + row * a.scaleY);
    const bottom = Math.min(a.sourceHeight, a.originY + (row + 1) * a.scaleY);
    if (top >= bottom) continue;
    const firstRow = Math.max(0, Math.floor((top - b.originY) / b.scaleY));
    const lastRow = Math.min(b.height, Math.ceil((bottom - b.originY) / b.scaleY));
    if (firstRow >= lastRow) continue;
    let column = 0;
    while (column < a.width) {
      if (!a.data[row * a.width + column]) { column += 1; continue; }
      const start = column;
      while (column < a.width && a.data[row * a.width + column]) column += 1;
      const left = Math.max(0, a.originX + start * a.scaleX);
      const right = Math.min(a.sourceWidth, a.originX + column * a.scaleX);
      if (left >= right) continue;
      const firstColumn = Math.max(0, Math.floor((left - b.originX) / b.scaleX));
      const lastColumn = Math.min(b.width, Math.ceil((right - b.originX) / b.scaleX));
      for (let otherRow = firstRow; otherRow < lastRow; otherRow += 1) {
        // Check the real cell extents as well as index ranges to exclude contacts
        // and rounding at grid boundaries; sharing only an edge has zero area.
        if (b.originY + otherRow * b.scaleY >= bottom ||
            b.originY + (otherRow + 1) * b.scaleY <= top) continue;
        for (let otherColumn = firstColumn; otherColumn < lastColumn; otherColumn += 1) {
          if (b.data[otherRow * b.width + otherColumn] &&
              b.originX + otherColumn * b.scaleX < right &&
              b.originX + (otherColumn + 1) * b.scaleX > left) return true;
        }
      }
    }
  }
  return false;
}

