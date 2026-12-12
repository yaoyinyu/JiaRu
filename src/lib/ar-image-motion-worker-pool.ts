import type { ArImageMotionWorkerPrune, ArImageMotionWorkerRequest } from "./ar-image-motion-worker.ts";

export interface ArImageMotionWorkerRelease {
  type: "release_engine";
  token: number;
}

export interface ArImageMotionWorkerReleased {
  type: "engine_released";
  token: number;
}

type Lease = Pick<Worker, "onmessage" | "onerror" | "onmessageerror" | "postMessage" | "terminate">;
type Entry = {
  worker: Worker;
  lease?: Lease;
  pending: Set<number>;
  releaseToken?: number;
  timer?: ReturnType<typeof setTimeout>;
};

/** 两个原生线程的租用池。只复用确认清空的空闲线程，不排队保留像素。 */
export function createArImageMotionWorkerPool(workerFactory?: () => Worker) {
  const entries = new Set<Entry>();
  let token = 0;
  let closed = false;

  function retire(entry: Entry) {
    if (!entries.delete(entry)) return;
    clearTimeout(entry.timer);
    entry.lease = undefined;
    entry.pending.clear();
    entry.worker.terminate();
  }

  function reset() {
    for (const entry of entries) retire(entry);
  }

  function close() {
    closed = true;
    reset();
  }

  function release(entry: Entry, lease: Lease) {
    if (entry.lease !== lease || !entries.has(entry)) return;
    entry.lease = undefined;
    if (entry.pending.size || closed) { retire(entry); return; }
    // 旧源仍占该线程的唯一源槽，收到清空回执前不能再次租用。
    entry.releaseToken = ++token;
    const message: ArImageMotionWorkerRelease = { type: "release_engine", token: entry.releaseToken };
    entry.timer = setTimeout(() => retire(entry), 100);
    try { entry.worker.postMessage(message); } catch { retire(entry); }
  }

  function acquire(): Worker {
    if (closed) throw new Error("motion worker pool closed");
    let entry = [...entries].find(entry => !entry.lease && entry.releaseToken === undefined);
    if (!entry) {
      if (entries.size >= 2) throw new Error("motion worker release pending");
      const worker = workerFactory?.() ?? new Worker(new URL("../workers/ar-image-motion.worker.ts", import.meta.url), { type: "module" });
      const created: Entry = { worker, pending: new Set() };
      entry = created;
      entries.add(created);
      worker.onmessage = event => {
        if (!entries.has(created)) return;
        if (event.data?.type === "engine_released") {
          if (created.lease || created.releaseToken === undefined || event.data.token !== created.releaseToken) return;
          clearTimeout(created.timer);
          created.timer = undefined;
          created.releaseToken = undefined;
          return;
        }
        if (!created.lease) return;
        created.pending.delete(event.data?.id);
        created.lease.onmessage?.call(worker, event);
      };
      worker.onerror = event => {
        const lease = created.lease;
        retire(created);
        lease?.onerror?.call(worker, event);
      };
      worker.onmessageerror = event => {
        const lease = created.lease;
        retire(created);
        lease?.onmessageerror?.call(worker, event);
      };
    }
    const owned = entry;
    const lease: Lease = {
      onmessage: null, onerror: null, onmessageerror: null,
      postMessage(request: ArImageMotionWorkerRequest | ArImageMotionWorkerPrune,
        transfer: Transferable[] | StructuredSerializeOptions = []) {
        if (closed || !entries.has(owned) || owned.lease !== lease) throw new Error("motion worker lease expired");
        if (request.type !== "prune") owned.pending.add(request.id);
        try {
          if (Array.isArray(transfer)) owned.worker.postMessage(request, transfer);
          else owned.worker.postMessage(request, transfer);
        } catch (error) { retire(owned); throw error; }
      },
      terminate() { release(owned, lease); },
    };
    owned.lease = lease;
    // Session只消费上述五项Worker端口能力，原生事件与缓冲区转移由池负责。
    return lease as Worker;
  }

  return { acquire, reset, close,
    get workers() { return entries.size; },
    get releasing() { return [...entries].filter(entry => entry.releaseToken !== undefined).length; },
  };
}
