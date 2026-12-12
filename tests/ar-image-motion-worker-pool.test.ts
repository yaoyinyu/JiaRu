import assert from "node:assert/strict";
import test from "node:test";
import { createArImageMotionWorkerPool, type ArImageMotionWorkerRelease } from "../src/lib/ar-image-motion-worker-pool.ts";
import { createArImageMotionPipeline } from "../src/lib/ar-image-motion-pipeline.ts";
import type { ArImageMotionWorkerRequest, ArImageMotionWorkerResponse, ArImageMotionWorkerPrune } from "../src/lib/ar-image-motion-worker.ts";

const frame = (sequence = 1) => ({ sessionEpoch: 1, sequence, mediaTime: sequence / 100,
  capturedAt: 1000 + sequence * 10, sourceWidth: 64, sourceHeight: 64, layoutKey: "64:64" });
const regions = [{ key: "index", bounds: { x: 20, y: 20, width: 24, height: 24 } }];
const rgba = () => new Uint8ClampedArray(64 * 64 * 4);

class NativeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  commands: (ArImageMotionWorkerRequest | ArImageMotionWorkerPrune | ArImageMotionWorkerRelease)[] = [];
  terminated = 0;
  postMessage(command: ArImageMotionWorkerRequest | ArImageMotionWorkerPrune | ArImageMotionWorkerRelease, transfer: Transferable[] = []) {
    this.commands.push(structuredClone(command, { transfer }));
  }
  terminate() { this.terminated++; }
  respond(data: unknown) { this.onmessage?.({ data } as MessageEvent); }
  cleared(token = (this.commands.at(-1) as ArImageMotionWorkerRelease).token) { this.respond({ type: "engine_released", token }); }
  prepared() {
    const request = this.commands.at(-1)!;assert.equal(request.type, "prepare");if (request.type !== "prepare") return;
    const response: ArImageMotionWorkerResponse = { type: "prepared", id: request.id, generation: request.generation,
      source: request.source, keys: request.regions.map(r => r.key), retained: [request.source] };
    this.respond(response);
  }
}

function poolHarness() {
  const workers: NativeWorker[] = [];
  const pool = createArImageMotionWorkerPool(() => { const worker = new NativeWorker();workers.push(worker);return worker as unknown as Worker; });
  return { pool, workers };
}

test("线程清空回执前不可再租，最多两个原生线程且不排队像素", () => {
  const h = poolHarness();try {
    const first = h.pool.acquire(), second = h.pool.acquire();
    assert.equal(h.workers.length, 2);assert.throws(() => h.pool.acquire(), /release pending/);
    first.terminate();second.terminate();assert.equal(h.pool.releasing, 2);
    assert.throws(() => h.pool.acquire(), /release pending/);
    assert(h.workers.every(w => w.commands.length === 1 && w.commands[0].type === "release_engine"));
    h.workers[0].cleared();const reused = h.pool.acquire();assert.equal(h.workers.length, 2);
    assert.notEqual(reused, first);assert.throws(() => first.postMessage({ type: "prepare" }, []), /lease expired/);
    reused.terminate();assert.equal(h.workers[0].terminated, 0);
  } finally { h.pool.close(); }
  assert(h.workers.every(w => w.terminated === 1));
});

test("错token或旧租约回包不允许跨租约污染，后续真实回执才可释放", () => {
  const h = poolHarness();try {
    const first = h.pool.acquire();let deliveries = 0;first.onmessage = () => { deliveries++; };
    first.terminate();const token = (h.workers[0].commands.at(-1) as ArImageMotionWorkerRelease).token;
    h.workers[0].cleared(token - 1);assert.equal(h.pool.releasing, 1);
    h.workers[0].respond({ type: "estimated", id: 99 });assert.equal(deliveries, 0);
    h.workers[0].cleared(token);assert.equal(h.pool.releasing, 0);
    const second = h.pool.acquire();second.onmessage = () => { deliveries++; };
    h.workers[0].cleared(token);assert.equal(deliveries, 0);
    second.terminate();h.workers[0].cleared(token);assert.equal(h.pool.releasing, 1);
    h.workers[0].cleared();assert.equal(h.pool.releasing, 0);
  } finally { h.pool.close(); }
});

test("在途租约取消必须实际终止；完成回包后的空闲租约可复用", () => {
  const h = poolHarness();try {
    const first = h.pool.acquire(), pixels = rgba();first.postMessage({ type: "prepare", id: 1, generation: 0,
      source: frame(), rgba: pixels, regions }, [pixels.buffer]);assert.equal(pixels.byteLength, 0);
    first.terminate();assert.equal(h.workers[0].terminated, 1);assert.equal(h.pool.workers, 0);
    const second = h.pool.acquire();second.postMessage({ type: "prepare", id: 2, generation: 0, source: frame(2), rgba: rgba(), regions });
    h.workers[1].prepared();second.terminate();assert.equal(h.workers[1].terminated, 0);assert.equal(h.pool.releasing, 1);
    h.workers[1].cleared();assert.equal(h.pool.releasing, 0);
  } finally { h.pool.close(); }
});

test("清空超时及异常实际终止线程，关闭后禁止创建线程", async () => {
  const h = poolHarness();try {
    h.pool.acquire().terminate();await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(h.pool.workers, 0);assert.equal(h.workers[0].terminated, 1);
    const lease = h.pool.acquire();let errors = 0;lease.onerror = () => { errors++; };
    h.workers[1].onerror?.({ message: "failed" } as ErrorEvent);
    assert.equal(errors, 1);assert.equal(h.pool.workers, 0);assert.equal(h.workers[1].terminated, 1);
    h.pool.close();assert.throws(() => h.pool.acquire(), /closed/);
  } finally { h.pool.close(); }
});

test("显式复用管线：重复准备使用清空后同线程，等待回执不复制请求像素", async () => {
  const workers: NativeWorker[] = [];let now = 1010;
  const pipeline = createArImageMotionPipeline({ enabled: true, reuseIdleWorkers: true, now: () => now,
    workerFactory() { const worker = new NativeWorker();workers.push(worker);return worker as unknown as Worker; } });
  try {
    const prepare = async (sequence: number) => {
      now = frame(sequence).capturedAt;pipeline.observe(frame(sequence));
      const pending = pipeline.prepare(frame(sequence), rgba(), regions);workers.at(-1)!.prepared();assert.equal((await pending).ok, true);
    };
    await prepare(1);await prepare(2);
    now = 1030;pipeline.observe(frame(3));const pixels = rgba();
    const unavailable = await pipeline.prepare(frame(3), pixels, regions);
    assert.deepEqual(unavailable, { ok: false, reason: "unavailable" });assert.equal(pixels.byteLength, 16384);
    assert.equal(workers.length, 2);assert.equal(workers[0].commands.at(-1)?.type, "release_engine");
    workers[0].cleared();now = 1040;pipeline.observe(frame(4));
    const pending = pipeline.prepare(frame(4), pixels, regions);workers[0].prepared();assert.equal((await pending).ok, true);
    assert.equal(workers.length, 2);assert.equal(pipeline.retainedSources, 2);
    assert.deepEqual(pipeline.readySources.map(f => f.sequence), [4, 2]);
    pipeline.reset();assert(workers.every(w => w.terminated === 1));
  } finally { pipeline.close(); }
});

test("显式复用也保持默认关闭和提前abort的零线程入口", async () => {
  for (const enabled of [false, true]) {
    const abort = new AbortController();if (enabled) abort.abort();let created = 0;
    const pipeline = createArImageMotionPipeline({ enabled, reuseIdleWorkers: true, signal: abort.signal,
      workerFactory() { created++;return new NativeWorker() as unknown as Worker; } });
    try {
      assert.equal(pipeline.observe(frame()), false);
      assert.deepEqual(await pipeline.prepare(frame(), rgba(), regions), { ok: false, reason: enabled ? "closed" : "disabled" });
      assert.equal(created, 0);
    } finally { pipeline.close(); }
  }
});

test("复用管线的epoch/layout、reset与abort仍实际终止旧线程和在途任务", async () => {
  for (const action of ["epoch", "layout", "reset", "abort", "close"] as const) {
    const abort = new AbortController(), workers: NativeWorker[] = [];let now = 1010;
    const pipeline = createArImageMotionPipeline({ enabled: true, reuseIdleWorkers: true, now: () => now, signal: abort.signal,
      workerFactory() { const worker = new NativeWorker();workers.push(worker);return worker as unknown as Worker; } });
    try {
      pipeline.observe(frame());const first = pipeline.prepare(frame(), rgba(), regions);workers[0].prepared();assert.equal((await first).ok, true);
      now = 1020;pipeline.observe(frame(2));const preparing = pipeline.prepare(frame(2), rgba(), regions);
      const estimating = pipeline.estimate(frame(), frame(2), rgba(), ["index"]);
      if (action === "epoch" || action === "layout") {
        now = 1030;pipeline.observe({ ...frame(3), ...(action === "epoch" ? { sessionEpoch: 2 } : { layoutKey: "rotated" }) });
      } else if (action === "abort") abort.abort();
      else pipeline[action]();
      const reason = action === "close" || action === "abort" ? "closed" : "cancelled";
      assert.deepEqual(await preparing, { ok: false, reason });assert.deepEqual(await estimating, { ok: false, reason });
      assert.equal(workers.length, 2);assert(workers.every(w => w.terminated === 1));
      workers[1].prepared();assert.equal(pipeline.retainedSources, 0);assert.equal(pipeline.preparing, false);assert.equal(pipeline.estimating, false);
    } finally { pipeline.close(); }
  }
});
