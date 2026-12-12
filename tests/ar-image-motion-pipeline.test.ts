import assert from "node:assert/strict";
import test from "node:test";
import { createArImageMotionPipeline } from "../src/lib/ar-image-motion-pipeline.ts";
import type { ArSegFrameIdentity } from "../src/lib/ar-seg-mask.ts";
import type { ArImageMotionWorkerRequest, ArImageMotionWorkerResponse, ArImageMotionWorkerPrune } from "../src/lib/ar-image-motion-worker.ts";

const frame = (sequence = 1, extra: Partial<ArSegFrameIdentity> = {}): ArSegFrameIdentity => ({
  sessionEpoch: 1, sequence, mediaTime: sequence / 100, capturedAt: 1000 + sequence * 10,
  sourceWidth: 64, sourceHeight: 64, layoutKey: "64:64", ...extra,
});
const pixels = () => new Uint8ClampedArray(64 * 64 * 4).fill(127);
const regions = [{ key: "index", bounds: { x: 20, y: 20, width: 24, height: 24 } }];

function harness(enabled = true, signal?: AbortSignal) {
  let clock = 1010;
  const workers: MockWorker[] = [];
  class MockWorker {
    onmessage: ((event: MessageEvent<ArImageMotionWorkerResponse>) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessageerror: (() => void) | null = null;
    requests: ArImageMotionWorkerRequest[] = [];
    terminated = 0;
    detached: boolean[] = [];
    postMessage(request: ArImageMotionWorkerRequest | ArImageMotionWorkerPrune, transfer: Transferable[] = []) {
      if (request.type === "prune") return;
      const owned = request.rgba;
      this.requests.push(structuredClone(request, { transfer }));
      this.detached.push(owned.byteLength === 0);
    }
    terminate() { this.terminated++; }
    ready() {
      const request = this.requests.at(-1)!;
      assert.equal(request.type, "prepare");if (request.type !== "prepare") return;
      this.onmessage?.({ data: { type: "prepared", id: request.id, generation: request.generation,
        source: request.source, keys: request.regions.map(r => r.key), retained: [request.source] } } as MessageEvent<ArImageMotionWorkerResponse>);
    }
    estimated(mismatched = false) {
      const request = this.requests.at(-1)!;
      assert.equal(request.type, "estimate");if (request.type !== "estimate") return;
      this.onmessage?.({ data: { type: "estimated", id: request.id, generation: request.generation,
        source: mismatched ? { ...request.source, capturedAt: request.source.capturedAt - 1 } : request.source,
        current: request.current, results: request.keys.map(key => ({ key, motion: { accepted: true,
          a: 1, b: 0, c: 0, d: 1, e: 1, f: 2, features: 10, matches: 9, inliers: 8, maximumInlierResidual: .2 } })) } } as MessageEvent<ArImageMotionWorkerResponse>);
    }
  }
  const pipeline = createArImageMotionPipeline({ enabled, signal, now: () => clock, workerFactory() {
    const worker = new MockWorker();workers.push(worker);return worker as unknown as Worker;
  } });
  return { pipeline, workers, at(value: number) { clock = value; }, observe(sequence: number, extra: Partial<ArSegFrameIdentity> = {}) {
    const value = frame(sequence, extra);clock = Math.max(clock, value.capturedAt);assert.equal(pipeline.observe(value), true);return value;
  }, async prepare(sequence = 1) {
    const source = frame(sequence);clock = Math.max(clock, source.capturedAt);pipeline.observe(source);
    const job = pipeline.prepare(source, pixels(), regions);workers.at(-1)!.ready();assert.equal((await job).ok, true);return source;
  } };
}

test("有界管线默认关闭，已取消入口不创建线程", async () => {
  for (const aborted of [false, true]) {
    const abort = new AbortController();if (aborted) abort.abort();
    const h = harness(false, abort.signal);try {
      assert.equal(h.pipeline.observe(frame()), false);
      assert.deepEqual(await h.pipeline.prepareRequest({ source: frame(), rgba: pixels(), regions }),
        { ok: false, reason: aborted ? "closed" : "disabled" });
      assert.equal(h.workers.length, 0);
    } finally { h.pipeline.close(); }
  }
});

test("新源准备可与旧源当前帧匹配重叠，超过两个任务立即拒绝", async () => {
  const h = harness();try {
    const source = await h.prepare(), current = h.observe(2), rgba = pixels();
    const preparing = h.pipeline.prepare(current, rgba, regions);
    const estimating = h.pipeline.estimate(source, current, rgba, ["index"]);
    assert.equal(h.pipeline.preparing, true);assert.equal(h.pipeline.estimating, true);
    assert.deepEqual(await h.pipeline.prepare(h.observe(3), rgba, regions), { ok: false, reason: "busy" });
    assert.deepEqual(await h.pipeline.estimate(source, frame(3), rgba, ["index"]), { ok: false, reason: "busy" });
    assert.equal(h.workers.length, 2);assert.equal(rgba.byteLength, 64 * 64 * 4);
    assert(h.workers.every(w => w.detached.every(Boolean)));
    h.workers[0].estimated();assert.deepEqual(await estimating, { ok: false, reason: "superseded" });
    h.workers[1].ready();assert.equal((await preparing).ok, true);
    assert.equal(h.pipeline.retainedSources, 2);
    assert.deepEqual(h.pipeline.readySources.map(s => s.sequence), [2, 1]);
  } finally { h.pipeline.close(); }
});

test("第三源仅替换空闲槽，绝不取消正在匹配的源，全局最多两个活线程", async () => {
  const h = harness();try {
    const source1 = await h.prepare(), source2 = await h.prepare(2), current = h.observe(3);
    const estimating = h.pipeline.estimate(source1, current, pixels(), ["index"]);
    const preparing = h.pipeline.prepare(current, pixels(), regions);
    assert.equal(h.workers[0].terminated, 0);assert.equal(h.workers[1].terminated, 1);
    assert.equal(h.workers.filter(w => !w.terminated).length, 2);
    h.workers[0].estimated();assert.equal((await estimating).ok, true);
    h.workers[2].ready();assert.equal((await preparing).ok, true);
    assert.equal(h.pipeline.retainedSources, 2);
    assert.deepEqual(await h.pipeline.estimate(source2, current, pixels(), ["index"]), { ok: false, reason: "missing_source" });
  } finally { h.pipeline.close(); }
  assert(h.workers.every(w => w.terminated === 1));
});

test("无效请求与重复源不驱逐已准备源，也不复制像素", async () => {
  const h = harness();try {
    const source = await h.prepare();
    assert.deepEqual(await h.pipeline.prepare(source, pixels(), regions), { ok: false, reason: "duplicate_source" });
    const current = h.observe(2);
    assert.deepEqual(await h.pipeline.prepare({ ...current, capturedAt: current.capturedAt - 1 }, pixels(), regions), { ok: false, reason: "invalid_identity" });
    assert.deepEqual(await h.pipeline.prepare(current, new Uint8Array(4), regions), { ok: false, reason: "invalid_pixels" });
    assert.deepEqual(await h.pipeline.prepare(current, pixels(), []), { ok: false, reason: "invalid_regions" });
    assert.equal(h.pipeline.retainedSources, 1);assert.equal(h.workers.length, 1);assert.equal(h.workers[0].terminated, 0);
  } finally { h.pipeline.close(); }
});

test("允许已观察过的较早帧供料，但源像素仍由请求精确绑定", async () => {
  const h = harness();try {
    h.observe(1);h.observe(2);
    const job = h.pipeline.prepare(frame(), pixels(), regions);h.workers[0].ready();
    assert.equal((await job).ok, true);assert.deepEqual(h.pipeline.readySources, [frame()]);
  } finally { h.pipeline.close(); }
});

test("150ms期限、未来帧、错误回包和完整当前身份不能被协调器绕过", async () => {
  const h = harness();try {
    const source = await h.prepare(), current = h.observe(2);
    assert.deepEqual(await h.pipeline.estimate(source, { ...current, mediaTime: current.mediaTime + .001 }, pixels(), ["index"]), { ok: false, reason: "superseded" });
    const job = h.pipeline.estimate(source, current, pixels(), ["index"]);h.workers[0].estimated(true);
    assert.deepEqual(await job, { ok: false, reason: "invalid_response" });assert.equal(h.pipeline.retainedSources, 0);
    const source2 = await h.prepare(3);h.at(source2.capturedAt + 151);
    assert.equal(h.pipeline.readySources.length, 0);
    assert.deepEqual(await h.pipeline.estimate(source2, frame(3), pixels(), ["index"]), { ok: false, reason: "expired" });
    assert.equal(h.pipeline.observe(frame(4, { capturedAt: 99999 })), false);
  } finally { h.pipeline.close(); }
});

test("会话或布局切换取消两个槽，旧回包不能恢复源", async () => {
  for (const change of [{ sessionEpoch: 2 }, { layoutKey: "portrait-v2" }]) {
    const h = harness();try {
      const source = await h.prepare(), current = h.observe(2);
      const preparing = h.pipeline.prepare(current, pixels(), regions), estimating = h.pipeline.estimate(source, current, pixels(), ["index"]);
      h.observe(3, change);
      assert.deepEqual(await preparing, { ok: false, reason: "cancelled" });
      assert.deepEqual(await estimating, { ok: false, reason: "cancelled" });
      h.workers[1].ready();h.workers[0].estimated();
      assert.equal(h.pipeline.retainedSources, 0);assert.equal(h.pipeline.preparing, false);assert.equal(h.pipeline.estimating, false);
      assert(h.workers.every(w => w.terminated === 1));
    } finally { h.pipeline.close(); }
  }
});

test("reset/close/abort释放两个任务，晚到收尾不覆盖新任务", async () => {
  for (const action of ["reset", "close", "abort"] as const) {
    const abort = new AbortController(), h = harness(true, abort.signal);try {
      const source = await h.prepare(), current = h.observe(2);
      const preparing = h.pipeline.prepare(current, pixels(), regions), estimating = h.pipeline.estimate(source, current, pixels(), ["index"]);
      if (action === "abort") abort.abort();else h.pipeline[action]();
      let fresh: Promise<unknown> | undefined;
      if (action === "reset") fresh = h.pipeline.prepare(h.observe(3), pixels(), regions);
      const expected = { ok: false, reason: action === "reset" ? "cancelled" : "closed" };
      assert.deepEqual(await preparing, expected);assert.deepEqual(await estimating, expected);
      h.workers[1].ready();h.workers[0].estimated();
      assert.equal(h.pipeline.retainedSources, 0);
      if (fresh) { assert.equal(h.pipeline.preparing, true);h.workers[2].ready();assert.equal((await fresh as { ok: boolean }).ok, true); }
    } finally { h.pipeline.close(); }
    assert(h.workers.every(w => w.terminated === 1));
  }
});
