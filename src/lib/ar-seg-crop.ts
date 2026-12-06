import type { ArSegContourPolygon } from "./ar-seg-contour.ts";
import type { ArSegMask } from "./ar-seg-mask.ts";

export interface ArSegSourceCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ArSegHandBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function isArSegSourceCropValid(
  crop: ArSegSourceCrop,
  sourceWidth: number,
  sourceHeight: number,
): boolean {
  return Number.isSafeInteger(sourceWidth) && sourceWidth > 0 &&
    Number.isSafeInteger(sourceHeight) && sourceHeight > 0 &&
    Number.isSafeInteger(crop?.x) && Number.isSafeInteger(crop?.y) &&
    Number.isSafeInteger(crop?.width) && crop.width > 0 &&
    Number.isSafeInteger(crop?.height) && crop.height > 0 &&
    crop.x >= 0 && crop.y >= 0 &&
    crop.x + crop.width <= sourceWidth && crop.y + crop.height <= sourceHeight;
}

/** A source-pixel crop centered on a hand box, with the box fully preserved. */
export function getArSegHandCrop(
  box: ArSegHandBox | null | undefined,
  sourceWidth: number,
  sourceHeight: number,
  expansion = 1.2,
): ArSegSourceCrop | null {
  if (!box || !Number.isSafeInteger(sourceWidth) || sourceWidth <= 0 ||
      !Number.isSafeInteger(sourceHeight) || sourceHeight <= 0 ||
      ![box.x, box.y, box.w, box.h, expansion].every(Number.isFinite) ||
      box.x < 0 || box.y < 0 || box.w <= 0 || box.h <= 0 ||
      box.x + box.w > 1 || box.y + box.h > 1 ||
      expansion < 1 || expansion > 2) return null;

  const boxLeft = Math.floor(box.x * sourceWidth);
  const boxTop = Math.floor(box.y * sourceHeight);
  const boxRight = Math.ceil((box.x + box.w) * sourceWidth);
  const boxBottom = Math.ceil((box.y + box.h) * sourceHeight);
  const side = Math.ceil(Math.max(boxRight - boxLeft, boxBottom - boxTop) * expansion);
  const width = Math.min(sourceWidth, side);
  const height = Math.min(sourceHeight, side);
  if (width === sourceWidth && height === sourceHeight) return null;

  let x = Math.max(0, Math.min(sourceWidth - width,
    Math.round((boxLeft + boxRight - width) / 2)));
  let y = Math.max(0, Math.min(sourceHeight - height,
    Math.round((boxTop + boxBottom - height) / 2)));
  if (x > boxLeft) x = boxLeft;
  if (x + width < boxRight) x = boxRight - width;
  if (y > boxTop) y = boxTop;
  if (y + height < boxBottom) y = boxBottom - height;
  x = Math.max(0, Math.min(sourceWidth - width, x));
  y = Math.max(0, Math.min(sourceHeight - height, y));
  const crop = { x, y, width, height };
  return isArSegSourceCropValid(crop, sourceWidth, sourceHeight) ? crop : null;
}

export interface ArSegCropInstance {
  cx: number;
  cy: number;
  w: number;
  h: number;
  mask?: ArSegMask;
  contour?: ArSegContourPolygon[];
}

/** Map cropped Stage-A geometry and pixels back to the original source frame. */
export function mapArSegCropInstancesToSource<T extends ArSegCropInstance>(
  instances: readonly T[],
  crop: ArSegSourceCrop,
  sourceWidth: number,
  sourceHeight: number,
): T[] {
  if (!isArSegSourceCropValid(crop, sourceWidth, sourceHeight)) return [];
  return instances.map(instance => ({
    ...instance,
    cx: (crop.x + instance.cx * crop.width) / sourceWidth,
    cy: (crop.y + instance.cy * crop.height) / sourceHeight,
    w: instance.w * crop.width / sourceWidth,
    h: instance.h * crop.height / sourceHeight,
    ...(instance.mask ? {
      mask: {
        ...instance.mask,
        originX: instance.mask.originX + crop.x,
        originY: instance.mask.originY + crop.y,
        sourceWidth,
        sourceHeight,
      },
    } : {}),
    ...(instance.contour ? {
      contour: instance.contour.map(polygon => polygon.map(point => ({
        x: point.x + crop.x,
        y: point.y + crop.y,
      }))),
    } : {}),
  }));
}
