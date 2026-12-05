import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function harness() {
  const text = readFileSync("src/components/ArView.tsx", "utf8");
  const source = ts.createSourceFile("ArView.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let body: string | undefined;
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "trackFrame") body = node.getText(source);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(body);
  const events: string[] = [];
  type Result = { sequence: number; landmarks: never[]; handedness: never[] };
  const replies = new Map<number, (result: Result) => void>();
  const jobs = new Map<string, { isCurrent(): boolean; run(sequence: number): void }>();
  const globals = {
    signal: { aborted: false }, workerActive: true, configuringTracker: false, previewVisible: true,
    previewResumedAt: 0, previewEpoch: 1, configurationRevision: 1, workerErrors: 0, consecutiveErrors: 0,
    useWorkerCandidate: true, traceFrame: false, WORKER_OVERLAY_MAX_AGE_MS: 150,
    modeRef: { current: "texture" }, deferredCpuMaterialRef: { current: { jobs } },
    cpuMaterialBuiltFramesRef: { current: new WeakSet<object>() },
    materialFallbackRef: { current: false }, performance: { now: () => 100 }, queueMicrotask,
    console: { warn: () => events.push("material-error") },
    tracker: { closed: false, track: (frame: { sequence: number }) => {
      events.push(`send:${frame.sequence}`);
      return new Promise<Result>(resolve => replies.set(frame.sequence, resolve));
    } },
    captureSegKeyframe() {},
    applyResults(_result: unknown, frame: { sequence: number }) {
      events.push(`paint:${frame.sequence}`);
      jobs.set("current", { isCurrent: () => true, run: sequence => events.push(`build:${frame.sequence}:during:${sequence}`) });
    },
    expireOverlay: () => events.push("expire"), onTrackingError: () => events.push("paint-error"),
    onWorkerError: () => events.push("worker-error"),
    run: undefined as undefined | ((frame: { sequence: number; observedAt: number; image: object }) => Promise<undefined | (() => void)>),
  };
  const compiled = ts.transpileModule(`${body}\nrun = trackFrame;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
  runInNewContext(compiled.outputText, globals);
  return {
    globals, events, jobs,
    run(sequence: number) { return globals.run!({ sequence, observedAt: 100, image: {} }); },
    runFrame(frame: { sequence: number; observedAt: number; image: object }) { return globals.run!(frame); },
    resolve(sequence: number) { replies.get(sequence)!({ sequence, landmarks: [], handedness: [] }); },
  };
}

test("normal texture submits next tracking before painting the completed frame", async () => {
  const h = harness();
  const first = h.run(1); h.resolve(1);
  const paintFirst = await first; assert.equal(typeof paintFirst, "function");
  const second = h.run(2); paintFirst!();
  assert.deepEqual(h.events, ["send:1", "send:2", "paint:1"]);
  h.resolve(2); const paintSecond = await second; paintSecond!();
});

test("CPU fallback preserves inline presentation and rebuilds at most one current material", async () => {
  const h = harness(); h.globals.materialFallbackRef.current = true;
  h.jobs.set("stale", { isCurrent: () => false, run: () => h.events.push("unexpected-build") });
  h.jobs.set("current", { isCurrent: () => true, run: sequence => h.events.push(`build:${sequence}`) });
  h.jobs.set("later", { isCurrent: () => true, run: () => h.events.push("second-build") });
  const task = h.run(1);
  assert.deepEqual(h.events, ["send:1", "build:1"]);
  h.resolve(1); assert.equal(await task, undefined);
  assert.deepEqual(h.events, ["send:1", "build:1", "paint:1"]);
  assert.ok(h.jobs.has("later"));
});

test("normal texture paint callback discards a stopped session", async () => {
  const h = harness(); const task = h.run(1); h.resolve(1);
  const paint = await task; assert.equal(typeof paint, "function");
  h.globals.signal.aborted = true; paint!();
  assert.deepEqual(h.events, ["send:1"]);
});

test("CPU material failure stays local while the tracking result still paints", async () => {
  const h = harness(); h.globals.materialFallbackRef.current = true;
  h.jobs.set("broken", { isCurrent: () => true, run() { throw Error("material failed"); } });
  const task = h.run(1); h.resolve(1);
  assert.equal(await task, undefined);
  assert.deepEqual(h.events, ["send:1", "material-error", "paint:1"]);
});

test("reusing one source frame never repeats queued CPU work", async () => {
  const h = harness(); h.globals.materialFallbackRef.current = true;
  h.jobs.set("first", { isCurrent: () => true, run: () => h.events.push("cpu-build") });
  const frame = { sequence: 1, observedAt: 100, image: {} };
  const first = h.runFrame(frame); h.resolve(1); await first;
  const again = h.runFrame(frame); h.resolve(1); await again;
  assert.equal(h.events.filter(e => e === "cpu-build" || e.startsWith("build:")).length, 1);
  assert.ok(h.jobs.has("current"));
});

test("an interleaved older source frame keeps its consumed CPU budget", async () => {
  const h = harness(); h.globals.materialFallbackRef.current = true;
  h.jobs.set("first", { isCurrent: () => true, run: () => h.events.push("cpu-build") });
  const frame = { sequence: 1, observedAt: 100, image: {} };
  const first = h.runFrame(frame); h.resolve(1); await first;
  const next = h.run(2); h.resolve(2); await next;
  const old = h.runFrame(frame); h.resolve(1); await old;
  assert.equal(h.events.filter(e => e === "cpu-build" || e.startsWith("build:")).length, 2);
  assert.deepEqual(h.events.slice(0, 2), ["send:1", "cpu-build"]);
});

test("a failed CPU material attempt consumes only that source frame's budget", async () => {
  const h = harness(); h.globals.materialFallbackRef.current = true;
  h.jobs.set("broken", { isCurrent: () => true, run() { throw Error("material failed"); } });
  const frame = { sequence: 1, observedAt: 100, image: {} };
  const first = h.runFrame(frame); h.resolve(1); await first;
  const again = h.runFrame(frame); h.resolve(1); await again;
  assert.equal(h.events.filter(e => e === "material-error").length, 1);
  assert.equal(h.events.filter(e => e.startsWith("build:")).length, 0);
  const next = h.run(2); h.resolve(2); await next;
  assert.equal(h.events.filter(e => e.startsWith("build:")).length, 1);
});
