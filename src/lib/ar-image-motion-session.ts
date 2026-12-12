import { copyArSegFrameIdentity, type ArSegFrameIdentity } from "./ar-seg-mask.ts";
import {
  AR_IMAGE_MOTION_MAX_AGE_MS,
  AR_IMAGE_MOTION_MAX_SOURCES,
  sameArImageMotionFrame,
  validArImageMotionFrame,
  validArImageMotionKeys,
  validArImageMotionRegions,
  type ArImageMotionRegion,
  type ArImageMotionWorkerRequest,
  type ArImageMotionWorkerResponse,
  type ArImageMotionWorkerPrune,
} from "./ar-image-motion-worker.ts";
import type { ArImageMotionBounds, ArImageMotionResult } from "./ar-image-motion.ts";
export type { ArImageMotionBounds } from "./ar-image-motion.ts";

export type ArImageMotionSessionRejection = "disabled" | "closed" | "invalid_identity" | "context" | "sequence" |
  "future" | "expired" | "busy" | "missing_source" | "duplicate_source" | "invalid_regions" | "invalid_pixels" |
  "cancelled" | "superseded" | "unavailable" | "invalid_response" | "computation_failed";
export type ArImageMotionSessionResult = { ok: false; reason: ArImageMotionSessionRejection } | {
  ok: true;
  source: Readonly<ArSegFrameIdentity>;
  current?: Readonly<ArSegFrameIdentity>;
  results?: readonly { key: string; motion: ArImageMotionResult }[];
};

export interface ArImageMotionSessionOptions {
  /** 未显式启用时既不创建Worker，也不复制像素。 */
  enabled?: boolean;
  now?: () => number;
  signal?: AbortSignal;
  workerFactory?: () => Worker;
}

export interface ArImageMotionPrepareRequest {
  source: ArSegFrameIdentity;
  rgba: Uint8Array | Uint8ClampedArray;
  regions: readonly ArImageMotionRegion[];
}

type ReadySource = { identity: ArSegFrameIdentity; keys: string[]; bounds: ReadonlyMap<string, Readonly<ArImageMotionBounds>> };
type Pending = {
  request: ArImageMotionWorkerRequest;
  resolve: (result: ArImageMotionSessionResult) => void;
  timer?: ReturnType<typeof setTimeout>;
};

/** 独立候选接口。source/current必须来自对应的真实捕获帧，调用方不得用直播画面补读旧帧。 */
export function createArImageMotionSession(options: ArImageMotionSessionOptions = {}) {
  const now = options.now ?? (() => performance.now());
  const enabled = options.enabled === true;
  const sources = new Map<number, ReadySource>();
  const observed = new Map<number, ArSegFrameIdentity>();
  let worker: Worker | undefined;
  let active: ArSegFrameIdentity | undefined;
  let watermark: ArSegFrameIdentity | undefined;
  let pending: Pending | undefined;
  let cached: { source: ArSegFrameIdentity; current: ArSegFrameIdentity; keys: string[]; result: ArImageMotionSessionResult } | undefined;
  let generation = 0;
  let nextId = 0;
  let closed = false;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const refused = (reason: ArImageMotionSessionRejection): ArImageMotionSessionResult => ({ ok: false, reason });

  function finish(result: ArImageMotionSessionResult) {
    const task = pending;
    if (!task) return;
    pending = undefined;
    clearTimeout(task.timer);
    task.resolve(result);
  }

  function reset(reason: ArImageMotionSessionRejection = "cancelled") {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
    generation++;
    const retired = worker;
    worker = undefined;
    retired?.terminate();
    sources.clear();
    observed.clear();
    cached = undefined;
    active = undefined;
    finish(refused(reason));
  }

  function close() {
    if (closed) return;
    closed = true;
    options.signal?.removeEventListener("abort", close);
    reset("closed");
  }

  options.signal?.addEventListener("abort", close, { once: true });
  if (options.signal?.aborted) close();

  function releaseExpiredSources() {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
    const expired: ArSegFrameIdentity[] = [];
    for (const [key, source] of sources) if (now() - source.identity.capturedAt > AR_IMAGE_MOTION_MAX_AGE_MS) {
      expired.push(source.identity);sources.delete(key);
      if (cached && sameArImageMotionFrame(cached.source, source.identity)) cached = undefined;
    }
    if (expired.length) {
      if (!sources.size && !pending) { reset("expired"); return; }
      // 控制消息在当前计算结束后清除精确旧源，不取消有效的新源准备。
      const message: ArImageMotionWorkerPrune = { type: "prune", generation, sources: expired.map(copyArSegFrameIdentity) };
      try { worker?.postMessage(message); } catch { reset("unavailable"); return; }
    }
    if (!sources.size) return;
    const oldest = Math.min(...[...sources.values()].map(source => source.identity.capturedAt));
    expiryTimer = setTimeout(releaseExpiredSources, Math.max(1, oldest + AR_IMAGE_MOTION_MAX_AGE_MS - now() + 1));
  }

  function admission(source: ArSegFrameIdentity, current = active): ArImageMotionSessionRejection | null {
    if (closed) return "closed";
    if (!enabled) return "disabled";
    const at = now();
    if (!validArImageMotionFrame(source) || !current || !validArImageMotionFrame(current) || !Number.isFinite(at) || at < 0) return "invalid_identity";
    if (source.sessionEpoch !== current.sessionEpoch || source.layoutKey !== current.layoutKey ||
        source.sourceWidth !== current.sourceWidth || source.sourceHeight !== current.sourceHeight) return "context";
    if (source.sequence > current.sequence) return "sequence";
    if (source.capturedAt > current.capturedAt || source.capturedAt > at || current.capturedAt > at || source.mediaTime > current.mediaTime) return "future";
    if (at - source.capturedAt > AR_IMAGE_MOTION_MAX_AGE_MS ||
        (current.mediaTime - source.mediaTime) * 1000 > AR_IMAGE_MOTION_MAX_AGE_MS) return "expired";
    return null;
  }

  function observe(frame: ArSegFrameIdentity): boolean {
    if (closed || !enabled || !validArImageMotionFrame(frame)) return false;
    const at = now();
    if (!Number.isFinite(at) || at < frame.capturedAt || at - frame.capturedAt > AR_IMAGE_MOTION_MAX_AGE_MS) return false;
    if (active && sameArImageMotionFrame(active, frame)) return true;
    if (watermark && (frame.sessionEpoch < watermark.sessionEpoch ||
        (frame.sessionEpoch === watermark.sessionEpoch && (frame.sequence <= watermark.sequence || frame.mediaTime <= watermark.mediaTime ||
          frame.capturedAt < watermark.capturedAt)))) return false;
    if (watermark && (frame.sessionEpoch !== watermark.sessionEpoch || frame.layoutKey !== watermark.layoutKey ||
        frame.sourceWidth !== watermark.sourceWidth || frame.sourceHeight !== watermark.sourceHeight)) reset();
    releaseExpiredSources();
    active = Object.freeze(copyArSegFrameIdentity(frame));
    watermark = active;
    observed.set(active.sequence, active);
    for (const [key, identity] of observed) if (at - identity.capturedAt > AR_IMAGE_MOTION_MAX_AGE_MS) observed.delete(key);
    while (observed.size > 16) observed.delete(observed.keys().next().value!);
    cached = undefined;
    return true;
  }

  function pixelsValid(pixels: Uint8Array | Uint8ClampedArray, frame: ArSegFrameIdentity): boolean {
    return (pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray) && pixels.length === frame.sourceWidth * frame.sourceHeight * 4;
  }

  function validMotion(motion: ArImageMotionResult, bounds: Readonly<ArImageMotionBounds> | undefined): boolean {
    if (!motion || !Number.isSafeInteger(motion.features) || motion.features < 0 || motion.features > 20 ||
        !Number.isSafeInteger(motion.matches) || motion.matches < 0 || motion.matches > motion.features) return false;
    if (motion.accepted === false) return ["insufficient_unique_consistent_patches", "nontranslation_or_conflicting_motion", "insufficient_spatial_support",
      "singular_spatial_support", "nonaffine_or_conflicting_motion", "unsupported_affine_scale", "unstable_affine_fit"].includes(motion.reason);
    if (motion.accepted !== true || !bounds || ![motion.a, motion.b, motion.c, motion.d, motion.e, motion.f].every(Number.isFinite)) return false;
    const { a, b, c, d, e, f } = motion;
    const translation = a === 1 && b === 0 && c === 0 && d === 1;
    const determinant = a * d - b * c, trace = a * a + b * b + c * c + d * d;
    const delta = Math.sqrt(Math.max(0, trace * trace - 4 * determinant * determinant));
    const minimumScale = Math.sqrt((trace - delta) / 2), maximumScale = Math.sqrt((trace + delta) / 2);
    if (![determinant, minimumScale, maximumScale].every(Number.isFinite) || determinant <= 0 || minimumScale < .5 || maximumScale > 2) return false;
    if (!translation && (!Number.isFinite(motion.maximumLeaveOneOutCornerChangePx) ||
        motion.maximumLeaveOneOutCornerChangePx! < 0 || motion.maximumLeaveOneOutCornerChangePx! > .25)) return false;
    // 仿射的e/f是全局截距；源区域四角的实际位移才对应原搜索域。
    for (const x of [bounds.x, bounds.x + bounds.width]) for (const y of [bounds.y, bounds.y + bounds.height]) {
      if (Math.abs((a - 1) * x + c * y + e) > 6.5 || Math.abs(b * x + (d - 1) * y + f) > 6.5) return false;
    }
    return Number.isFinite(motion.maximumInlierResidual) &&
      motion.maximumInlierResidual >= 0 && motion.maximumInlierResidual <= 0.5 &&
      motion.matches >= 6 && motion.matches >= motion.features * 0.6 && Number.isSafeInteger(motion.inliers) &&
      motion.inliers >= 6 && motion.inliers <= motion.matches && motion.inliers >= motion.matches * 0.8;
  }

  function onResponse(owned: Worker, data: ArImageMotionWorkerResponse) {
    const task = pending;
    if (closed || worker !== owned || !task || !data || data.id !== task.request.id || data.generation !== generation) return;
    if (!sameArImageMotionFrame(data.source, task.request.source)) { reset("invalid_response"); return; }
    const rejection = admission(task.request.source);
    if (rejection) { reset(rejection); return; }
    if (data.type === "rejected") { reset(data.reason === "missing_source" ? "missing_source" : "computation_failed"); return; }
    if (task.request.type === "prepare" && data.type === "prepared") {
      const keys = task.request.regions.map(region => region.key);
      if (!validArImageMotionKeys(data.keys) || data.keys.length !== keys.length || data.keys.some((key, index) => key !== keys[index]) ||
          !Array.isArray(data.retained) || data.retained.length > AR_IMAGE_MOTION_MAX_SOURCES ||
          !data.retained.some(frame => sameArImageMotionFrame(frame, data.source)) || data.retained.some(frame =>
            !validArImageMotionFrame(frame) || frame.sessionEpoch !== data.source.sessionEpoch || frame.layoutKey !== data.source.layoutKey)) {
        reset("invalid_response"); return;
      }
      for (const [key, source] of sources) if (!data.retained.some(frame => sameArImageMotionFrame(frame, source.identity))) sources.delete(key);
      sources.set(data.source.sequence, { identity: Object.freeze(copyArSegFrameIdentity(data.source)), keys,
        bounds: new Map(task.request.regions.map(region => [region.key, Object.freeze({ ...region.bounds })])) });
      finish({ ok: true, source: Object.freeze(copyArSegFrameIdentity(data.source)) });
      releaseExpiredSources();
      return;
    }
    if (task.request.type !== "estimate" || data.type !== "estimated" || !sameArImageMotionFrame(data.current, task.request.current)) {
      reset("invalid_response"); return;
    }
    if (!active || !sameArImageMotionFrame(task.request.current, active)) { finish(refused("superseded")); return; }
    const requestKeys = task.request.keys;
    if (!Array.isArray(data.results) || data.results.length !== requestKeys.length || data.results.some((result, index) =>
      !result || result.key !== requestKeys[index] || !validMotion(result.motion, sources.get(data.source.sequence)?.bounds.get(result.key)))) { reset("invalid_response"); return; }
    const result: ArImageMotionSessionResult = Object.freeze({ ok: true,
      source: Object.freeze(copyArSegFrameIdentity(data.source)), current: Object.freeze(copyArSegFrameIdentity(data.current)),
      results: Object.freeze(data.results.map(item => Object.freeze({ key: item.key, motion: Object.freeze({ ...item.motion }) }))),
    });
    cached = { source: result.ok ? result.source : task.request.source, current: task.request.current, keys: task.request.keys, result };
    finish(result);
  }

  function dispatch(request: ArImageMotionWorkerRequest): Promise<ArImageMotionSessionResult> {
    return new Promise(resolve => {
      const task: Pending = { request, resolve };
      pending = task;
      try {
        if (!worker) {
          const created = options.workerFactory?.() ?? new Worker(new URL("../workers/ar-image-motion.worker.ts", import.meta.url), { type: "module" });
          worker = created;
          created.onmessage = event => onResponse(created, event.data);
          created.onerror = created.onmessageerror = () => { if (worker === created) reset("unavailable"); };
        }
        const ownedPixels = Uint8ClampedArray.from(request.rgba);
        const transferred = { ...request, rgba: ownedPixels };
        // task只保留身份/区域；转移后此副本不再持有像素内存。
        request.rgba = new Uint8ClampedArray(0);
        const checkDeadline = () => {
          if (pending !== task) return;
          const reason = admission(request.source);
          if (reason) reset(reason);
          else task.timer = setTimeout(checkDeadline, Math.max(1, request.source.capturedAt + AR_IMAGE_MOTION_MAX_AGE_MS - now() + 1));
        };
        task.timer = setTimeout(checkDeadline, Math.max(1, request.source.capturedAt + AR_IMAGE_MOTION_MAX_AGE_MS - now() + 1));
        worker.postMessage(transferred, [ownedPixels.buffer]);
      } catch { reset("unavailable"); }
    });
  }

  function prepare(source: ArSegFrameIdentity, rgba: Uint8Array | Uint8ClampedArray, regions: readonly ArImageMotionRegion[]): Promise<ArImageMotionSessionResult> {
    const rejection = admission(source);
    if (rejection) return Promise.resolve(refused(rejection));
    const identity = observed.get(source.sequence);
    if (!identity || !sameArImageMotionFrame(identity, source)) return Promise.resolve(refused("invalid_identity"));
    if (!validArImageMotionRegions(regions, source)) return Promise.resolve(refused("invalid_regions"));
    if (!pixelsValid(rgba, source)) return Promise.resolve(refused("invalid_pixels"));
    if (pending) return Promise.resolve(refused("busy"));
    if (sources.has(source.sequence)) return Promise.resolve(refused("duplicate_source"));
    return dispatch({ type: "prepare", id: ++nextId, generation, source: Object.freeze(copyArSegFrameIdentity(source)), rgba,
      regions: regions.map(region => ({ key: region.key, bounds: Object.freeze({ ...region.bounds }) })) });
  }

  function prepareRequest(request: ArImageMotionPrepareRequest) {
    return prepare(request.source, request.rgba, request.regions);
  }

  function estimate(source: ArSegFrameIdentity, current: ArSegFrameIdentity, rgba: Uint8Array | Uint8ClampedArray, keys: readonly string[]): Promise<ArImageMotionSessionResult> {
    const rejection = admission(source, current) ?? admission(current);
    if (rejection) return Promise.resolve(refused(rejection));
    if (!active || !sameArImageMotionFrame(current, active)) return Promise.resolve(refused("superseded"));
    const entry = sources.get(source.sequence);
    if (!entry || !sameArImageMotionFrame(entry.identity, source)) return Promise.resolve(refused("missing_source"));
    if (!validArImageMotionKeys(keys) || keys.some(key => !entry.keys.includes(key))) return Promise.resolve(refused("invalid_regions"));
    if (!pixelsValid(rgba, current)) return Promise.resolve(refused("invalid_pixels"));
    if (pending) return Promise.resolve(refused("busy"));
    if (cached && sameArImageMotionFrame(cached.source, source) && sameArImageMotionFrame(cached.current, current) &&
        keys.length === cached.keys.length && keys.every((key, index) => key === cached!.keys[index])) return Promise.resolve(cached.result);
    return dispatch({ type: "estimate", id: ++nextId, generation, source: Object.freeze(copyArSegFrameIdentity(source)),
      current: Object.freeze(copyArSegFrameIdentity(current)), rgba, keys: [...keys] });
  }

  return { observe, prepare, prepareRequest, estimate, reset: () => reset(), close,
    get retainedSources() { return sources.size; }, get busy() { return !!pending; } };
}
