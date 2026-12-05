import assert from "node:assert/strict";
import test from "node:test";
import { createArMaterialJobs, type MaterialJob, type MaterialJobOptions, type MaterialQueueOptions, type MaterialRequest, type MaterialResult } from "../src/lib/ar-material-jobs.ts";

function testBitmap() {
  const state = { closed: 0 };
  const image = {
    width: 2, height: 2,
    close() { state.closed++; },
  } as unknown as ImageBitmap;
  return { image, state };
}

function materialJob(textureId: number): MaterialJob {
  return { textureId, canvasWidth: 8, canvasHeight: 16, material: {} as MaterialJob["material"] };
}

async function withHarness(run: (h: ReturnType<typeof installHarness>) => Promise<void> | void, options?: MaterialQueueOptions) {
  const h = installHarness(options);
  try { await run(h); } finally { h.restore(); }
}

function installHarness(options?: MaterialQueueOptions) {
  const previousWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  const previousCreateBitmap = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  const copies: ReturnType<typeof testBitmap>[] = [];
  let copyFactory = () => {
    const copy = testBitmap();
    copies.push(copy);
    return Promise.resolve(copy.image);
  };
  const workers: MockWorker[] = [];
  class MockWorker {
    onmessage: ((event: MessageEvent<MaterialResult>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    onmessageerror: (() => void) | null = null;
    requests: { request: MaterialRequest; transfer: Transferable[] }[] = [];
    postError: Error | undefined;
    terminated = 0;
    constructor() { workers.push(this); }
    postMessage(request: MaterialRequest, transfer: Transferable[]) {
      if (this.postError) throw this.postError;
      this.requests.push({ request, transfer });
    }
    terminate() { this.terminated++; }
    respond(result: MaterialResult) {
      this.onmessage?.({ data: result } as MessageEvent<MaterialResult>);
    }
  }
  Object.defineProperty(globalThis, "Worker", { configurable: true, writable: true, value: MockWorker });
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true, writable: true, value: () => copyFactory(),
  });
  const grain = {} as ImageData;
  const jobs = createArMaterialJobs(() => grain, options);
  const worker = workers[0];
  assert.ok(worker);
  return {
    jobs, worker, copies, grain,
    deferCopy() {
      let resolve!: (image: ImageBitmap) => void;
      copyFactory = () => new Promise<ImageBitmap>(fulfill => { resolve = fulfill; });
      return (image: ImageBitmap) => resolve(image);
    },
    restore() {
      jobs.close();
      if (previousWorker) Object.defineProperty(globalThis, "Worker", previousWorker);
      else Reflect.deleteProperty(globalThis, "Worker");
      if (previousCreateBitmap) Object.defineProperty(globalThis, "createImageBitmap", previousCreateBitmap);
      else Reflect.deleteProperty(globalThis, "createImageBitmap");
    },
  };
}

test("材质任务只允许一个在途请求，并复用已登记纹理和颗粒", async () => {
  await withHarness(async h => {
    const texture = testBitmap().image;
    const results: MaterialResult[] = [];
    assert.equal(h.jobs.submit(texture, materialJob(1), [1], result => results.push(result)), true);
    assert.equal(h.jobs.submit(texture, materialJob(2), [2], result => results.push(result)), false);
    await Promise.resolve();
    assert.equal(h.copies.length, 1);
    assert.equal(h.worker.requests.length, 1);
    assert.equal(h.worker.requests[0].request.copy, h.copies[0].image);
    assert.equal(h.worker.requests[0].request.grain, h.grain);
    assert.deepEqual(h.worker.requests[0].transfer, [h.copies[0].image]);
    const first = testBitmap();
    h.worker.respond({ bitmap: first.image });
    assert.equal(results.length, 1);
    assert.equal("bitmap" in results[0] && results[0].bitmap, first.image);
    assert.equal(first.state.closed, 0);

    assert.equal(h.jobs.submit(texture, materialJob(1), [1], result => results.push(result)), true);
    assert.equal(h.worker.requests.length, 2);
    assert.equal(h.copies.length, 1);
    assert.equal(h.worker.requests[1].request.copy, undefined);
    assert.equal(h.worker.requests[1].request.grain, undefined);
    assert.deepEqual(h.worker.requests[1].transfer, []);
    h.worker.respond({ bitmap: testBitmap().image });
  });
});

test("已登记纹理的同步传输异常会在 submit 返回前通知调用方", async () => {
  await withHarness(async h => {
    const texture = testBitmap().image;
    h.jobs.submit(texture, materialJob(1), [1], () => {});
    await Promise.resolve();
    h.worker.respond({ bitmap: testBitmap().image });
    h.worker.postError = new Error("injected cached texture transfer failure");
    const events: string[] = [];
    const results: MaterialResult[] = [];
    const accepted = h.jobs.submit(texture, materialJob(1), [1], result => {
      events.push("callback");
      results.push(result);
    });
    events.push("returned");
    assert.equal(accepted, true);
    assert.deepEqual(events, ["callback", "returned"]);
    assert.deepEqual(results, [{ error: "Error: injected cached texture transfer failure" }]);
    assert.equal(h.jobs.closed, true);
    assert.equal(h.worker.terminated, 1);
    assert.equal(h.jobs.submit(texture, materialJob(1), [1], () => assert.fail("closed callback")), false);
  });
});

test("关闭时仍在复制的位图在复制完成后释放，且不会传入已关闭 Worker", async () => {
  await withHarness(async h => {
    const resolveCopy = h.deferCopy();
    let callbacks = 0;
    assert.equal(h.jobs.submit(testBitmap().image, materialJob(1), [1], () => { callbacks++; }), true);
    h.jobs.close();
    h.jobs.close();
    const lateCopy = testBitmap();
    resolveCopy(lateCopy.image);
    await Promise.resolve();
    assert.equal(lateCopy.state.closed, 1);
    assert.equal(h.worker.requests.length, 0);
    assert.equal(h.worker.terminated, 1);
    assert.equal(callbacks, 0);
  });
});

test("无等待回调的重复或关闭后位图结果会被释放", async () => {
  await withHarness(async h => {
    let callbacks = 0;
    h.jobs.submit(testBitmap().image, materialJob(1), [1], () => { callbacks++; });
    await Promise.resolve();
    h.worker.respond({ bitmap: testBitmap().image });
    const duplicate = testBitmap();
    h.worker.respond({ bitmap: duplicate.image });
    h.jobs.close();
    const late = testBitmap();
    h.worker.respond({ bitmap: late.image });
    assert.equal(callbacks, 1);
    assert.equal(duplicate.state.closed, 1);
    assert.equal(late.state.closed, 1);
  });
});

test("纹理替换请求登记新副本并退休已离开活动清单的纹理", async () => {
  await withHarness(async h => {
    h.jobs.submit(testBitmap().image, materialJob(1), [1], () => {});
    await Promise.resolve();
    h.worker.respond({ bitmap: testBitmap().image });
    h.jobs.submit(testBitmap().image, materialJob(2), [2], () => {});
    await Promise.resolve();
    assert.equal(h.copies.length, 2);
    assert.deepEqual(h.worker.requests[1].request.retire, [1]);
    assert.equal(h.worker.requests[1].request.textureId, 2);
    assert.equal(h.worker.requests[1].request.copy, h.copies[1].image);
    h.worker.respond({ bitmap: testBitmap().image });
  });
});

test("Worker 执行失败会关闭管线并只通知当前任务一次", async () => {
  await withHarness(async h => {
    const results: MaterialResult[] = [];
    h.jobs.submit(testBitmap().image, materialJob(1), [1], result => results.push(result));
    await Promise.resolve();
    h.worker.respond({ error: "material paint failure" });
    assert.equal(h.jobs.closed, true);
    assert.equal(h.worker.terminated, 1);
    assert.deepEqual(results, [{ error: "material paint failure" }]);
    h.worker.onmessageerror?.();
    assert.equal(h.worker.terminated, 1);
    assert.equal(results.length, 1);
  });
});

function queueOptions(key: string, overrides: Partial<MaterialJobOptions> = {}): MaterialJobOptions {
  return { key, isCurrent: () => true, onDiscard() {}, ...overrides };
}

test("候选五指任务在上一个回包后立即连续提交，始终只有一个实际在途任务", async () => {
  await withHarness(async h => {
    const texture = testBitmap().image;
    const completed: number[] = [];
    for (let finger = 0; finger < 5; finger++) {
      assert.equal(h.jobs.submit(texture, materialJob(1), [1], () => completed.push(finger), queueOptions(`hand:${finger}`)), true);
    }
    await Promise.resolve();
    assert.equal(h.worker.requests.length, 1);
    assert.equal(h.copies.length, 1);
    for (let finger = 0; finger < 5; finger++) {
      h.worker.respond({ bitmap: testBitmap().image });
      assert.equal(h.worker.requests.length, Math.min(5, finger + 2));
      assert.deepEqual(completed, Array.from({ length: finger + 1 }, (_, i) => i));
    }
    assert.equal(h.copies.length, 1);
  }, { maxQueuedJobs: 10 });
});

test("同指位仅保留最新排队任务，容量用尽拒绝新指位且不会提前复制", async () => {
  await withHarness(async h => {
    const discarded: string[] = [];
    h.jobs.submit(testBitmap().image, materialJob(1), [1], () => {}, queueOptions("active"));
    assert.equal(h.jobs.submit(testBitmap().image, materialJob(2), [2], () => assert.fail("superseded"), queueOptions("finger", { onDiscard: () => discarded.push("old") })), true);
    assert.equal(h.jobs.submit(testBitmap().image, materialJob(3), [3], () => {}, queueOptions("finger")), true);
    assert.equal(h.jobs.submit(testBitmap().image, materialJob(4), [4], () => {}, queueOptions("extra")), false);
    await Promise.resolve();
    assert.deepEqual(discarded, ["old"]);
    assert.equal(h.copies.length, 1);
    h.worker.respond({ bitmap: testBitmap().image });
    await Promise.resolve();
    assert.equal(h.worker.requests[1].request.textureId, 3);
    assert.equal(h.copies.length, 2);
    h.worker.respond({ bitmap: testBitmap().image });
  }, { maxQueuedJobs: 1 });
});

test("会话或可见性失效的排队任务被丢弃，继续执行下一个有效指位", async () => {
  await withHarness(async h => {
    const texture = testBitmap().image;
    let valid = true, discarded = 0;
    h.jobs.submit(texture, materialJob(1), [1], () => { valid = false; }, queueOptions("active"));
    h.jobs.submit(texture, materialJob(1), [1], () => assert.fail("stale callback"), queueOptions("stale", { isCurrent: () => valid, onDiscard: () => { discarded++; } }));
    h.jobs.submit(texture, materialJob(1), [1], () => {}, queueOptions("current"));
    await Promise.resolve();
    h.worker.respond({ bitmap: testBitmap().image });
    assert.equal(discarded, 1);
    assert.equal(h.worker.requests.length, 2);
    assert.equal(h.jobs.closed, false);
    h.worker.respond({ bitmap: testBitmap().image });
  }, { maxQueuedJobs: 10 });
});

test("异步复制期间失效的任务释放副本，并继续队列而不触发故障回退", async () => {
  await withHarness(async h => {
    let valid = true, discarded = 0;
    const resolveCopy = h.deferCopy();
    h.jobs.submit(testBitmap().image, materialJob(1), [1], () => assert.fail("invalid callback"), queueOptions("active", { isCurrent: () => valid, onDiscard: () => { discarded++; } }));
    valid = false;
    const copy = testBitmap();
    resolveCopy(copy.image);
    await Promise.resolve();
    assert.equal(copy.state.closed, 1);
    assert.equal(discarded, 1);
    assert.equal(h.worker.requests.length, 0);
    assert.equal(h.jobs.closed, false);
  }, { maxQueuedJobs: 10 });
});

test("关闭清空活动与排队指位，迟到复制和 Worker 位图均释放", async () => {
  await withHarness(async h => {
    const discarded: string[] = [];
    const resolveCopy = h.deferCopy();
    for (const key of ["active", "queued"]) {
      h.jobs.submit(testBitmap().image, materialJob(1), [1], () => assert.fail("closed callback"), queueOptions(key, { onDiscard: () => discarded.push(key) }));
    }
    h.jobs.close();
    const copy = testBitmap(); resolveCopy(copy.image); await Promise.resolve();
    const late = testBitmap(); h.worker.respond({ bitmap: late.image });
    assert.deepEqual(discarded, ["active", "queued"]);
    assert.equal(copy.state.closed, 1);
    assert.equal(late.state.closed, 1);
    assert.equal(h.worker.requests.length, 0);
  }, { maxQueuedJobs: 10 });
});

test("队列实际提交时使用最新活动纹理清单，退休旧纹理", async () => {
  await withHarness(async h => {
    let live = [1];
    h.jobs.submit(testBitmap().image, materialJob(1), [1], () => {}, queueOptions("active"));
    h.jobs.submit(testBitmap().image, materialJob(2), [1, 2], () => {}, queueOptions("next", { getLiveTextures: () => live }));
    await Promise.resolve();
    live = [2];
    h.worker.respond({ bitmap: testBitmap().image });
    await Promise.resolve();
    assert.deepEqual(h.worker.requests[1].request.retire, [1]);
    h.worker.respond({ bitmap: testBitmap().image });
  }, { maxQueuedJobs: 10 });
});

test("回调关闭管线后停止连续提交，排队任务收到丢弃通知", async () => {
  await withHarness(async h => {
    let discarded = 0;
    h.jobs.submit(testBitmap().image, materialJob(1), [1], () => h.jobs.close(), queueOptions("active"));
    h.jobs.submit(testBitmap().image, materialJob(1), [1], () => assert.fail("after close"), queueOptions("queued", { onDiscard: () => { discarded++; } }));
    await Promise.resolve(); h.worker.respond({ bitmap: testBitmap().image });
    assert.equal(h.worker.requests.length, 1);
    assert.equal(discarded, 1);
    assert.equal(h.jobs.closed, true);
  }, { maxQueuedJobs: 10 });
});

test("Worker 故障丢弃排队任务并只向活动任务通知一次错误", async () => {
  await withHarness(async h => {
    const results: MaterialResult[] = [];
    let discarded = 0;
    h.jobs.submit(testBitmap().image, materialJob(1), [1], result => results.push(result), queueOptions("active"));
    h.jobs.submit(testBitmap().image, materialJob(1), [1], () => assert.fail("queued failure"), queueOptions("queued", { onDiscard: () => { discarded++; } }));
    await Promise.resolve();
    h.worker.respond({ error: "injected paint failure" });
    h.worker.onmessageerror?.();
    assert.deepEqual(results, [{ error: "injected paint failure" }]);
    assert.equal(discarded, 1);
    assert.equal(h.worker.terminated, 1);
  }, { maxQueuedJobs: 10 });
});
