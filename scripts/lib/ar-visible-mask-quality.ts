/** Native source-video pixels only. Reference values are 0/1; alpha is uint8. */
export interface ArVisibleMaskInput {
  width: number;
  height: number;
  reference: Uint8Array;
  alpha: Uint8Array | Uint8ClampedArray;
}

function erode(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const result = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!mask[y * width + x]) continue;
    let inside = true;
    for (let dy = -radius; dy <= radius && inside; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx * dx + dy * dy > radius * radius) continue;
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || xx >= width || yy < 0 || yy >= height || !mask[yy * width + xx]) {
          inside = false;
          break;
        }
      }
    }
    result[y * width + x] = Number(inside);
  }
  return result;
}

/** Four-neighbor contour; the exterior of the image is background. */
function contour(mask: Uint8Array, width: number, height: number): Uint8Array {
  const result = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (mask[i] && (x === 0 || y === 0 || x === width - 1 || y === height - 1 ||
        !mask[i - 1] || !mask[i + 1] || !mask[i - width] || !mask[i + width])) result[i] = 1;
  }
  return result;
}

function contourHits(from: Uint8Array, to: Uint8Array, width: number, height: number): {
  count: number; hits: number;
} {
  let count = 0, hits = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!from[y * width + x]) continue;
    count++;
    let hit = false;
    for (let dy = -2; dy <= 2 && !hit; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (dx * dx + dy * dy > 4) continue;
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && xx < width && yy >= 0 && yy < height && to[yy * width + xx]) {
        hit = true;
        break;
      }
    }
    if (hit) hits++;
  }
  return { count, hits };
}

/**
 * AR repair-plan §5: two source-pixel disk bands for Boundary IoU, four-neighbor
 * contour points within Euclidean distance 2 for Boundary F1. Coverage/spill use
 * every alpha value, including values below the binary 128 threshold.
 * Empty positive outputs score zero. No source/display remapping is inferred.
 */
export function scoreArVisibleMask({ width, height, reference, alpha }: ArVisibleMaskInput) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      width > 16_384 || height > 16_384 || width * height > 16_777_216 ||
      !(reference instanceof Uint8Array) ||
      (!(alpha instanceof Uint8Array) && !(alpha instanceof Uint8ClampedArray)) ||
      reference.length !== width * height || alpha.length !== reference.length) {
    throw new RangeError("Native source dimensions and matching uint8 arrays are required");
  }
  const prediction = new Uint8Array(reference.length);
  let referencePixels = 0, predictedPixels = 0, intersectionPixels = 0;
  let alphaInsideUnits = 0, alphaOutsideUnits = 0;
  for (let i = 0; i < reference.length; i++) {
    if (reference[i] > 1) throw new RangeError("Reference mask must contain only 0/1 values");
    referencePixels += reference[i];
    prediction[i] = Number(alpha[i] >= 128);
    predictedPixels += prediction[i];
    intersectionPixels += reference[i] * prediction[i];
    if (reference[i]) alphaInsideUnits += alpha[i];
    else alphaOutsideUnits += alpha[i];
  }
  const referenceInterior = erode(reference, width, height, 2);
  const predictionInterior = erode(prediction, width, height, 2);
  let boundaryIntersection = 0, boundaryUnion = 0;
  for (let i = 0; i < reference.length; i++) {
    const a = reference[i] && !referenceInterior[i];
    const b = prediction[i] && !predictionInterior[i];
    if (a && b) boundaryIntersection++;
    if (a || b) boundaryUnion++;
  }
  const referenceContour = contour(reference, width, height);
  const predictionContour = contour(prediction, width, height);
  const precisionHits = contourHits(predictionContour, referenceContour, width, height);
  const recallHits = contourHits(referenceContour, predictionContour, width, height);
  const precision = precisionHits.count ? precisionHits.hits / precisionHits.count : 0;
  const recall = recallHits.count ? recallHits.hits / recallHits.count : 0;
  const alphaUnits = alphaInsideUnits + alphaOutsideUnits;
  const unionPixels = referencePixels + predictedPixels - intersectionPixels;
  return {
    referencePixels, predictedPixels, intersectionPixels, unionPixels,
    falsePositivePixels: predictedPixels - intersectionPixels,
    falseNegativePixels: referencePixels - intersectionPixels,
    alphaInsideUnits, alphaOutsideUnits,
    iou: unionPixels ? intersectionPixels / unionPixels : 0,
    visibleCoverage: referencePixels ? alphaInsideUnits / (255 * referencePixels) : 0,
    outsideAlphaFraction: alphaUnits ? alphaOutsideUnits / alphaUnits : 0,
    boundaryIntersection, boundaryUnion,
    boundaryIou2px: boundaryUnion ? boundaryIntersection / boundaryUnion : 0,
    predictionContourPixels: precisionHits.count,
    referenceContourPixels: recallHits.count,
    predictionContourHits2px: precisionHits.hits,
    referenceContourHits2px: recallHits.hits,
    boundaryPrecision2px: precision,
    boundaryRecall2px: recall,
    boundaryF1_2px: precision + recall ? 2 * precision * recall / (precision + recall) : 0,
  };
}
