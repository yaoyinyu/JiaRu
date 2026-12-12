import assert from "node:assert/strict";
import test from "node:test";
import { createArImageMotionSession } from "../src/lib/ar-image-motion-session.ts";
import type { ArSegFrameIdentity } from "../src/lib/ar-seg-mask.ts";
import type { ArImageMotionWorkerRequest, ArImageMotionWorkerResponse, ArImageMotionWorkerPrune } from "../src/lib/ar-image-motion-worker.ts";
import type { ArImageMotionResult } from "../src/lib/ar-image-motion.ts";

const frame = (sequence = 1, extra: Partial<ArSegFrameIdentity> = {}): ArSegFrameIdentity => ({
  sessionEpoch: 1, sequence, mediaTime: 1 + sequence / 100, capturedAt: 1000 + sequence * 10,
  sourceWidth: 64, sourceHeight: 64, layoutKey: "64:64", ...extra,
});
const pixels = () => new Uint8ClampedArray(64 * 64 * 4).fill(127);
const regions = () => [{ key: "index", bounds: { x: 20, y: 20, width: 24, height: 24 } }];
const motion = { accepted: true as const, a: 1, b: 0, c: 0, d: 1, e: 1, f: 2, features: 10, matches: 9, inliers: 8, maximumInlierResidual: .2 };

function harness(enabled = true, signal?: AbortSignal) {
  let clock = 1010;
  const workers: MockWorker[] = [];
  class MockWorker {
    onmessage: ((event: MessageEvent<ArImageMotionWorkerResponse>) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessageerror: (() => void) | null = null;
    requests: ArImageMotionWorkerRequest[] = [];
    controls: ArImageMotionWorkerPrune[] = [];
    terminated = 0;
    postMessage(request: ArImageMotionWorkerRequest | ArImageMotionWorkerPrune, transfer: Transferable[] = []) {
      if (request.type === "prune") this.controls.push(structuredClone(request));
      else this.requests.push(structuredClone(request, { transfer }));
    }
    terminate() { this.terminated++; }
    respond(data: ArImageMotionWorkerResponse) { this.onmessage?.({ data } as MessageEvent<ArImageMotionWorkerResponse>); }
    ready(retained = [this.requests.at(-1)!.source]) {
      const request = this.requests.at(-1)!;
      assert.equal(request.type, "prepare");
      this.respond({ type: "prepared", id: request.id, generation: request.generation, source: request.source,
        keys: request.type === "prepare" ? request.regions.map(r => r.key) : [], retained });
    }
    estimated(override: Partial<Extract<ArImageMotionResult, { accepted: true }>> = {}) {
      const request = this.requests.at(-1)!;
      assert.equal(request.type, "estimate"); if (request.type !== "estimate") return;
      this.respond({ type: "estimated", id: request.id, generation: request.generation, source: request.source, current: request.current,
        results: request.keys.map(key => ({ key, motion: { ...motion, ...override } })) });
    }
  }
  const session = createArImageMotionSession({ enabled, signal, now: () => clock, workerFactory() {
    const worker = new MockWorker(); workers.push(worker); return worker as unknown as Worker;
  } });
  return { session, workers, at(value: number) { clock = value; }, async prepare(source = frame()) {
    clock = Math.max(clock, source.capturedAt); session.observe(source);
    const result = session.prepare(source, pixels(), regions());workers.at(-1)!.ready();assert.equal((await result).ok, true);
  } };
}

test("运动候选默认不启动线程、不保留源，也不接受请求", async () => {
  const h = harness(false); try {
    assert.equal(h.session.observe(frame()), false);
    assert.deepEqual(await h.session.prepare(frame(), pixels(), regions()), { ok: false, reason: "disabled" });
    assert.equal(h.workers.length, 0); assert.equal(h.session.retainedSources, 0);
  } finally { h.session.close(); }
});

test("仿射按提交时区域的四角位移验收，不把全局截距当平移", async () => {
  const h = harness();try {
    const boxes = regions();h.session.observe(frame());
    const ready = h.session.prepare(frame(), pixels(), boxes);boxes[0].bounds.x = 2000;
    h.workers[0].ready();assert.equal((await ready).ok, true);
    h.at(1050);h.session.observe(frame(5));
    const pending = h.session.estimate(frame(), frame(5), pixels(), ["index"]);
    h.workers[0].estimated({ c: -.25, e: 8, maximumLeaveOneOutCornerChangePx: .1 });
    assert.equal((await pending).ok, true);
  } finally { h.session.close(); }
});

test("仿射越出搜索域、反射、缺少或超限稳定证据均拒绝回包", async () => {
  const overrides = [{ c: .2, e: 0, maximumLeaveOneOutCornerChangePx: .1 },
    { a: -1, e: 64, maximumLeaveOneOutCornerChangePx: .1 }, { c: .01 },
    { c: .01, maximumLeaveOneOutCornerChangePx: .251 }, { c: .01, maximumLeaveOneOutCornerChangePx: NaN }];
  for (const override of overrides) {
    const h = harness();try {
      await h.prepare();h.at(1050);h.session.observe(frame(5));
      const pending = h.session.estimate(frame(), frame(5), pixels(), ["index"]);h.workers[0].estimated(override);
      assert.deepEqual(await pending, { ok: false, reason: "invalid_response" });
      assert.equal(h.session.retainedSources, 0);
    } finally { h.session.close(); }
  }
});

test("源身份、区域和像素按提交时快照传输；只允许一个在途任务", async () => {
  const h = harness(); try {
    const source = frame(), rgba = pixels(), boxes = regions();h.session.observe(source);
    const pending = h.session.prepare(source, rgba, boxes);const request = h.workers[0].requests[0];
    source.capturedAt = 0; boxes[0].bounds.width = 1; rgba.fill(0);
    assert.equal(request.source.capturedAt, 1010);assert.equal(request.rgba[0], 127);
    if (request.type === "prepare") assert.equal(request.regions[0].bounds.width, 24);
    assert.deepEqual(await h.session.prepare(frame(2, { capturedAt: 1010 }), pixels(), regions()), { ok: false, reason: "sequence" });
    assert.deepEqual(await h.session.prepare(frame(), pixels(), regions()), { ok: false, reason: "busy" });
    h.workers[0].ready();assert.equal((await pending).ok, true);
  } finally { h.session.close(); }
});

test("重复当前帧复用结果，但不能续期原源证据", async () => {
  const h = harness(); try {
    await h.prepare();h.at(1050);h.session.observe(frame(5));
    const pending = h.session.estimate(frame(), frame(5), pixels(), ["index"]);h.workers[0].estimated();
    const first = await pending;assert.ok(first.ok);
    assert.deepEqual(await h.session.estimate(frame(), frame(5), pixels(), ["index"]), first);
    assert.equal(h.workers[0].requests.length, 2);
    h.at(1161);
    assert.deepEqual(await h.session.estimate(frame(), frame(5), pixels(), ["index"]), { ok: false, reason: "expired" });
    assert.equal(h.workers[0].requests.length, 2);
  } finally { h.session.close(); }
});

test("晚于150毫秒的准备或匹配回包全部丢弃并释放线程", async () => {
  for (const stage of ["prepare", "estimate"]) {
    const h = harness();try {
      let pending;
      if (stage === "prepare") { h.session.observe(frame());pending = h.session.prepare(frame(), pixels(), regions()); }
      else { await h.prepare();h.at(1050);h.session.observe(frame(5));pending = h.session.estimate(frame(), frame(5), pixels(), ["index"]); }
      h.at(1161);
      if (stage === "prepare") h.workers[0].ready();else h.workers[0].estimated();
      assert.deepEqual(await pending, { ok: false, reason: "expired" });
      assert.equal(h.session.busy, false);assert.equal(h.session.retainedSources, 0);assert.equal(h.workers[0].terminated, 1);
    } finally { h.session.close(); }
  }
});

test("当前帧前进时旧匹配回包不允许用于新帧", async () => {
  const h = harness();try {
    await h.prepare();h.at(1050);h.session.observe(frame(5));
    const pending = h.session.estimate(frame(), frame(5), pixels(), ["index"]);
    h.at(1060);h.session.observe(frame(6));h.workers[0].estimated();
    assert.deepEqual(await pending, { ok: false, reason: "superseded" });assert.equal(h.session.retainedSources, 1);
  } finally { h.session.close(); }
});

test("换会话或布局立即取消旧任务，旧线程回包不能污染新任务", async () => {
  for (const changed of [{ sessionEpoch: 2 }, { layoutKey: "80:64" }, { sourceWidth: 80 }]) {
    const h = harness();try {
      h.session.observe(frame());const old = h.session.prepare(frame(), pixels(), regions());const retired = h.workers[0];
      h.at(1020);const next = frame(2, changed);assert.equal(h.session.observe(next), true);
      assert.deepEqual(await old, { ok: false, reason: "cancelled" });assert.equal(retired.terminated, 1);
      const nextPixels = new Uint8ClampedArray(next.sourceWidth * next.sourceHeight * 4);
      const pending = h.session.prepare(next, nextPixels, regions());retired.ready();assert.equal(h.session.busy, true);
      h.workers[1].ready();assert.equal((await pending).ok, true);assert.equal(h.session.retainedSources, 1);
    } finally { h.session.close(); }
  }
});

test("缓存按线程实际保留清单淘汰，伪造源身份不能借用同序号", async () => {
  const h = harness();try {
    await h.prepare();await h.prepare(frame(2));await h.prepare(frame(3));
    assert.equal(h.session.retainedSources, 1);
    assert.deepEqual(await h.session.estimate(frame(), frame(3), pixels(), ["index"]), { ok: false, reason: "missing_source" });
    assert.deepEqual(await h.session.estimate(frame(3, { capturedAt: 1029 }), frame(3), pixels(), ["index"]), { ok: false, reason: "missing_source" });
    assert.deepEqual(await h.session.prepare(frame(3), pixels(), regions()), { ok: false, reason: "duplicate_source" });
  } finally { h.session.close(); }
});

test("重置或关闭期间完成的旧回包、重复关闭和Abort均保持零残留", async () => {
  for (const action of ["reset", "close", "abort"] as const) {
    const abort = new AbortController(), h = harness(true, abort.signal);try {
      h.session.observe(frame());const pending = h.session.prepare(frame(), pixels(), regions());
      if (action === "abort") abort.abort();else h.session[action]();
      assert.deepEqual(await pending, { ok: false, reason: action === "reset" ? "cancelled" : "closed" });
      h.workers[0].ready();assert.equal(h.session.busy, false);assert.equal(h.session.retainedSources, 0);
      assert.equal(h.session.observe(frame()), false);h.session.close();h.session.close();assert.equal(h.workers[0].terminated, 1);
    } finally { h.session.close(); }
  }
});

test("源/当前时间双重拒绝过期、未来与回退帧；错误回包关闭候选", async () => {
  const h = harness();try {
    await h.prepare();h.at(1050);assert.equal(h.session.observe(frame(5)), true);
    assert.equal(h.session.observe(frame(4)), false);assert.equal(h.session.observe(frame(5, { capturedAt: 1049 })), false);
    assert.deepEqual(await h.session.estimate(frame(), frame(5, { mediaTime: 1.3 }), pixels(), ["index"]), { ok: false, reason: "expired" });
    assert.deepEqual(await h.session.estimate(frame(), frame(5, { capturedAt: 1051 }), pixels(), ["index"]), { ok: false, reason: "future" });
    const pending = h.session.estimate(frame(), frame(5), pixels(), ["index"]);h.workers[0].estimated({ e: NaN });
    assert.deepEqual(await pending, { ok: false, reason: "invalid_response" });assert.equal(h.session.retainedSources, 0);
  } finally { h.session.close(); }
});

test("准备只能使用本会话观察过的完整帧身份，不能伪造同序号时间", async () => {
  const h = harness();try {
    h.session.observe(frame());
    assert.deepEqual(await h.session.prepare(frame(1, { capturedAt: 1009 }), pixels(), regions()), { ok: false, reason: "invalid_identity" });
    assert.equal(h.workers.length, 0);
    h.at(1030);h.session.observe(frame(3));
    assert.deepEqual(await h.session.prepare(frame(2), pixels(), regions()), { ok: false, reason: "invalid_identity" });
    const ready = h.session.prepare(frame(), pixels(), regions());h.workers[0].ready();assert.equal((await ready).ok, true);
  } finally { h.session.close(); }
});

test("没有后续帧时到期也会释放源像素和线程", async () => {
  const h = harness();try {
    await h.prepare();h.at(1161);
    await new Promise(resolve => setTimeout(resolve, 165));
    assert.equal(h.session.retainedSources, 0);assert.equal(h.workers[0].terminated, 1);
    assert.equal(h.session.observe(frame()), false);
    assert.equal(h.session.observe(frame(16)), true);
    const ready = h.session.prepare(frame(16), pixels(), regions());h.workers[1].ready();assert.equal((await ready).ok, true);
  } finally { h.session.close(); }
});

test("旧源到期只淘汰旧源，不取消仍有效的新源准备", async () => {
  const h = harness();try {
    await h.prepare();h.at(1050);h.session.observe(frame(5));
    const next = h.session.prepare(frame(5), pixels(), regions());h.at(1161);
    await new Promise(resolve => setTimeout(resolve, 165));
    assert.equal(h.workers[0].terminated, 0);assert.equal(h.session.busy, true);
    assert.equal(h.workers[0].controls.length, 1);
    h.workers[0].ready([frame(), frame(5)]);assert.equal((await next).ok, true);
    assert.equal(h.session.retainedSources, 1);
  } finally { h.session.close(); }
});
