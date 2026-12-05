import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createArWorkerTracker, type ArHandTrackerConfig } from "../src/lib/ar-hand-tracker.ts";

interface Request {
  kind: string;
  session: number;
  maxHands?: 1 | 2;
  sequence?: number;
}

function mockWorker() {
  const workers: TestWorker[] = [];
  class TestWorker {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: (event: { message: string }) => void;
    onmessageerror?: () => void;
    messages: { data: Request; transfer: Transferable[] }[] = [];
    terminated = false;
    readonly url: string | URL | undefined;
    constructor(url?: string | URL) { this.url = url; workers.push(this); }
    postMessage(data: Request, transfer: Transferable[]) { this.messages.push({ data, transfer }); }
    terminate() { this.terminated = true; }
    respond(data: unknown) { this.onmessage?.({ data }); }
    get latest() { return this.messages.at(-1)!.data; }
    ready() { this.respond({ kind: "ready", session: this.latest.session, maxHands: this.latest.maxHands }); }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  Object.defineProperty(globalThis, "Worker", { configurable: true, value: TestWorker });
  return {
    workers,
    restore() {
      if (original) Object.defineProperty(globalThis, "Worker", original);
      else Reflect.deleteProperty(globalThis, "Worker");
    },
  };
}

function frame(sequence = 7) {
  return { sequence, mediaTime: 2, observedAt: 10, width: 640, height: 480, image: {} as VideoFrame };
}

function result(session: number, sequence = 7, hands = 0) {
  return {
    kind: "result", session, sequence, computeMs: 10,
    landmarks: Array.from({ length: hands }, () => Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }))),
    handedness: Array.from({ length: hands }, (_, i) => i ? "Right" : "Left"),
  };
}

test("worker tracker defaults to one hand, transfers its selected snapshot and rejects another frame", async () => {
  const fixture = mockWorker();
  const tracker = createArWorkerTracker();
  try {
    const setup = tracker.initialize();
    const worker = fixture.workers[0];
    assert.deepEqual(worker.latest, { kind: "start", session: 1, maxHands: 1 });
    worker.ready();
    await setup;
    const captured = frame();
    const tracked = tracker.track(captured);
    assert.deepEqual(worker.messages.at(-1)?.transfer, [captured.image]);
    worker.respond(result(1, 8));
    await assert.rejects(tracked, /输入帧不匹配/);
    assert.equal(worker.terminated, true);
    assert.equal(tracker.closed, true);
    await assert.rejects(tracker.track(frame(9)), /输入帧不匹配/);
  } finally { tracker.close(); fixture.restore(); }
});

test("two-hand initialization acknowledges the limit and accepts two independent landmark sets", async () => {
  const fixture = mockWorker();
  const tracker = createArWorkerTracker();
  try {
    const setup = tracker.initialize({ maxHands: 2 });
    const worker = fixture.workers[0];
    assert.equal(worker.latest.maxHands, 2);
    worker.ready();
    await setup;
    assert.equal(tracker.maxHands, 2);
    const tracked = tracker.track(frame());
    worker.respond(result(1, 7, 2));
    assert.equal((await tracked).landmarks.length, 2);
    await tracker.configure({ maxHands: 2 });
    assert.equal(fixture.workers.length, 1);
    assert.equal(worker.messages.length, 2);
  } finally { tracker.close(); fixture.restore(); }
});

test("one↔two changes restart safely, cancel in-flight frames and ignore old callbacks and sessions", async () => {
  const fixture = mockWorker();
  const tracker = createArWorkerTracker();
  try {
    const initial = tracker.initialize();
    const oldWorker = fixture.workers[0];
    oldWorker.ready();
    await initial;
    const previous = assert.rejects(tracker.track(frame()), /配置已更新/);
    let configured = false;
    const changed = tracker.configure({ maxHands: 2 }).then(() => { configured = true; });
    const next = fixture.workers[1];
    assert.equal(oldWorker.terminated, true);
    assert.deepEqual(next.latest, { kind: "start", session: 2, maxHands: 2 });
    oldWorker.respond(result(1));
    oldWorker.onerror?.({ message: "迟到的旧Worker错误" });
    oldWorker.onmessageerror?.();
    next.respond({ kind: "ready", session: 1, maxHands: 1 });
    await Promise.resolve();
    assert.equal(configured, false);
    assert.equal(tracker.closed, false);
    next.ready();
    await changed;
    await previous;
    const accepted = tracker.track(frame(9));
    next.respond(result(1, 9, 1));
    next.respond(result(2, 9, 2));
    assert.equal((await accepted).landmarks.length, 2);
    const single = tracker.configure({ maxHands: 1 });
    const last = fixture.workers[2];
    assert.equal(next.terminated, true);
    assert.deepEqual(last.latest, { kind: "start", session: 3, maxHands: 1 });
    last.ready();
    await single;
    assert.equal(tracker.maxHands, 1);
    const one = tracker.track(frame());
    last.respond(result(3, 7, 1));
    assert.equal((await one).landmarks.length, 1);
  } finally { tracker.close(); fixture.restore(); }
});

test("change during initialization rejects the old setup without closing the replacement", async () => {
  const fixture = mockWorker();
  const tracker = createArWorkerTracker();
  try {
    const oldSetup = assert.rejects(tracker.initialize(), /配置已更新/);
    const replacement = tracker.configure({ maxHands: 2 });
    fixture.workers[0].ready();
    fixture.workers[1].ready();
    await Promise.all([oldSetup, replacement]);
    assert.equal(tracker.closed, false);
    assert.equal(tracker.maxHands, 2);
  } finally { tracker.close(); fixture.restore(); }
});

test("delivered old result loses validity when configuration changes before its continuation", async () => {
  const fixture = mockWorker();
  const tracker = createArWorkerTracker();
  try {
    const setup = tracker.initialize();
    fixture.workers[0].ready();
    await setup;
    const oldFrame = assert.rejects(tracker.track(frame()), /配置已更新/);
    fixture.workers[0].respond(result(1));
    const replacement = tracker.configure({ maxHands: 2 });
    fixture.workers[1].ready();
    await Promise.all([oldFrame, replacement]);
    assert.equal(tracker.closed, false);
  } finally { tracker.close(); fixture.restore(); }
});

test("invalid limits leave the session intact; unconfirmed config and closed sessions reject", async () => {
  const fixture = mockWorker();
  const tracker = createArWorkerTracker();
  try {
    await assert.rejects(tracker.track(frame()), /未就绪/);
    for (const maxHands of [0, 3, -1, 1.5, NaN, Infinity, null, "2"]) {
      await assert.rejects(tracker.initialize({ maxHands } as ArHandTrackerConfig), /最大手数/);
    }
    assert.equal(fixture.workers[0].messages.length, 0);
    const setup = tracker.initialize({ maxHands: 2 });
    fixture.workers[0].respond({ kind: "ready", session: 1, maxHands: 1 });
    await assert.rejects(setup, /配置未生效/);
    assert.equal(tracker.closed, true);
    await assert.rejects(tracker.configure({ maxHands: 1 }), /配置未生效/);
  } finally { tracker.close(); fixture.restore(); }
});

test("single-hand session rejects excess or non-finite landmarks and retains the single-request guard", async () => {
  const fixture = mockWorker();
  const tracker = createArWorkerTracker();
  try {
    const setup = tracker.initialize();
    const worker = fixture.workers[0];
    worker.ready();
    await setup;
    const first = tracker.track(frame());
    await assert.rejects(tracker.track(frame(8)), /进行中的请求/);
    worker.respond(result(1, 7, 2));
    await assert.rejects(first, /无效关键点/);
    const invalid = tracker.track(frame(8));
    const payload = result(1, 8, 1);
    payload.landmarks[0][0].x = NaN;
    worker.respond(payload);
    await assert.rejects(invalid, /无效关键点/);
  } finally { tracker.close(); fixture.restore(); }
});

test("initialization and an unresponsive first frame preserve terminal resource cleanup", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const fixture = mockWorker();
  const startupTracker = createArWorkerTracker();
  const frameTracker = createArWorkerTracker();
  try {
    const startup = assert.rejects(startupTracker.initialize(), /响应超时/);
    context.mock.timers.tick(15_000);
    await startup;
    assert.equal(startupTracker.closed, true);
    assert.equal(fixture.workers[0].terminated, true);
    const setup = frameTracker.initialize();
    fixture.workers[1].ready();
    await setup;
    const tracking = assert.rejects(frameTracker.track(frame()), /响应超时/);
    context.mock.timers.tick(15_000);
    await tracking;
    assert.equal(frameTracker.closed, true);
    assert.equal(fixture.workers[1].terminated, true);
  } finally { startupTracker.close(); frameTracker.close(); fixture.restore(); }
});

test("a cold first frame can finish after 2.55 seconds while later frames retain the two-second timeout", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const fixture = mockWorker();
  const tracker = createArWorkerTracker();
  try {
    const setup = tracker.initialize(); const worker = fixture.workers[0]; worker.ready(); await setup;
    const cold = tracker.track(frame());
    context.mock.timers.tick(2_550);
    assert.equal(tracker.closed, false);
    worker.respond(result(1));
    assert.equal((await cold).sequence, 7);
    const stalled = assert.rejects(tracker.track(frame(8)), /响应超时/);
    context.mock.timers.tick(1_999);
    assert.equal(tracker.closed, false);
    context.mock.timers.tick(1);
    await stalled;
    assert.equal(tracker.closed, true);
    assert.equal(worker.terminated, true);
  } finally { tracker.close(); fixture.restore(); }
});

test("a new hand-limit session gets a fresh cold-frame allowance and ignores the retired worker", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const fixture = mockWorker();
  const tracker = createArWorkerTracker();
  try {
    const setup = tracker.initialize(); const oldWorker = fixture.workers[0]; oldWorker.ready(); await setup;
    const initial = tracker.track(frame()); oldWorker.respond(result(1)); await initial;
    const previous = assert.rejects(tracker.track(frame(8)), /配置已更新/);
    const changed = tracker.configure({ maxHands: 2 });
    const worker = fixture.workers[1]; worker.ready(); await changed; await previous;
    const cold = tracker.track(frame(9));
    oldWorker.respond(result(1, 8)); worker.respond(result(1, 9));
    context.mock.timers.tick(2_550);
    assert.equal(tracker.closed, false);
    assert.equal(oldWorker.terminated, true);
    worker.respond(result(2, 9, 2));
    assert.equal((await cold).landmarks.length, 2);
    const stalled = assert.rejects(tracker.track(frame(10)), /响应超时/);
    context.mock.timers.tick(2_000); await stalled;
    assert.equal(tracker.closed, true);
  } finally { tracker.close(); fixture.restore(); }
});

test("invalid or failed first replies keep cold-frame waiting until a valid matching result", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const fixture = mockWorker();
  const tracker = createArWorkerTracker();
  try {
    const setup = tracker.initialize(); const worker = fixture.workers[0]; worker.ready(); await setup;
    const invalid = assert.rejects(tracker.track(frame()), /无效关键点/);
    const payload = result(1, 7, 1); payload.landmarks[0][0].x = NaN;
    worker.respond(payload); await invalid;
    const failed = assert.rejects(tracker.track(frame(8)), /controlled first-frame failure/);
    worker.respond({ kind: "error", session: 1, message: "controlled first-frame failure" }); await failed;
    const cold = tracker.track(frame(9));
    context.mock.timers.tick(2_550); assert.equal(tracker.closed, false);
    worker.respond(result(1, 9)); await cold;
    const steady = tracker.track(frame(10));
    context.mock.timers.tick(1_900); worker.respond(result(1, 10)); await steady;
    assert.equal(tracker.closed, false);
  } finally { tracker.close(); fixture.restore(); }
});

test("closing during the cold first frame cancels its allowance and rejects late replies", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const fixture = mockWorker();
  const tracker = createArWorkerTracker();
  try {
    const setup = tracker.initialize(); const worker = fixture.workers[0]; worker.ready(); await setup;
    const cold = assert.rejects(tracker.track(frame()), /已关闭/);
    context.mock.timers.tick(1_000); tracker.close(); await cold;
    worker.respond(result(1));
    context.mock.timers.tick(15_000);
    assert.equal(tracker.closed, true);
    assert.equal(worker.terminated, true);
    await assert.rejects(tracker.track(frame(8)), /已关闭/);
  } finally { tracker.close(); fixture.restore(); }
});

function workerProtocol(outputBatch = false) {
  const replies: Record<string, unknown>[] = [];
  const limits: number[] = [];
  const fakeTrackers: { closed: boolean; close(): void; detectForVideo(): object }[] = [];
  const self: { location?: { href: string }; onmessage?: (event: { data: unknown }) => Promise<void>; postMessage(data: Record<string, unknown>): void } = {
    location: outputBatch ? { href: "http://localhost/ar/hand-tracker.worker.js?gpuOutputBatch=1" } : undefined,
    postMessage(data) { replies.push(data); },
  };
  const context = vm.createContext({ self, URL, performance: { now: () => 10 },
    mockCreateTracker: async (maxHands: number) => {
      limits.push(maxHands);
      const fake = {
        closed: false,
        close() { this.closed = true; },
        detectForVideo() { return { landmarks: [], handedness: [] }; },
      };
      fakeTrackers.push(fake);
      return fake;
    },
  });
  vm.runInContext(readFileSync(new URL("../public/ar/hand-tracker.worker.js", import.meta.url), "utf8"), context);
  // 只替换资产加载入口，执行真实Worker消息处理；测试不加载模型或输入图像。
  vm.runInContext("createTracker = mockCreateTracker", context);
  return { replies, limits, fakeTrackers, send: (data: unknown) => self.onmessage!({ data }) };
}

test("worker forwards limits, acknowledges sessions, releases stale frames and defaults to one hand", async () => {
  const protocol = workerProtocol();
  await protocol.send({ kind: "start", session: 1 });
  assert.equal(protocol.limits[0], 1);
  await protocol.send({ kind: "start", session: 2, maxHands: 2 });
  assert.equal(protocol.limits[1], 2);
  assert.equal(protocol.fakeTrackers[0].closed, true);
  assert.equal(protocol.replies.at(-1)?.maxHands, 2);
  assert.equal(protocol.replies.at(-1)?.session, 2);
  let closed = 0;
  const count = protocol.replies.length;
  await protocol.send({ kind: "frame", session: 1, sequence: 7, mediaTime: 2, image: { close() { closed++; } } });
  assert.equal(closed, 1);
  assert.equal(protocol.replies.length, count);
  await protocol.send({ kind: "frame", session: 2, sequence: 8, mediaTime: 3, image: { close() { closed++; } } });
  assert.equal(closed, 2);
  assert.equal(protocol.replies.at(-1)?.kind, "result");
  assert.equal(protocol.replies.at(-1)?.session, 2);
  assert.equal(protocol.replies.at(-1)?.sequence, 8);
  for (const maxHands of [0, 3, null, "2", NaN]) {
    await protocol.send({ kind: "start", session: 3, maxHands });
    assert.equal(protocol.replies.at(-1)?.kind, "error");
  }
  await protocol.send({ kind: "start", session: 1, maxHands: 1 });
  assert.equal(protocol.replies.at(-1)?.kind, "error");
  assert.deepEqual(protocol.limits, [1, 2]);
});

test("overlapping worker startups close the superseded tracker and acknowledge only the latest session", async () => {
  const protocol = workerProtocol();
  const oldSetup = protocol.send({ kind: "start", session: 1, maxHands: 1 });
  const newSetup = protocol.send({ kind: "start", session: 2, maxHands: 2 });
  await Promise.all([oldSetup, newSetup]);
  assert.equal(protocol.fakeTrackers[0].closed, true);
  assert.equal(protocol.fakeTrackers[1].closed, false);
  assert.equal(protocol.replies.length, 1);
  assert.equal(protocol.replies[0].kind, "ready");
  assert.equal(protocol.replies[0].session, 2);
});

test("GPU output batching requires the explicit build flag and preserves it after reconfiguration", async () => {
  const previous = process.env.NEXT_PUBLIC_AR_GPU_OUTPUT_BATCH;
  try {
    for (const flag of [undefined, "0", "true", "1"]) {
      if (flag === undefined) delete process.env.NEXT_PUBLIC_AR_GPU_OUTPUT_BATCH;
      else process.env.NEXT_PUBLIC_AR_GPU_OUTPUT_BATCH = flag;
      const fixture = mockWorker();
      const tracker = createArWorkerTracker();
      try {
        const expected = flag === "1" ? "/ar/hand-tracker.worker.js?gpuOutputBatch=1" : "/ar/hand-tracker.worker.js";
        assert.equal(fixture.workers[0].url, expected);
        const setup = tracker.initialize(); fixture.workers[0].ready(); await setup;
        const changed = tracker.configure({ maxHands: 2 }); fixture.workers[1].ready(); await changed;
        assert.equal(fixture.workers[1].url, expected);
      } finally { tracker.close(); fixture.restore(); }
    }
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_AR_GPU_OUTPUT_BATCH;
    else process.env.NEXT_PUBLIC_AR_GPU_OUTPUT_BATCH = previous;
  }
});

test("batch-enabled overlapping startups serialize creation and acknowledge only the latest session", async () => {
  const protocol = workerProtocol(true);
  await Promise.all([protocol.send({ kind: "start", session: 1, maxHands: 1 }), protocol.send({ kind: "start", session: 2, maxHands: 2 })]);
  assert.deepEqual(protocol.limits, [2]);
  assert.equal(protocol.fakeTrackers.length, 1);
  assert.equal(protocol.fakeTrackers[0].closed, false);
  assert.equal(protocol.replies.length, 1);
  assert.equal(protocol.replies[0].session, 2);
});
