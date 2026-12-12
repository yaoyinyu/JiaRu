import {
  prepareImageMotionSourceFrame,
  prepareImageMotionTarget,
  estimatePreparedImageTranslation,
  rgbaLuminance,
  type ArImageMotionBounds,
  type ArImageMotionResult,
  type ArImageMotionTarget,
} from "./ar-image-motion.ts";
import {
  copyArSegFrameIdentity,
  isArSegFrameIdentityValid,
  type ArSegFrameIdentity,
} from "./ar-seg-mask.ts";

export const AR_IMAGE_MOTION_MAX_AGE_MS = 150;
export const AR_IMAGE_MOTION_MAX_PIXELS = 4_194_304;
export const AR_IMAGE_MOTION_MAX_SOURCES = 2;
export const AR_IMAGE_MOTION_MAX_SOURCE_BYTES = 64 * 1024 * 1024;
export const AR_IMAGE_MOTION_MAX_TARGETS = 10;

export interface ArImageMotionRegion {
  key: string;
  bounds: ArImageMotionBounds;
}

interface MotionRequestBase {
  id: number;
  generation: number;
  source: ArSegFrameIdentity;
  rgba: Uint8Array | Uint8ClampedArray;
}

export type ArImageMotionWorkerRequest =
  | (MotionRequestBase & { type: "prepare"; regions: ArImageMotionRegion[] })
  | (MotionRequestBase & { type: "estimate"; current: ArSegFrameIdentity; keys: string[] });

export interface ArImageMotionWorkerPrune {
  type: "prune";
  generation: number;
  sources: ArSegFrameIdentity[];
}

export type ArImageMotionWorkerResponse = {
  id: number;
  generation: number;
  source: ArSegFrameIdentity;
} & (
  | { type: "prepared"; keys: string[]; retained: ArSegFrameIdentity[] }
  | { type: "estimated"; current: ArSegFrameIdentity; results: { key: string; motion: ArImageMotionResult }[] }
  | { type: "rejected"; reason: "invalid_request" | "missing_source" | "duplicate_source" | "computation_failed" }
);

export function sameArImageMotionFrame(a: ArSegFrameIdentity, b: ArSegFrameIdentity): boolean {
  return isArSegFrameIdentityValid(a) && isArSegFrameIdentityValid(b) &&
    (Object.keys(copyArSegFrameIdentity(a)) as (keyof ArSegFrameIdentity)[]).every(key => a[key] === b[key]);
}

export function validArImageMotionFrame(frame: ArSegFrameIdentity): boolean {
  return isArSegFrameIdentityValid(frame) && frame.sourceWidth >= 32 && frame.sourceHeight >= 32 &&
    frame.sourceWidth * frame.sourceHeight <= AR_IMAGE_MOTION_MAX_PIXELS;
}

export function validArImageMotionKeys(keys: readonly string[]): boolean {
  return Array.isArray(keys) && keys.length > 0 && keys.length <= AR_IMAGE_MOTION_MAX_TARGETS &&
    keys.every(key => typeof key === "string" && key.length > 0 && key.length <= 128) &&
    new Set(keys).size === keys.length;
}

export function validArImageMotionRegions(regions: readonly ArImageMotionRegion[], frame: ArSegFrameIdentity): boolean {
  return Array.isArray(regions) && validArImageMotionKeys(regions.map(region => region?.key)) &&
    regions.every(region => {
      const box = region?.bounds;
      return box && [box.x, box.y, box.width, box.height].every(Number.isFinite) &&
        box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0 &&
        box.x + box.width <= frame.sourceWidth && box.y + box.height <= frame.sourceHeight;
    });
}

function validPixels(pixels: Uint8Array | Uint8ClampedArray, frame: ArSegFrameIdentity): boolean {
  return (pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray) &&
    pixels.length === frame.sourceWidth * frame.sourceHeight * 4;
}

/** Worker内只保留两份源像素和特征；像素不写盘、不发送网络。 */
export function createArImageMotionEngine() {
  const sources = new Map<number, {
    identity: ArSegFrameIdentity;
    targets: Map<string, ArImageMotionTarget>;
    bytes: number;
  }>();
  let generation: number | undefined;
  let context: ArSegFrameIdentity | undefined;

  function clear() {
    sources.clear();
    generation = undefined;
    context = undefined;
  }

  function handle(request: ArImageMotionWorkerRequest): ArImageMotionWorkerResponse {
    const base = { id: request.id, generation: request.generation, source: copyArSegFrameIdentity(request.source) };
    const reject = (reason: "invalid_request" | "missing_source" | "duplicate_source" | "computation_failed"): ArImageMotionWorkerResponse =>
      ({ ...base, type: "rejected", reason });
    if (!Number.isSafeInteger(request.id) || request.id < 0 || !Number.isSafeInteger(request.generation) || request.generation < 0 ||
        !validArImageMotionFrame(request.source)) return reject("invalid_request");
    if (generation !== undefined && request.generation !== generation) return reject("invalid_request");
    if (context && (request.source.sessionEpoch !== context.sessionEpoch || request.source.layoutKey !== context.layoutKey ||
        request.source.sourceWidth !== context.sourceWidth || request.source.sourceHeight !== context.sourceHeight)) return reject("invalid_request");
    generation = request.generation;
    context ??= copyArSegFrameIdentity(request.source);
    try {
      if (request.type === "prepare") {
        if (!validArImageMotionRegions(request.regions, request.source) || !validPixels(request.rgba, request.source)) return reject("invalid_request");
        if (sources.has(request.source.sequence)) return reject("duplicate_source");
        const bytes = request.source.sourceWidth * request.source.sourceHeight * 8;
        // 先释放被替换源的引用，再分配新源及临时采样数组。
        while (sources.size >= AR_IMAGE_MOTION_MAX_SOURCES ||
            [...sources.values()].reduce((sum, source) => sum + source.bytes, bytes) > AR_IMAGE_MOTION_MAX_SOURCE_BYTES) {
          const oldest = sources.keys().next().value;
          if (oldest === undefined) return reject("invalid_request");
          sources.delete(oldest);
        }
        const frame = prepareImageMotionSourceFrame(rgbaLuminance(request.rgba, request.source.sourceWidth, request.source.sourceHeight),
          request.source.sourceWidth, request.source.sourceHeight);
        const targets = new Map(request.regions.map(region => [region.key, prepareImageMotionTarget(frame, region.bounds)]));
        sources.set(request.source.sequence, { identity: copyArSegFrameIdentity(request.source), targets, bytes });
        return { ...base, type: "prepared", keys: [...targets.keys()], retained: [...sources.values()].map(source => copyArSegFrameIdentity(source.identity)) };
      }
      if (request.type !== "estimate" || !validArImageMotionFrame(request.current) ||
          !validArImageMotionKeys(request.keys) || !validPixels(request.rgba, request.current) ||
          request.current.sessionEpoch !== request.source.sessionEpoch || request.current.layoutKey !== request.source.layoutKey ||
          request.current.sourceWidth !== request.source.sourceWidth || request.current.sourceHeight !== request.source.sourceHeight ||
          request.current.sequence < request.source.sequence || request.current.mediaTime < request.source.mediaTime ||
          request.current.capturedAt < request.source.capturedAt ||
          (request.current.mediaTime - request.source.mediaTime) * 1000 > AR_IMAGE_MOTION_MAX_AGE_MS ||
          request.current.capturedAt - request.source.capturedAt > AR_IMAGE_MOTION_MAX_AGE_MS) return reject("invalid_request");
      const source = sources.get(request.source.sequence);
      if (!source || !sameArImageMotionFrame(source.identity, request.source) || request.keys.some(key => !source.targets.has(key))) return reject("missing_source");
      const current = rgbaLuminance(request.rgba, request.current.sourceWidth, request.current.sourceHeight);
      return { ...base, type: "estimated", current: copyArSegFrameIdentity(request.current),
        results: request.keys.map(key => ({ key, motion: estimatePreparedImageTranslation(source.targets.get(key)!, current) })) };
    } catch {
      sources.clear();
      return reject("computation_failed");
    }
  }

  function prune(message: ArImageMotionWorkerPrune) {
    if (message.generation !== generation || !Array.isArray(message.sources) || message.sources.length > AR_IMAGE_MOTION_MAX_SOURCES) return;
    for (const frame of message.sources) {
      if (!validArImageMotionFrame(frame)) continue;
      const source = sources.get(frame.sequence);
      if (source && sameArImageMotionFrame(source.identity, frame)) sources.delete(frame.sequence);
    }
  }

  return { handle, clear, prune };
}
