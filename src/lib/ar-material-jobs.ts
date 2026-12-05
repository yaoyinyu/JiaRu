import type { ArMaterialParams } from "./ar-material-painter";

export interface MaterialJob {
  textureId: number;
  canvasWidth: number;
  canvasHeight: number;
  material: ArMaterialParams;
}

export type MaterialResult = { bitmap: ImageBitmap } | { error: string };

export interface MaterialRequest extends MaterialJob {
  copy?: ImageBitmap;
  grain?: ImageData;
  retire: number[];
}

export interface MaterialQueueOptions {
  maxQueuedJobs?: number;
}

export interface MaterialJobOptions {
  key: string;
  isCurrent: () => boolean;
  onDiscard: () => void;
  getLiveTextures?: () => readonly number[];
}

interface PendingMaterialJob {
  texture: ImageBitmap;
  job: MaterialJob;
  liveTextures: readonly number[];
  callback: (result: MaterialResult) => void;
  options?: MaterialJobOptions;
}

export function createArMaterialJobs(getGrainData: () => ImageData, options: MaterialQueueOptions = {}) {
  const maxQueuedJobs = options.maxQueuedJobs ?? 0;
  if (!Number.isInteger(maxQueuedJobs) || maxQueuedJobs < 0 || maxQueuedJobs > 10) {
    throw new RangeError("material queue capacity must be an integer from 0 to 10");
  }
  const worker = new Worker(new URL("../workers/ar-material.worker.ts", import.meta.url), {
    type: "module",
    name: "ar-material",
  });
  const registered = new Set<number>();
  const queued = new Map<string, PendingMaterialJob>();
  let closed = false;
  let initialized = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let active: PendingMaterialJob | undefined;

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    worker.terminate();
    const discarded = [...queued.values()];
    queued.clear();
    if (active) discarded.unshift(active);
    active = undefined;
    registered.clear();
    for (const task of discarded) task.options?.onDiscard();
  }

  function fail(err: unknown) {
    const reject = active?.callback;
    close();
    reject?.({ error: String(err) });
  }

  worker.onerror = event => {
    event.preventDefault();
    fail(event.message);
  };
  worker.onmessageerror = () => fail("material result decoding failed");
  worker.onmessage = ({ data }: MessageEvent<MaterialResult>) => {
    const task = active;
    active = undefined;
    clearTimeout(timeout);
    if ("error" in data) {
      close();
      task?.callback(data);
    } else if (task && !closed) {
      try { task.callback(data); } finally { pump(); }
    } else data.bitmap.close();
  };

  function start(task: PendingMaterialJob) {
    active = task;
    timeout = setTimeout(() => fail("material worker timeout"), 2000);
    void (async () => {
      let copy: ImageBitmap | undefined;
      try {
        const { texture, job } = task;
        if (!registered.has(job.textureId)) copy = await createImageBitmap(texture);
        if (closed) {
          copy?.close();
          return;
        }
        if (task.options && !task.options.isCurrent()) {
          copy?.close();
          active = undefined;
          clearTimeout(timeout);
          task.options.onDiscard();
          pump();
          return;
        }
        // 排队期间纹理可能变化，在实际传输时读取当前活动清单。
        const liveTextures = task.options?.getLiveTextures?.() ?? task.liveTextures;
        const retire = [...registered].filter(id => !liveTextures.includes(id));
        const request: MaterialRequest = { ...job, copy, retire, grain: initialized ? undefined : getGrainData() };
        worker.postMessage(request, copy ? [copy] : []);
        initialized = true;
        for (const id of retire) registered.delete(id);
        registered.add(job.textureId);
      } catch (err) {
        copy?.close();
        fail(err);
      }
    })();
  }

  function pump() {
    while (!closed && !active && queued.size) {
      const [key, task] = queued.entries().next().value!;
      queued.delete(key);
      if (!task.options?.isCurrent()) {
        task.options?.onDiscard();
        continue;
      }
      start(task);
    }
  }

  function submit(
    texture: ImageBitmap,
    job: MaterialJob,
    liveTextures: readonly number[],
    callback: (result: MaterialResult) => void,
    jobOptions?: MaterialJobOptions,
  ) {
    if (closed) return false;
    const task = { texture, job, liveTextures, callback, options: jobOptions };
    if (active) {
      if (!maxQueuedJobs || !jobOptions) return false;
      const previous = queued.get(jobOptions.key);
      if (!previous && queued.size >= maxQueuedJobs) return false;
      queued.set(jobOptions.key, task);
      previous?.options?.onDiscard();
    } else if (jobOptions && !jobOptions.isCurrent()) {
      jobOptions.onDiscard();
    } else start(task);
    return true;
  }

  return { submit, close, get closed() { return closed; }, get queueEnabled() { return maxQueuedJobs > 0; } };
}
