import { copyArSegFrameIdentity, type ArSegFrameIdentity } from "./ar-seg-mask.ts";
import { createArImageMotionWorkerPool } from "./ar-image-motion-worker-pool.ts";
import {
  createArImageMotionSession,
  type ArImageMotionSessionOptions,
  type ArImageMotionSessionRejection,
  type ArImageMotionSessionResult,
  type ArImageMotionPrepareRequest,
} from "./ar-image-motion-session.ts";
import {
  AR_IMAGE_MOTION_MAX_AGE_MS,
  sameArImageMotionFrame,
  validArImageMotionFrame,
  validArImageMotionRegions,
  type ArImageMotionRegion,
} from "./ar-image-motion-worker.ts";

type Slot = {
  session: ReturnType<typeof createArImageMotionSession>;
  source?: Readonly<ArSegFrameIdentity>;
  task?: "prepare" | "estimate";
  revision: number;
};

export interface ArImageMotionPipelineOptions extends ArImageMotionSessionOptions {
  /** 额外显式启用；仅复用已确认清空且无在途计算的线程。 */
  reuseIdleWorkers?: boolean;
}

/** 默认关闭的有界候选：两个单源槽，最多一项准备与一项匹配，不排队保存像素。 */
export function createArImageMotionPipeline(options: ArImageMotionPipelineOptions = {}) {
  const now = options.now ?? (() => performance.now());
  const enabled = options.enabled === true;
  const pool = options.reuseIdleWorkers === true ? createArImageMotionWorkerPool(options.workerFactory) : undefined;
  const createSession = () => createArImageMotionSession({ ...options, signal: undefined,
    workerFactory: pool ? () => pool.acquire() : options.workerFactory });
  const slots: Slot[] = Array.from({ length: 2 }, () => ({
    session: createSession(), revision: 0,
  }));
  const observed = new Map<number, Readonly<ArSegFrameIdentity>>();
  let active: Readonly<ArSegFrameIdentity> | undefined;
  let watermark: Readonly<ArSegFrameIdentity> | undefined;
  let closed = false;
  const refused = (reason: ArImageMotionSessionRejection): ArImageMotionSessionResult => ({ ok: false, reason });

  function clearSlot(slot: Slot) {
    slot.revision++;
    slot.source = undefined;
    slot.task = undefined;
    if (!closed) slot.session.reset();
    slot.session.close();
    if (!closed) slot.session = createSession();
  }

  function reset() {
    for (const slot of slots) clearSlot(slot);
    pool?.reset();
    observed.clear();
    active = undefined;
  }

  function close() {
    if (closed) return;
    closed = true;
    options.signal?.removeEventListener("abort", close);
    reset();
    for (const slot of slots) slot.session.close();
    pool?.close();
  }

  options.signal?.addEventListener("abort", close, { once: true });
  if (options.signal?.aborted) close();

  function observe(frame: ArSegFrameIdentity): boolean {
    if (closed || !enabled || !validArImageMotionFrame(frame)) return false;
    const at = now();
    if (!Number.isFinite(at) || at < frame.capturedAt || at - frame.capturedAt > AR_IMAGE_MOTION_MAX_AGE_MS) return false;
    if (active && sameArImageMotionFrame(active, frame)) return true;
    if (watermark && (frame.sessionEpoch < watermark.sessionEpoch ||
        (frame.sessionEpoch === watermark.sessionEpoch && (frame.sequence <= watermark.sequence ||
          frame.mediaTime <= watermark.mediaTime || frame.capturedAt < watermark.capturedAt)))) return false;
    if (watermark && (frame.sessionEpoch !== watermark.sessionEpoch || frame.layoutKey !== watermark.layoutKey ||
        frame.sourceWidth !== watermark.sourceWidth || frame.sourceHeight !== watermark.sourceHeight)) reset();
    if (!slots.every(slot => slot.session.observe(frame))) return false;
    active = Object.freeze(copyArSegFrameIdentity(frame));
    watermark = active;
    observed.set(frame.sequence, active);
    for (const [key, identity] of observed) if (at - identity.capturedAt > AR_IMAGE_MOTION_MAX_AGE_MS) observed.delete(key);
    while (observed.size > 16) observed.delete(observed.keys().next().value!);
    return true;
  }

  function admission(source: ArSegFrameIdentity): ArImageMotionSessionRejection | null {
    if (closed) return "closed";
    if (!enabled) return "disabled";
    const at = now();
    if (!active || !validArImageMotionFrame(source) || !Number.isFinite(at) || at < 0) return "invalid_identity";
    if (source.sessionEpoch !== active.sessionEpoch || source.layoutKey !== active.layoutKey ||
        source.sourceWidth !== active.sourceWidth || source.sourceHeight !== active.sourceHeight) return "context";
    if (source.sequence > active.sequence) return "sequence";
    if (source.capturedAt > active.capturedAt || source.capturedAt > at || source.mediaTime > active.mediaTime) return "future";
    if (at - source.capturedAt > AR_IMAGE_MOTION_MAX_AGE_MS ||
        (active.mediaTime - source.mediaTime) * 1000 > AR_IMAGE_MOTION_MAX_AGE_MS) return "expired";
    return null;
  }

  function readySlots() {
    return slots.filter(slot => slot.source && slot.session.retainedSources === 1 && !admission(slot.source));
  }

  async function run(slot: Slot, task: "prepare" | "estimate", source: ArSegFrameIdentity,
    dispatch: () => Promise<ArImageMotionSessionResult>) {
    const revision = slot.revision;
    slot.task = task;
    if (task === "prepare") slot.source = Object.freeze(copyArSegFrameIdentity(source));
    try {
      const result = await dispatch();
      // reset/abort后，旧任务的收尾不得清除后续任务或复活旧源。
      if (slot.revision === revision) {
        if (!result.ok && task === "prepare") slot.source = undefined;
        if (!slot.session.retainedSources) slot.source = undefined;
      }
      return result;
    } finally {
      if (slot.revision === revision) slot.task = undefined;
    }
  }

  function prepare(source: ArSegFrameIdentity, rgba: Uint8Array | Uint8ClampedArray,
    regions: readonly ArImageMotionRegion[]): Promise<ArImageMotionSessionResult> {
    const rejection = admission(source);
    if (rejection) return Promise.resolve(refused(rejection));
    const identity = observed.get(source.sequence);
    if (!identity || !sameArImageMotionFrame(identity, source)) return Promise.resolve(refused("invalid_identity"));
    if (!validArImageMotionRegions(regions, source)) return Promise.resolve(refused("invalid_regions"));
    if (!(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
        rgba.length !== source.sourceWidth * source.sourceHeight * 4) return Promise.resolve(refused("invalid_pixels"));
    if (slots.some(slot => slot.source && sameArImageMotionFrame(slot.source, source) &&
        (slot.task || slot.session.retainedSources))) return Promise.resolve(refused("duplicate_source"));
    if (slots.some(slot => slot.task === "prepare")) return Promise.resolve(refused("busy"));
    const slot = slots.filter(slot => !slot.task && !slot.session.busy)
      .sort((a, b) => (a.session.retainedSources ? a.source!.capturedAt : -1) -
        (b.session.retainedSources ? b.source!.capturedAt : -1))[0];
    if (!slot) return Promise.resolve(refused("busy"));
    // 每槽准备前先释放旧源，整个协调器最多两份源数组（64MiB），不复制ready源。
    clearSlot(slot);
    // 只重放已经观察过且仍在期限内的身份，不保存或补读任何旧帧像素。
    for (const frame of observed.values()) slot.session.observe(frame);
    return run(slot, "prepare", source, () => slot.session.prepare(source, rgba, regions));
  }

  function prepareRequest(request: ArImageMotionPrepareRequest) {
    return prepare(request.source, request.rgba, request.regions);
  }

  function estimate(source: ArSegFrameIdentity, current: ArSegFrameIdentity,
    rgba: Uint8Array | Uint8ClampedArray, keys: readonly string[]): Promise<ArImageMotionSessionResult> {
    const rejection = admission(source);
    if (rejection) return Promise.resolve(refused(rejection));
    if (!active || !sameArImageMotionFrame(active, current)) return Promise.resolve(refused("superseded"));
    if (slots.some(slot => slot.task === "estimate")) return Promise.resolve(refused("busy"));
    const slot = readySlots().find(slot => slot.source && sameArImageMotionFrame(slot.source, source));
    if (!slot) return Promise.resolve(refused("missing_source"));
    if (slot.task || slot.session.busy) return Promise.resolve(refused("busy"));
    return run(slot, "estimate", source, () => slot.session.estimate(source, current, rgba, keys));
  }

  return { observe, prepare, prepareRequest, estimate, reset, close,
    get readySources() { return readySlots().filter(slot => !slot.task && !slot.session.busy)
      .map(slot => slot.source!).sort((a, b) => b.capturedAt - a.capturedAt); },
    get retainedSources() { return slots.reduce((sum, slot) => sum + slot.session.retainedSources, 0); },
    get preparing() { return slots.some(slot => slot.task === "prepare"); },
    get estimating() { return slots.some(slot => slot.task === "estimate"); },
  };
}
