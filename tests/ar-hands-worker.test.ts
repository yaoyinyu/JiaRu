import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import vm from "node:vm";
import test from "node:test";
import { createArHandsWorkerTracker, type ArHandsCompatibleTracker, type ArHandsResults } from "../src/lib/ar-hands-worker.ts";

const options = { maxNumHands: 1, modelComplexity: 1, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 };
const points = () => Array.from({ length: 21 }, () => ({ x: 0.4, y: 0.5, z: -0.1 }));
const result = (): ArHandsResults => ({ multiHandLandmarks: [points()], multiHandedness: [{ label: "Left", score: 0.9 }] });

function fixture() {
  class Frame {
    closed = 0;
    clones: Frame[] = [];
    displayWidth = 720;
    displayHeight = 1560;
    clone() { const frame = new Frame(); this.clones.push(frame); return frame; }
    close() { this.closed++; }
  }
  class TestWorker {
    static instances: TestWorker[] = [];
    messages: { data: Record<string, unknown>; transfer: Transferable[] }[] = [];
    terminated = 0;
    onmessage?: (event: { data: unknown }) => void;
    onerror?: (event: { message: string }) => void;
    onmessageerror?: () => void;
    readonly url: string;
    constructor(url: string) { this.url = url; TestWorker.instances.push(this); }
    terminate() { this.terminated++; }
    postMessage(data: Record<string, unknown>, transfer: Transferable[]) { this.messages.push({ data, transfer }); }
    get latest() { return this.messages.at(-1)!.data; }
    reply(extra: object) { this.onmessage?.({ data: { session: this.latest.session, id: this.latest.id, ...extra } }); }
  }
  const names = ["Worker", "VideoFrame", "OffscreenCanvas"] as const;
  const saved = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  for (const [i, value] of [TestWorker, Frame, class {}].entries()) Object.defineProperty(globalThis, names[i], { configurable: true, value });
  let fallbackCalls = 0;
  let fallbackClosed = 0;
  let forwarded = 0;
  let fallbackCallback: (r: ArHandsResults) => void = () => {};
  const fallback: ArHandsCompatibleTracker = { initialize: async () => {}, setOptions: async () => {}, close: () => { fallbackClosed++; },
    onResults: cb => { fallbackCallback = cb; }, send: async () => { forwarded++; await Promise.resolve(); fallbackCallback(result()); } };
  const tracker = createArHandsWorkerTracker(async () => { fallbackCalls++; return fallback; });
  const worker = TestWorker.instances[0];
  return { tracker, worker, Frame, fallback, get fallbackCalls() { return fallbackCalls; }, get fallbackClosed() { return fallbackClosed; }, get forwarded() { return forwarded; },
    async ready() { const init = tracker.initialize(); worker.reply({ kind: "ready", options: worker.latest.options }); await init; },
    restore() { tracker.close(); names.forEach((name, i) => { if (saved[i]) Object.defineProperty(globalThis, name, saved[i]!); else Reflect.deleteProperty(globalThis, name); }); } };
}

test("same SDK tracker clones native input, serializes requests and delivers before completion", async () => {
  const f = fixture();
  try {
    await f.ready();
    const input = new f.Frame();
    let delivered = false;
    f.tracker.onResults(r => { delivered = true; assert.deepEqual(r, result()); });
    const work = f.tracker.send({ image: input as unknown as VideoFrame });
    assert.equal(input.clones.length, 1);
    assert.equal(f.worker.messages.at(-1)!.transfer[0], input.clones[0]);
    assert.equal(input.closed, 0);
    await assert.rejects(f.tracker.send({ image: input as unknown as VideoFrame }), /进行中/);
    assert.equal(input.clones.length, 1);
    f.worker.reply({ kind: "result", result: result() });
    await work;
    assert(delivered);
    assert.equal(f.fallbackCalls, 0);
  } finally { f.restore(); }
});

test("configuration changes acknowledge one and two hands; stale identities are ignored", async () => {
  const f = fixture();
  try {
    await f.ready();
    const changed = f.tracker.setOptions({ ...options, maxNumHands: 2 });
    f.worker.onmessage?.({ data: { session: -1, id: f.worker.latest.id, kind: "configured", options } });
    f.worker.reply({ kind: "configured", options: f.worker.latest.options });
    await changed;
    const work = f.tracker.send({ image: new f.Frame() as unknown as VideoFrame });
    f.worker.reply({ kind: "result", result: { multiHandLandmarks: [], multiHandedness: [] } });
    await work;
    assert.equal(f.fallbackCalls, 0);
  } finally { f.restore(); }
});

test("startup warmup finishes without publishing its old result", async () => {
  const f = fixture();
  try {
    await f.ready();
    let published = 0;
    f.tracker.onResults(() => { published++; });
    const warm = f.tracker.warmup({ image: new f.Frame() as unknown as VideoFrame });
    assert.equal(f.worker.latest.kind, "warmup");
    f.worker.reply({ kind: "result", result: result() });
    await warm;
    assert.equal(published, 0);
    const live = f.tracker.send({ image: new f.Frame() as unknown as VideoFrame });
    f.worker.reply({ kind: "result", result: result() });
    await live;
    assert.equal(published, 1);
  } finally { f.restore(); }
});

test("initialization failure falls back once and preserves result callback", async () => {
  const f = fixture();
  try {
    let received = 0;
    f.tracker.onResults(() => { received++; });
    const init = f.tracker.initialize();
    f.worker.reply({ kind: "error", message: "WebGL unavailable" });
    await init;
    await f.tracker.send({ image: new f.Frame() as unknown as VideoFrame });
    await f.tracker.send({ image: new f.Frame() as unknown as VideoFrame });
    assert.equal(received, 2);
    assert.equal(f.fallbackCalls, 1);
    assert.equal(f.worker.terminated, 1);
    f.tracker.close();
    assert.equal(f.fallbackClosed, 1);
  } finally { f.restore(); }
});

test("failed warmup suppresses asynchronous fallback output too", async () => {
  const f = fixture();
  try {
    await f.ready();
    let received = 0;
    f.tracker.onResults(() => { received++; });
    const warm = f.tracker.warmup({ image: new f.Frame() as unknown as VideoFrame });
    f.worker.reply({ kind: "error", message: "warmup failed" });
    await warm;
    assert.equal(received, 0);
    assert.equal(f.fallbackCalls, 1);
    await f.tracker.send({ image: new f.Frame() as unknown as VideoFrame });
    assert.equal(received, 1);
  } finally { f.restore(); }
});

for (const bad of [null, { multiHandLandmarks: [[{ x: NaN, y: 0, z: 0 }]], multiHandedness: [] }, { ...result(), multiHandedness: [] }]) {
  test("malformed Worker output uses the original still-owned frame for fallback " + JSON.stringify(bad), async () => {
    const f = fixture();
    try {
      await f.ready();
      const input = new f.Frame();
      const work = f.tracker.send({ image: input as unknown as VideoFrame });
      f.worker.reply({ kind: "result", result: bad });
      await work;
      assert.equal(input.closed, 0);
      assert.equal(f.fallbackCalls, 1);
      assert.equal(f.forwarded, 1);
    } finally { f.restore(); }
  });
}

test("closing in flight rejects work, ignores late results and prevents recovery", async () => {
  const f = fixture();
  try {
    await f.ready();
    let delivered = 0;
    f.tracker.onResults(() => { delivered++; });
    const work = assert.rejects(f.tracker.send({ image: new f.Frame() as unknown as VideoFrame }), /已关闭/);
    f.tracker.close();
    f.worker.reply({ kind: "result", result: result() });
    await work;
    assert.equal(delivered, 0);
    assert.equal(f.fallbackCalls, 0);
    assert.equal(f.worker.terminated, 1);
  } finally { f.restore(); }
});

test("Worker errors recover once; a throwing transfer closes its clone", async () => {
  const f = fixture();
  try {
    await f.ready();
    f.worker.postMessage = () => { throw new Error("transfer failed"); };
    const input = new f.Frame();
    await f.tracker.send({ image: input as unknown as VideoFrame });
    assert.equal(input.clones[0].closed, 1);
    assert.equal(input.closed, 0);
    assert.equal(f.fallbackCalls, 1);
  } finally { f.restore(); }
});

test("Worker closes both input and returned image; overlapping requests keep the first lock", async () => {
  let callback: (r: object) => void;
  let release: () => void;
  let sent = 0, inputsClosed = 0, outputsClosed = 0;
  const replies: Record<string, unknown>[] = [];
  class Hands {
    setOptions() {}
    onResults(cb: typeof callback) { callback = cb; }
    async initialize() {}
    async send() { sent++; await new Promise<void>(r => { release = r; }); callback({ ...result(), image: { close() { outputsClosed++; } } }); }
  }
  const sandbox = { self: { onmessage: undefined as unknown as (e: { data: object }) => Promise<void>, postMessage: (r: Record<string, unknown>) => replies.push(r), Hands }, importScripts() {}, Number, Error, Object };
  vm.runInNewContext(readFileSync("public/ar/hands-same-sdk.worker.js", "utf8"), sandbox);
  await sandbox.self.onmessage({ data: { kind: "initialize", session: 1, id: 1, options } });
  const image = () => ({ displayWidth: 720, displayHeight: 1560, close() { inputsClosed++; } });
  const first = sandbox.self.onmessage({ data: { kind: "frame", session: 1, id: 2, image: image() } });
  await sandbox.self.onmessage({ data: { kind: "frame", session: 1, id: 3, image: image() } });
  await sandbox.self.onmessage({ data: { kind: "frame", session: 1, id: 4, image: image() } });
  assert.equal(sent, 1);
  release!(); await first;
  assert.equal(inputsClosed, 3);
  assert.equal(outputsClosed, 1);
  assert.equal(replies.filter(r => r.kind === "error").length, 2);
  assert.equal(replies.at(-1)!.kind, "result");
});

test("Worker SDK patch replays exactly from the unchanged vendor and leaves original branches intact", () => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const checked = spawnSync(process.execPath, ["scripts/prepare-mediapipe-hands-worker-runtime.mjs", "--check"], { env, encoding: "utf8", windowsHide: true });
  assert.equal(checked.status, 0, checked.stderr);
  const parsed = JSON.parse(checked.stdout);
  assert(parsed.ok && parsed.reversible && parsed.checkOnly);
  assert.equal(parsed.files.length, 2);
});

test("precompile selection is fixed at build time and sent only with initialize", async () => {
  const f = fixture();
  try {
    await f.ready();
    assert.equal(f.worker.messages[0].data.precompile, process.env.NEXT_PUBLIC_AR_HANDS_PRECOMPILE === "1");
    const work = f.tracker.send({ image: new f.Frame() as unknown as VideoFrame });
    assert.equal(f.worker.latest.precompile, undefined);
    f.worker.reply({ kind: "result", result: result() }); await work;
  } finally { f.restore(); }
});

for (const scenario of ["enabled", "two-hands", "asset-failure", "send-failure"]) {
  test("Worker optional precompile resource handling: " + scenario, async () => {
    let callback: (r: object) => void;
    let prepared = 0, finished = 0, disposed = 0, closed = 0;
    const imports: string[][] = [], replies: Record<string, unknown>[] = [];
    const precompile = { stats: { reason: "extension-unavailable" }, async prepare() { prepared++; }, finish() { finished++; }, dispose() { disposed++; } };
    class Hands {
      setOptions() {} onResults(cb: typeof callback) { callback = cb; } async initialize() {}
      async send() { if (scenario === "send-failure") throw new Error("send failed"); callback(result()); }
    }
    const sandbox = {
      self: { Hands, handsProgramLibrary: {}, createHandsProgramPrecompile: () => precompile,
        onmessage: undefined as unknown as (e: { data: object }) => Promise<void>, postMessage: (r: Record<string, unknown>) => replies.push(r) },
      importScripts(...urls: string[]) { imports.push(urls); if (scenario === "asset-failure" && urls[0].includes("library")) throw new Error("asset missing"); },
      Number, Error, Object,
    };
    vm.runInNewContext(readFileSync("public/ar/hands-same-sdk.worker.js", "utf8"), sandbox);
    await sandbox.self.onmessage({ data: { kind: "initialize", session: 1, id: 1, options: { ...options, maxNumHands: scenario === "two-hands" ? 2 : 1 }, precompile: true } });
    await sandbox.self.onmessage({ data: { kind: "warmup", session: 1, id: 2, image: { displayWidth: 720, displayHeight: 1560, close() { closed++; } } } });
    assert.equal(closed, 1);
    if (scenario === "two-hands" || scenario === "asset-failure") {
      assert.equal(prepared, 0); assert.equal(replies.at(-1)!.kind, "result");
    } else {
      assert.equal(prepared, 1); assert.equal(finished, 1);
      assert.equal(disposed, scenario === "send-failure" ? 1 : 0);
      assert.equal(replies.at(-1)!.kind, scenario === "send-failure" ? "error" : "result");
    }
    if (scenario === "two-hands") assert.equal(imports.length, 1);
  });
}
