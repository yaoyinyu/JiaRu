/** Source-frame identity. capturedAt uses the capturing thread's monotonic milliseconds. */
export interface ArSegFrameIdentity {
  sessionEpoch: number;
  sequence: number;
  mediaTime: number;
  capturedAt: number;
  sourceWidth: number;
  sourceHeight: number;
  layoutKey: string;
}

/** Binary Stage-A pixels with an exact, independent x/y mapping to source pixels. */
export interface ArSegMask {
  width: number;
  height: number;
  data: Uint8Array;
  originX: number;
  originY: number;
  scaleX: number;
  scaleY: number;
  sourceWidth: number;
  sourceHeight: number;
  /** Binary decision boundary paired with the optional probabilities. */
  probabilityThreshold?: number;
}

export interface ArSegMaskMapping {
  originalWidth: number;
  originalHeight: number;
  inputSize: number;
  resizedWidth: number;
  resizedHeight: number;
  padLeft: number;
  padTop: number;
  prototypeWidth: number;
  prototypeHeight: number;
}

export function copyArSegFrameIdentity(frame: ArSegFrameIdentity): ArSegFrameIdentity {
  return {
    sessionEpoch: frame.sessionEpoch,
    sequence: frame.sequence,
    mediaTime: frame.mediaTime,
    capturedAt: frame.capturedAt,
    sourceWidth: frame.sourceWidth,
    sourceHeight: frame.sourceHeight,
    layoutKey: frame.layoutKey,
  };
}

function sourceDimension(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= 16_384;
}

export function isArSegFrameIdentityValid(frame: ArSegFrameIdentity): boolean {
  return !!frame && Number.isSafeInteger(frame.sessionEpoch) && frame.sessionEpoch >= 0 &&
    Number.isSafeInteger(frame.sequence) && frame.sequence >= 0 &&
    Number.isFinite(frame.mediaTime) && frame.mediaTime >= 0 &&
    Number.isFinite(frame.capturedAt) && frame.capturedAt >= 0 &&
    sourceDimension(frame.sourceWidth) && sourceDimension(frame.sourceHeight) &&
    typeof frame.layoutKey === "string" && frame.layoutKey.length > 0 && frame.layoutKey.length <= 1024;
}

/** Preserve decoded pixels; undo the precise prototype-content crop and letterbox. */
export function createArSegMask(
  mask: { width: number; height: number; data: Uint8Array;
    probabilities?: Float32Array; probabilityThreshold?: number } | undefined,
  mapping: ArSegMaskMapping,
): ArSegMask | undefined {
  if (!mask || !Object.values(mapping).every(Number.isFinite) ||
      !sourceDimension(mapping.originalWidth) || !sourceDimension(mapping.originalHeight) ||
      !sourceDimension(mapping.prototypeWidth) || !sourceDimension(mapping.prototypeHeight) ||
      mapping.inputSize <= 0 || mapping.resizedWidth <= 0 || mapping.resizedHeight <= 0 ||
      mapping.padLeft < 0 || mapping.padTop < 0 ||
      mapping.padLeft + mapping.resizedWidth > mapping.inputSize ||
      mapping.padTop + mapping.resizedHeight > mapping.inputSize) return undefined;
  const minX = Math.max(0, Math.min(mapping.prototypeWidth - 1,
    Math.floor(mapping.padLeft / mapping.inputSize * mapping.prototypeWidth)));
  const minY = Math.max(0, Math.min(mapping.prototypeHeight - 1,
    Math.floor(mapping.padTop / mapping.inputSize * mapping.prototypeHeight)));
  const maxX = Math.max(minX + 1, Math.min(mapping.prototypeWidth,
    Math.ceil((mapping.padLeft + mapping.resizedWidth) / mapping.inputSize * mapping.prototypeWidth)));
  const maxY = Math.max(minY + 1, Math.min(mapping.prototypeHeight,
    Math.ceil((mapping.padTop + mapping.resizedHeight) / mapping.inputSize * mapping.prototypeHeight)));
  if (mask.width !== maxX - minX || mask.height !== maxY - minY) return undefined;
  const scaleX = mapping.inputSize / mapping.prototypeWidth * mapping.originalWidth / mapping.resizedWidth;
  const scaleY = mapping.inputSize / mapping.prototypeHeight * mapping.originalHeight / mapping.resizedHeight;
  const mapped: ArSegMask = {
    width: mask.width,
    height: mask.height,
    data: mask.data,
    originX: (minX * mapping.inputSize / mapping.prototypeWidth - mapping.padLeft) *
      mapping.originalWidth / mapping.resizedWidth,
    originY: (minY * mapping.inputSize / mapping.prototypeHeight - mapping.padTop) *
      mapping.originalHeight / mapping.resizedHeight,
    scaleX, scaleY,
    sourceWidth: mapping.originalWidth,
    sourceHeight: mapping.originalHeight,
  };
  if (mask.probabilities instanceof Float32Array && mask.probabilities.length === mask.data.length &&
      mask.probabilityThreshold !== undefined) mapped.probabilityThreshold = mask.probabilityThreshold;
  return mapped;
}

export function hasUsableArSegMask(
  mask: ArSegMask | undefined,
  sourceWidth?: number,
  sourceHeight?: number,
): mask is ArSegMask {
  if (!mask || !sourceDimension(mask.width) || !sourceDimension(mask.height) ||
      mask.width * mask.height > 4_194_304 || !(mask.data instanceof Uint8Array) ||
      mask.data.length !== mask.width * mask.height ||
      !sourceDimension(mask.sourceWidth) || !sourceDimension(mask.sourceHeight) ||
      (sourceWidth !== undefined && mask.sourceWidth !== sourceWidth) ||
      (sourceHeight !== undefined && mask.sourceHeight !== sourceHeight) ||
      ![mask.originX, mask.originY, mask.scaleX, mask.scaleY].every(Number.isFinite) ||
      mask.scaleX <= 0 || mask.scaleY <= 0) return false;
  for (let index = 0; index < mask.data.length; index += 1) {
    if (!mask.data[index]) continue;
    const column = index % mask.width;
    const row = Math.floor(index / mask.width);
    // Match the source-clipped rectangles used for rendering. A border cell can
    // have visible area even when its center lies in the letterbox padding.
    if (Math.max(0, mask.originX + column * mask.scaleX) <
        Math.min(mask.sourceWidth, mask.originX + (column + 1) * mask.scaleX) &&
        Math.max(0, mask.originY + row * mask.scaleY) <
        Math.min(mask.sourceHeight, mask.originY + (row + 1) * mask.scaleY)) return true;
  }
  return false;
}

export interface ArSegEvidenceLike extends ArSegFrameIdentity {
  instances: readonly { mask?: ArSegMask }[];
  available?: boolean;
}

export interface ArSegEvidenceOptions {
  nowMs: number;
  /** Supply only when admitting a newly completed response, not when redrawing it. */
  lastAcceptedSequence?: number;
  maxAgeMs?: number;
}

export type ArSegEvidenceRejection = "invalid_identity" | "session" | "layout" | "source_size" |
  "sequence" | "future" | "expired" | "unavailable" | "empty_mask";

/** Pure admission check: it never advances capture time or renews rejected evidence. */
export function getArSegEvidenceRejectionReason(
  evidence: ArSegEvidenceLike,
  current: ArSegFrameIdentity,
  options: ArSegEvidenceOptions,
): ArSegEvidenceRejection | null {
  const maxAgeMs = options.maxAgeMs ?? 150;
  if (!isArSegFrameIdentityValid(evidence) || !isArSegFrameIdentityValid(current) ||
      !Number.isFinite(options.nowMs) || options.nowMs < 0 ||
      !Number.isFinite(maxAgeMs) || maxAgeMs <= 0 || maxAgeMs > 150 ||
      (options.lastAcceptedSequence !== undefined &&
        (!Number.isSafeInteger(options.lastAcceptedSequence) || options.lastAcceptedSequence < 0))) {
    return "invalid_identity";
  }
  if (evidence.sessionEpoch !== current.sessionEpoch) return "session";
  if (evidence.layoutKey !== current.layoutKey) return "layout";
  if (evidence.sourceWidth !== current.sourceWidth || evidence.sourceHeight !== current.sourceHeight) {
    return "source_size";
  }
  if (evidence.sequence > current.sequence ||
      (options.lastAcceptedSequence !== undefined && evidence.sequence <= options.lastAcceptedSequence)) {
    return "sequence";
  }
  if (evidence.capturedAt > current.capturedAt || evidence.capturedAt > options.nowMs ||
      evidence.mediaTime > current.mediaTime || current.capturedAt > options.nowMs) return "future";
  if (options.nowMs - evidence.capturedAt > maxAgeMs ||
      (current.mediaTime - evidence.mediaTime) * 1000 > maxAgeMs) return "expired";
  if (evidence.available === false) return "unavailable";
  if (!Array.isArray(evidence.instances) || !evidence.instances.some(instance =>
    instance && hasUsableArSegMask(instance.mask, current.sourceWidth, current.sourceHeight),
  )) return "empty_mask";
  return null;
}

export function isArSegEvidenceCurrent(
  evidence: ArSegEvidenceLike,
  current: ArSegFrameIdentity,
  options: ArSegEvidenceOptions,
): boolean {
  return getArSegEvidenceRejectionReason(evidence, current, options) === null;
}
