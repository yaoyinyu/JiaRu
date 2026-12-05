import { getArSegEvidenceRejectionReason, hasUsableArSegMask, type ArSegFrameIdentity } from "./ar-seg-mask.ts";
import { AR_SEG_MIN_SCORE } from "./ar-seg-keyframe.ts";
import { normalizeHalfTurnAngle } from "./nail-texture-recognition/mask-orientation.ts";
import type { ArSegKeyframeResponse, NailCoarseInstance } from "./nail-texture-recognition/stage-a-coarse.ts";

const ANONYMOUS_MAX_AGE_MS = 150;
const ANONYMOUS_MAX_SCALE = 1.33;
const ANONYMOUS_MIN_SCALE = 0.75;
const ANONYMOUS_MAX_ROTATION_RAD = 25 * Math.PI / 180;
const ANONYMOUS_MAX_DISPLACEMENT_RATIO = 0.75;

export interface ArAnonymousNailSample extends ArSegFrameIdentity {
  cx: number;
  cy: number;
  width: number;
  height: number;
  angle: number;
  instance: NailCoarseInstance;
  path: Path2D;
}

export interface ArAnonymousNailTrack {
  previous?: ArAnonymousNailSample;
  current: ArAnonymousNailSample;
}

export interface ArAnonymousNailOptions {
  nowMs: number;
  handCount: number;
  sourceTargetCount: number;
  availablePathCount: number;
  mode: string;
  colors: readonly string[];
}

export interface ArAnonymousNailCanvasTransform {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export interface ArAnonymousNailRender {
  color: string;
  sourceTransform: ArAnonymousNailCanvasTransform;
  path: Path2D;
}

export function arAnonymousMasksOverlap(a: NonNullable<NailCoarseInstance["mask"]>, b: NonNullable<NailCoarseInstance["mask"]>) {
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

/** Keep one anonymous local target only when consecutive masks overlap in source pixels. */
export function advanceArAnonymousNailTrack(
  previous: ArAnonymousNailTrack | undefined,
  response: ArSegKeyframeResponse,
  current: ArSegFrameIdentity,
  options: { nowMs: number; sourceTargetCount: number; path?: Path2D },
): ArAnonymousNailTrack | undefined {
  if (!response || !current || !options || options.sourceTargetCount !== 0 || !options.path ||
      response.instances.length !== 1 ||
      getArSegEvidenceRejectionReason(response, current, { nowMs: options.nowMs }) !== null) return undefined;
  const instance = response.instances[0];
  if (!instance || ![instance.cx, instance.cy, instance.w, instance.h, instance.angle, instance.score]
    .every(Number.isFinite) || instance.w <= 0 || instance.h <= 0 || instance.score < AR_SEG_MIN_SCORE ||
      instance.score > 1 || !hasUsableArSegMask(instance.mask, response.sourceWidth, response.sourceHeight)) return undefined;

  const sample: ArAnonymousNailSample = {
    sessionEpoch: response.sessionEpoch,
    sequence: response.sequence,
    mediaTime: response.mediaTime,
    capturedAt: response.capturedAt,
    sourceWidth: response.sourceWidth,
    sourceHeight: response.sourceHeight,
    layoutKey: response.layoutKey,
    cx: instance.cx * response.sourceWidth,
    cy: instance.cy * response.sourceHeight,
    width: instance.w * response.sourceWidth,
    height: instance.h * response.sourceHeight,
    angle: instance.angle,
    instance,
    path: options.path,
  };
  if (!previous || previous.current.sessionEpoch !== sample.sessionEpoch ||
      previous.current.layoutKey !== sample.layoutKey || previous.current.sourceWidth !== sample.sourceWidth ||
      previous.current.sourceHeight !== sample.sourceHeight || sample.sequence <= previous.current.sequence ||
      sample.mediaTime <= previous.current.mediaTime || sample.capturedAt <= previous.current.capturedAt) {
    return { current: sample };
  }
  const gapMs = (sample.mediaTime - previous.current.mediaTime) * 1000;
  if (gapMs > ANONYMOUS_MAX_AGE_MS || !previous.current.instance.mask ||
      !instance.mask || !arAnonymousMasksOverlap(previous.current.instance.mask, instance.mask)) return { current: sample };
  return { previous: previous.current, current: sample };
}

/** Admit a projected anonymous preview only after two overlapping source masks agree. */
export function getArAnonymousNailRender(
  response: ArSegKeyframeResponse,
  current: ArSegFrameIdentity,
  options: ArAnonymousNailOptions,
  track: ArAnonymousNailTrack | undefined,
): ArAnonymousNailRender | null {
  if (!response || !current || !options || !track || !track.previous || options.handCount !== 0 ||
      options.sourceTargetCount !== 0 || options.availablePathCount !== 1 || options.mode !== "color" ||
      !Array.isArray(options.colors) || options.colors.length !== 5 ||
      !options.colors.every(color => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) ||
      !options.colors.every(color => color.toLowerCase() === options.colors[0].toLowerCase()) ||
      response.instances.length !== 1 || !Number.isFinite(response.instances[0].score) ||
      response.instances[0].score < AR_SEG_MIN_SCORE || response.instances[0].score > 1 ||
      track.current.sequence !== response.sequence || track.current.capturedAt !== response.capturedAt ||
      track.current.sessionEpoch !== response.sessionEpoch || track.current.layoutKey !== response.layoutKey ||
      getArSegEvidenceRejectionReason(response, current, { nowMs: options.nowMs }) !== null) return null;

  const sampleIntervalMs = (track.current.mediaTime - track.previous.mediaTime) * 1000;
  const elapsedMs = (current.mediaTime - track.current.mediaTime) * 1000;
  if (!Number.isFinite(sampleIntervalMs) || sampleIntervalMs <= 0 || sampleIntervalMs > ANONYMOUS_MAX_AGE_MS ||
      !Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs > ANONYMOUS_MAX_AGE_MS) return null;

  const widthRatio = track.current.width / track.previous.width;
  const heightRatio = track.current.height / track.previous.height;
  if (![widthRatio, heightRatio].every(value => Number.isFinite(value) && value > 0)) return null;
  const anisotropy = widthRatio / heightRatio;
  if (!Number.isFinite(anisotropy) || anisotropy < ANONYMOUS_MIN_SCALE || anisotropy > ANONYMOUS_MAX_SCALE) return null;
  const scale = Math.pow(Math.sqrt(widthRatio * heightRatio), elapsedMs / sampleIntervalMs);
  // Stage-A reports an undirected principal axis: +89 and -89 degrees are two degrees apart.
  const rotation = normalizeHalfTurnAngle(track.current.angle - track.previous.angle) * elapsedMs / sampleIntervalMs;
  const offsetX = (track.current.cx - track.previous.cx) * elapsedMs / sampleIntervalMs;
  const offsetY = (track.current.cy - track.previous.cy) * elapsedMs / sampleIntervalMs;
  if (!Number.isFinite(scale) || scale < ANONYMOUS_MIN_SCALE || scale > ANONYMOUS_MAX_SCALE ||
      Math.abs(rotation) > ANONYMOUS_MAX_ROTATION_RAD ||
      Math.hypot(offsetX, offsetY) > Math.max(track.current.width, track.current.height) * ANONYMOUS_MAX_DISPLACEMENT_RATIO) {
    return null;
  }
  const cosine = Math.cos(rotation) * scale;
  const sine = Math.sin(rotation) * scale;
  return {
    color: options.colors[0],
    path: track.current.path,
    sourceTransform: {
      a: cosine, b: sine, c: -sine, d: cosine,
      e: track.current.cx + offsetX - cosine * track.current.cx + sine * track.current.cy,
      f: track.current.cy + offsetY - sine * track.current.cx - cosine * track.current.cy,
    },
  };
}

export function composeArAnonymousNailTransform(
  source: ArAnonymousNailCanvasTransform,
  video: { scale: number; offsetX: number; offsetY: number },
): ArAnonymousNailCanvasTransform {
  return {
    a: video.scale * source.a,
    b: video.scale * source.b,
    c: video.scale * source.c,
    d: video.scale * source.d,
    e: video.scale * source.e + video.offsetX,
    f: video.scale * source.f + video.offsetY,
  };
}

export interface ArAnonymousNailCanvasContext {
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  fill(path: Path2D): void;
  fillStyle: string | CanvasGradient | CanvasPattern;
}

export function paintArAnonymousNailPaths(
  context: ArAnonymousNailCanvasContext,
  paths: readonly Path2D[],
  color: string,
  transform: ArAnonymousNailCanvasTransform,
): boolean {
  if (paths.length !== 1 || !color || !Object.values(transform).every(Number.isFinite)) return false;
  context.save();
  try {
    context.setTransform(transform.a, transform.b, transform.c, transform.d, transform.e, transform.f);
    context.fillStyle = color;
    context.fill(paths[0]);
    return true;
  } finally {
    context.restore();
  }
}
