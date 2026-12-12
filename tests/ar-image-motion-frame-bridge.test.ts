import assert from "node:assert/strict";
import test from "node:test";
import { createArImageMotionFrameBridge } from "../src/lib/ar-image-motion-frame-bridge.ts";
import type { ArSegFrameIdentity } from "../src/lib/ar-seg-mask.ts";
import type { ArImageMotionWorkerRequest, ArImageMotionWorkerResponse } from "../src/lib/ar-image-motion-worker.ts";

const makeFrame = (sequence: number, capturedAt: number): ArSegFrameIdentity => ({
  sessionEpoch: 1, sequence, mediaTime: sequence / 30, capturedAt,
  sourceWidth: 32, sourceHeight: 32, layoutKey: "32:32",
});
const rgba = () => new Uint8ClampedArray(32 * 32 * 4).fill(127);
const regions = [{ key: "index:0", bounds: { x: 4, y: 4, width: 16, height: 16 } }];

test("桥接器按完整帧身份保留两帧并共享准备/匹配像素", async () => {
  let clock = 1000;
  const workers: MockWorker[] = [];
  class MockWorker {
    onmessage: ((event: MessageEvent<ArImageMotionWorkerResponse>) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessageerror: (() => void) | null = null;
    requests: ArImageMotionWorkerRequest[] = [];
    terminated = 0;
    postMessage(request: ArImageMotionWorkerRequest, transfer: Transferable[] = []) {
      this.requests.push(structuredClone(request, { transfer }));
    }
    terminate() { this.terminated++; }
    respondPrepared() {
      const request = this.requests.at(-1)!;
      assert.equal(request.type, "prepare");
      if (request.type !== "prepare") return;
      this.onmessage?.({ data: { type: "prepared", id: request.id, generation: request.generation,
        source: request.source, keys: request.regions.map(region => region.key), retained: [request.source] } } as MessageEvent<ArImageMotionWorkerResponse>);
    }
    respondEstimated() {
      const request = this.requests.at(-1)!;
      assert.equal(request.type, "estimate");
      if (request.type !== "estimate") return;
      this.onmessage?.({ data: { type: "estimated", id: request.id, generation: request.generation,
        source: request.source, current: request.current, results: request.keys.map(key => ({ key, motion: {
          accepted: true, a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, features: 10, matches: 9, inliers: 8,
          maximumInlierResidual: .2,
        } })) } } as MessageEvent<ArImageMotionWorkerResponse>);
    }
  }
  const bridge = createArImageMotionFrameBridge({ enabled: true, now: () => clock,
    workerFactory() { const worker = new MockWorker(); workers.push(worker); return worker as unknown as Worker; } });
  try {
    const source = makeFrame(1, 1000);
    assert.equal(bridge.capture(source, rgba()), true);
    const prepared = bridge.prepare(source, regions);
    workers[0].respondPrepared();
    assert.equal((await prepared).ok, true);
    const current = makeFrame(2, 1020);
    clock = current.capturedAt;
    assert.equal(bridge.capture(current, rgba()), true);
    const estimated = bridge.estimate(current);
    workers[0].respondEstimated();
    assert.equal((await estimated).ok, true);
    assert.equal(bridge.rgbaFrames, 0);
    assert.equal(bridge.capturedFrames, 2);
  } finally { bridge.close(); }
  assert(workers.every(worker => worker.terminated === 1));
});

test("过期帧自动释放，复位后迟到回包不能复活源", async () => {
  let clock = 1000;
  const workers: MockWorker[] = [];
  class MockWorker {
    onmessage: ((event: MessageEvent<ArImageMotionWorkerResponse>) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessageerror: (() => void) | null = null;
    requests: ArImageMotionWorkerRequest[] = [];
    terminated = 0;
    postMessage(request: ArImageMotionWorkerRequest, transfer: Transferable[] = []) { this.requests.push(structuredClone(request, { transfer })); }
    terminate() { this.terminated++; }
    respondPrepared() {
      const request = this.requests.at(-1)!;
      if (request.type !== "prepare") return;
      this.onmessage?.({ data: { type: "prepared", id: request.id, generation: request.generation,
        source: request.source, keys: request.regions.map(region => region.key), retained: [request.source] } } as MessageEvent<ArImageMotionWorkerResponse>);
    }
  }
  const bridge = createArImageMotionFrameBridge({ enabled: true, now: () => clock,
    workerFactory() { const worker = new MockWorker(); workers.push(worker); return worker as unknown as Worker; } });
  const source = makeFrame(1, 1000);
  assert.equal(bridge.capture(source, rgba()), true);
  const pending = bridge.prepare(source, regions);
  assert.equal(workers.length, 1);
  clock = 1200;
  assert.equal(bridge.observe(makeFrame(2, 1200)), true);
  assert.equal(bridge.capturedFrames, 0);
  bridge.reset();
  clock = 1230;
  assert.equal(bridge.capture(makeFrame(3, 1230), rgba()), true);
  assert.equal(bridge.capturedFrames, 1);
  assert.equal((await pending).ok, false);
  // 复位后仍可能收到旧Worker的回调；它不得复活已清除的源身份。
  workers[0].respondPrepared();
  assert.equal(bridge.preparedSource, undefined);
  assert.equal(bridge.capturedFrames, 1);
  bridge.close();
  assert(workers.every(worker => worker.terminated === 1));
});
