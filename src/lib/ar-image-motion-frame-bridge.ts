import { createArImageMotionPipeline, type ArImageMotionPipelineOptions } from "./ar-image-motion-pipeline.ts";
import {
  AR_IMAGE_MOTION_MAX_AGE_MS,
  sameArImageMotionFrame,
  validArImageMotionFrame,
  type ArImageMotionRegion,
} from "./ar-image-motion-worker.ts";
import type { ArSegFrameIdentity } from "./ar-seg-mask.ts";

type CapturedFrame = {
  identity: Readonly<ArSegFrameIdentity>;
  rgba?: Uint8ClampedArray;
  preparing?: boolean;
  prepared?: boolean;
  estimating?: boolean;
};

export interface ArImageMotionFrameBridgeOptions extends ArImageMotionPipelineOptions {
  /** 页面桥接器使用的时间源；与底层管线保持同一时钟。 */
  now?: () => number;
}

/**
 * 将页面捕获帧与有界运动管线绑定。
 *
 * 页面帧循环可能先提交下一帧再收到上一帧结果，因此这里按完整身份保留
 * 最多两帧，并在准备开始后立即释放源RGBA，只保留可验证的源身份。
 */
export function createArImageMotionFrameBridge(options: ArImageMotionFrameBridgeOptions = {}) {
  const now = options.now ?? (() => performance.now());
  const pipeline = createArImageMotionPipeline(options);
  const entries: CapturedFrame[] = [];
  let preparedSource: Readonly<ArSegFrameIdentity> | undefined;
  let preparedKeys: string[] | undefined;
  let observedContext: Readonly<ArSegFrameIdentity> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let closed = false;

  function clearTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function remove(entry: CapturedFrame) {
    const index = entries.indexOf(entry);
    if (index >= 0) entries.splice(index, 1);
    entry.rgba = undefined;
    entry.preparing = false;
    entry.prepared = false;
    entry.estimating = false;
  }

  function scheduleExpiry() {
    clearTimer();
    if (closed || entries.length === 0) return;
    const oldest = Math.min(...entries.map(entry => entry.identity.capturedAt));
    timer = setTimeout(expire, Math.max(1, oldest + AR_IMAGE_MOTION_MAX_AGE_MS - now() + 1));
  }

  function expire() {
    timer = undefined;
    if (closed) return;
    const cutoff = now();
    const expired = entries.filter(entry => cutoff - entry.identity.capturedAt > AR_IMAGE_MOTION_MAX_AGE_MS);
    if (expired.length) {
      for (const entry of expired) {
        if (entry.preparing || entry.estimating || entry.prepared ||
          (preparedSource && sameArImageMotionFrame(preparedSource, entry.identity))) {
          // 过期时即使底层线程恰好先回包，也不能恢复桥接器状态。
          generation++;
        }
        if (preparedSource && sameArImageMotionFrame(preparedSource, entry.identity)) {
          preparedSource = undefined;
          preparedKeys = undefined;
        }
        remove(entry);
      }
    }
    scheduleExpiry();
  }

  function find(identity: ArSegFrameIdentity) {
    return entries.find(entry => sameArImageMotionFrame(entry.identity, identity));
  }

  function clearAll() {
    clearTimer();
    for (const entry of [...entries]) remove(entry);
    preparedSource = undefined;
    preparedKeys = undefined;
    observedContext = undefined;
    generation++;
  }

  function reset() {
    if (closed) return;
    clearAll();
    pipeline.reset();
  }

  function close() {
    if (closed) return;
    closed = true;
    options.signal?.removeEventListener("abort", close);
    clearAll();
    pipeline.close();
  }

  options.signal?.addEventListener("abort", close, { once: true });
  if (options.signal?.aborted) close();

  function observe(identity: ArSegFrameIdentity): boolean {
    if (closed || !validArImageMotionFrame(identity)) return false;
    expire();
    if (observedContext && (observedContext.sessionEpoch !== identity.sessionEpoch ||
      observedContext.layoutKey !== identity.layoutKey || observedContext.sourceWidth !== identity.sourceWidth ||
      observedContext.sourceHeight !== identity.sourceHeight)) reset();
    const accepted = pipeline.observe(identity);
    if (accepted) observedContext = Object.freeze({ ...identity });
    return accepted;
  }

  function capture(identity: ArSegFrameIdentity, rgba: Uint8ClampedArray): boolean {
    if (closed || !validArImageMotionFrame(identity) ||
      rgba.length !== identity.sourceWidth * identity.sourceHeight * 4) return false;
    const at = now();
    if (!Number.isFinite(at) || at < identity.capturedAt ||
      at - identity.capturedAt > AR_IMAGE_MOTION_MAX_AGE_MS) return false;
    if (!observe(identity)) return false;
    expire();
    let entry = find(identity);
    if (!entry) {
      // 只淘汰不再承担准备或已完成源身份的旧帧；准备中的源必须等回包后再释放。
      while (entries.length >= 2) {
        const candidate = entries.find(item => !item.preparing && !item.prepared &&
          !item.estimating &&
          !(preparedSource && sameArImageMotionFrame(preparedSource, item.identity))) ??
          entries.find(item => !item.preparing && !item.prepared && !item.estimating);
        if (!candidate) return false;
        remove(candidate);
      }
      entry = { identity: Object.freeze({ ...identity }) };
      entries.push(entry);
    }
    entry.rgba = rgba;
    scheduleExpiry();
    return true;
  }

  async function prepare(identity: ArSegFrameIdentity, regions: readonly ArImageMotionRegion[]) {
    if (closed) return { ok: false as const, reason: "closed" as const };
    expire();
    const entry = find(identity);
    if (!entry?.rgba || entry.preparing || entry.prepared) {
      return { ok: false as const, reason: "missing_source" as const };
    }
    const token = generation;
    entry.preparing = true;
    const rgba = entry.rgba;
    const resultPromise = pipeline.prepare(identity, rgba, regions);
    // pipeline已在调用时复制/转移输入；页面桥接器不再保留整帧RGBA。
    entry.rgba = undefined;
    const result = await resultPromise;
    if (token !== generation || closed) return { ok: false as const, reason: "cancelled" as const };
    entry.preparing = false;
    if (!result.ok) {
      remove(entry);
      return result;
    }
    entry.prepared = true;
    preparedSource = result.source;
    preparedKeys = regions.map(region => region.key);
    scheduleExpiry();
    return result;
  }

  async function estimate(current: ArSegFrameIdentity, keys: readonly string[] = preparedKeys ?? []) {
    if (closed) return { ok: false as const, reason: "closed" as const };
    expire();
    if (!preparedSource) return { ok: false as const, reason: "missing_source" as const };
    if (!keys.length) return { ok: false as const, reason: "missing_source" as const };
    const entry = find(current);
    if (!entry?.rgba) return { ok: false as const, reason: "missing_source" as const };
    const token = generation;
    const rgba = entry.rgba;
    entry.estimating = true;
    const resultPromise = pipeline.estimate(preparedSource, current, rgba, keys);
    entry.rgba = undefined;
    const result = await resultPromise;
    entry.estimating = false;
    if (token !== generation || closed) return { ok: false as const, reason: "cancelled" as const };
    // current帧的RGBA只为这一次匹配服务；源身份由底层管线独立保留。
    if (!result.ok && result.reason === "missing_source") {
      preparedSource = undefined;
      preparedKeys = undefined;
    }
    scheduleExpiry();
    return result;
  }

  return {
    observe,
    capture,
    prepare,
    estimate,
    reset,
    close,
    get capturedFrames() { return entries.length; },
    get rgbaFrames() { return entries.filter(entry => entry.rgba).length; },
    get preparedSource() { return preparedSource; },
    get preparing() { return pipeline.preparing; },
  };
}
