import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function bootstrap(enabled: boolean, fail = false) {
  const source = readFileSync("src/components/ArView.tsx", "utf8");
  const start = source.indexOf("async function startLegacyTracking() {");
  const end = source.indexOf("const preview = createArPreviewActivity", start);
  assert.ok(start >= 0 && end > start);
  const owned: (() => void)[] = [];
  let created = 0;
  let closed = 0;
  const globals = {
    HANDS_LIGHT_WORKER_ENABLED: enabled,
    lightSampler: undefined as undefined | { close(): void },
    signal: { aborted: false },
    trackerRef: { current: undefined as unknown },
    loadLegacyTracker: async () => ({ tracker: true }),
    createArLightSampler() {
      created++;
      if (fail) throw new Error("worker_unavailable");
      return { close() { closed++; } };
    },
    session: { own(close: () => void) { owned.push(close); } },
    traceFrame: false,
    log() {},
  };
  const compiled = ts.transpileModule(source.slice(start, end) + "\n}\nstartLegacyTracking;", {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const startTracking = runInNewContext(compiled, globals) as () => Promise<void>;
  return { globals, startTracking, owned, counts: () => ({ created, closed }) };
}

test("Hands lighting remains disabled by default", async () => {
  const source = readFileSync("src/components/ArView.tsx", "utf8");
  assert.match(source, /HANDS_LIGHT_WORKER_ENABLED = process\.env\.NEXT_PUBLIC_AR_HANDS_LIGHT_WORKER === "1"/);
  const h = bootstrap(false);
  await h.startTracking();
  assert.deepEqual(h.counts(), { created: 0, closed: 0 });
  assert.equal(h.globals.lightSampler, undefined);
});

test("enabled Hands bootstrap shares one sampler and registers session cleanup", async () => {
  const h = bootstrap(true);
  await Promise.all([h.startTracking(), h.startTracking()]);
  assert.equal(h.counts().created, 1);
  for (const close of h.owned) close();
  assert.equal(h.counts().closed, 1);
});

test("worker creation failure keeps Hands and the synchronous lighting fallback available", async () => {
  const h = bootstrap(true, true);
  await h.startTracking();
  assert.equal(h.globals.lightSampler, undefined);
  assert.ok(h.globals.trackerRef.current);
});

test("an aborted session does not create a lighting worker after tracker loading", async () => {
  const h = bootstrap(true);
  h.globals.loadLegacyTracker = async () => {
    h.globals.signal.aborted = true;
    return { tracker: true };
  };
  await h.startTracking();
  assert.equal(h.counts().created, 0);
  assert.equal(h.globals.trackerRef.current, undefined);
});

function samplerHarness() {
  let now = 0;
  let timerId = 0;
  let postFailure = false;
  const timers = new Map<number, () => void>();
  class Frame {
    closed = false;
    close() { this.closed = true; }
  }
  const frames: Frame[] = [];
  class Worker {
    static instances: Worker[] = [];
    onmessage?: (event: { data: unknown }) => void;
    onerror?: () => void;
    onmessageerror?: () => void;
    terminated = 0;
    sent: { frame: Frame; crop: readonly number[] }[] = [];
    constructor() { Worker.instances.push(this); }
    postMessage(message: { frame: Frame; crop: readonly number[] }) {
      if (postFailure) throw new Error("post_failed");
      this.sent.push(message);
    }
    terminate() {
      this.terminated++;
      for (const message of this.sent) message.frame.close();
    }
    deliver(data: unknown) {
      this.sent.at(-1)?.frame.close();
      this.onmessage?.({ data });
    }
  }
  const globals = {
    exports: {}, Worker,
    VideoFrame: class extends Frame {
      constructor() { super(); frames.push(this); }
    },
    performance: { now: () => now },
    setTimeout(callback: () => void) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id: number) { timers.delete(id); },
  };
  const compiled = ts.transpileModule(readFileSync("src/lib/ar-light-sampler.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(compiled, globals);
  const api = globals.exports as {
    createArLightSampler(): { read(video: unknown, width: number, height: number): unknown; close(): void };
  };
  const sampler = api.createArLightSampler();
  const video = { readyState: 2, videoWidth: 720, videoHeight: 1560, currentTime: 0 };
  const pixels = { width: 96, height: 54, data: new Uint8ClampedArray(96 * 54 * 4) };
  return {
    sampler, video, pixels, frames, worker: Worker.instances[0], timers,
    time(value: number) { now = value; },
    failPost() { postFailure = true; },
  };
}

test("sampler keeps one pending frame, respects 320ms cadence and expires old pixels", () => {
  const h = samplerHarness();
  assert.equal(h.sampler.read(h.video, 334, 723), undefined);
  h.sampler.read(h.video, 334, 723);
  assert.equal(h.frames.length, 1);
  h.worker.deliver(h.pixels);
  h.time(319);
  assert.equal(h.sampler.read(h.video, 334, 723), h.pixels);
  assert.equal(h.frames.length, 1);
  h.time(320);
  assert.equal(h.sampler.read(h.video, 334, 723), h.pixels);
  assert.equal(h.frames.length, 2);
  h.time(641);
  assert.equal(h.sampler.read(h.video, 334, 723), undefined);
  assert.equal(h.frames.length, 2);
  h.sampler.close();
});

test("sampler rejects cached pixels after the view or source dimensions change", () => {
  const h = samplerHarness();
  h.sampler.read(h.video, 334, 723);
  h.worker.deliver(h.pixels);
  assert.equal(h.sampler.read(h.video, 640, 360), undefined);
  h.worker.deliver(h.pixels);
  h.video.videoWidth = 1280;
  h.video.videoHeight = 720;
  assert.equal(h.sampler.read(h.video, 640, 360), undefined);
  h.sampler.close();
});

test("failed frame transfer closes the untransferred frame and disables the sampler", () => {
  const h = samplerHarness();
  h.failPost();
  assert.equal(h.sampler.read(h.video, 334, 723), undefined);
  assert.equal(h.frames[0].closed, true);
  assert.equal(h.worker.terminated, 1);
  h.sampler.read(h.video, 334, 723);
  assert.equal(h.frames.length, 1);
});

test("timeout terminates the pending worker and late replies cannot restore pixels", () => {
  const h = samplerHarness();
  h.sampler.read(h.video, 334, 723);
  for (const timer of [...h.timers.values()]) timer();
  h.worker.deliver(h.pixels);
  assert.equal(h.worker.terminated, 1);
  assert.equal(h.sampler.read(h.video, 334, 723), undefined);
  assert.equal(h.frames[0].closed, true);
});

test("invalid replies and worker errors preserve the synchronous fallback", () => {
  for (const fault of ["shape", "error", "message"] as const) {
    const h = samplerHarness();
    h.sampler.read(h.video, 334, 723);
    if (fault === "shape") h.worker.deliver({ width: 1, height: 1 });
    if (fault === "error") h.worker.onerror?.();
    if (fault === "message") h.worker.onmessageerror?.();
    assert.equal(h.worker.terminated, 1);
    assert.equal(h.sampler.read(h.video, 334, 723), undefined);
    h.sampler.close();
    assert.equal(h.worker.terminated, 1);
  }
});

test("session close terminates a pending task once and rejects subsequent replies", () => {
  const h = samplerHarness();
  h.sampler.read(h.video, 334, 723);
  h.sampler.close();
  h.sampler.close();
  h.worker.deliver(h.pixels);
  assert.equal(h.worker.terminated, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.sampler.read(h.video, 334, 723), undefined);
  assert.equal(h.frames.length, 1);
});
