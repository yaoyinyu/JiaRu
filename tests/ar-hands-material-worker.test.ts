import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const sourceText = readFileSync("src/components/ArView.tsx", "utf8");
const source = ts.createSourceFile("ArView.tsx", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function declaration(name: string) {
  const matches: ts.FunctionDeclaration[] = [];
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) matches.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(matches.length, 1, name);
  return matches[0];
}

function install(name: string, globals: object) {
  const code = ts.transpileModule(declaration(name).getText(source) + `\nrun = ${name};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  runInNewContext(code, globals);
}

interface CpuJob { isCurrent(): boolean; run(sequence?: number): void; }
interface Deferred { backend?: "hands"; epoch: number; visible: Set<string>; jobs: Map<string, CpuJob>; }

function harness(enabled = true, creationFails = false) {
  const events: string[] = [];
  const jobs = { closed: false, close() { this.closed = true; events.push("close-worker"); } };
  const globals = {
    HANDS_MATERIAL_WORKER_ENABLED: enabled, signal: { aborted: false }, Map, Set,
    materialPipelineRef: { current: null as null | { backend?: "hands"; epoch: number; visible: Set<string>; jobs: typeof jobs } },
    deferredCpuMaterialRef: { current: null as Deferred | null },
    materialFallbackRef: { current: false }, cpuMaterialBuiltFramesRef: { current: new WeakSet<object>() },
    handStatesRef: { current: new Map<string, { layers: never[] }>() },
    materialPainter: { getGrainData: () => ({ grain: true }) },
    createArMaterialJobs(getGrain: () => object, options: { maxQueuedJobs: number }) {
      assert.equal(getGrain, globals.materialPainter.getGrainData);
      assert.equal(options.maxQueuedJobs, 10);
      events.push("create-worker");
      if (creationFails) throw Error("worker unavailable");
      return jobs;
    },
    console: { warn() { events.push("material-error"); } },
    run: undefined as undefined | ((frame?: { sequence: number }) => void),
  };
  return {
    globals, events, jobs,
    call(name: string, frame?: { sequence: number }) { install(name, globals); globals.run!(frame); },
    queue(key: string, job: CpuJob) { globals.deferredCpuMaterialRef.current!.jobs.set(key, job); },
  };
}

test("Hands材质开关默认关闭，未开启时保持现行管线", () => {
  assert.match(sourceText, /HANDS_MATERIAL_WORKER_ENABLED = process\.env\.NEXT_PUBLIC_AR_HANDS_MATERIAL_WORKER === "1"/);
  const h = harness(false); h.call("startHandsMaterialPipeline");
  assert.deepEqual(h.events, []); assert.equal(h.globals.materialPipelineRef.current, null);
  assert.equal(h.globals.deferredCpuMaterialRef.current, null);
});

test("Hands独立创建最多十个逐指最新待处理任务，重复初始化只创建一次", () => {
  const h = harness(); h.call("startHandsMaterialPipeline"); h.call("startHandsMaterialPipeline");
  assert.deepEqual(h.events, ["create-worker"]);
  assert.equal(h.globals.materialPipelineRef.current?.backend, "hands");
  assert.equal(h.globals.deferredCpuMaterialRef.current?.backend, "hands");
  assert.equal(h.globals.materialFallbackRef.current, false);
});

test("Hands材质初始化失败仍保留独立的一指CPU回退队列", () => {
  const h = harness(true, true); h.call("startHandsMaterialPipeline");
  assert.deepEqual(h.events, ["create-worker", "material-error"]);
  assert.equal(h.globals.materialPipelineRef.current, null);
  assert.equal(h.globals.deferredCpuMaterialRef.current?.backend, "hands");
  assert.equal(h.globals.materialFallbackRef.current, true);
});

test("已结束会话不创建Hands材质Worker", () => {
  const h = harness(); h.globals.signal.aborted = true; h.call("startHandsMaterialPipeline");
  assert.deepEqual(h.events, []);
});

test("会话结束关闭Hands材质Worker并清理回退任务", () => {
  const h = harness(); h.call("startHandsMaterialPipeline");
  h.queue("old", { isCurrent: () => true, run() {} });
  h.call("closeMaterialPipeline");
  assert.equal(h.jobs.closed, true); assert.equal(h.globals.materialPipelineRef.current, null);
  assert.equal(h.globals.deferredCpuMaterialRef.current, null);
  assert.equal(h.globals.materialFallbackRef.current, false);
});

function selection(preferLayerReadback: boolean, backend?: "hands") {
  const statements = declaration("paintNails").body!.statements.filter(ts.isVariableStatement)
    .filter(node => /^const (materialPipeline|deferredCpuMaterial) =/.test(node.getText(source))).map(node => node.getText(source));
  assert.equal(statements.length, 2);
  const pipeline = { backend }, globals = {
    preferLayerReadback, materialPipelineRef: { current: pipeline }, deferredCpuMaterialRef: { current: pipeline },
    result: undefined as unknown,
  };
  const code = ts.transpileModule(statements.join("\n") + "\nresult = [materialPipeline, deferredCpuMaterial];", {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  runInNewContext(code, globals);
  return { values: globals.result as unknown[], pipeline };
}

test("Hands保留GPU画布设置时仍可使用独立材质和回退队列", () => {
  const h = selection(false, "hands"); assert(h.values.every(value => value === h.pipeline));
});

test("默认Hands不会误用旧跟踪Worker的CPU材质管线", () => {
  assert(selection(false).values.every(value => value === null));
  const worker = selection(true); assert(worker.values.every(value => value === worker.pipeline));
});

test("Hands回退跳过旧任务，每个源帧最多重建一个有效手指", () => {
  const h = harness(); h.call("startHandsMaterialPipeline"); h.globals.materialFallbackRef.current = true;
  h.queue("old", { isCurrent: () => false, run: () => h.events.push("stale-build") });
  h.queue("first", { isCurrent: () => true, run: sequence => h.events.push("build:" + sequence) });
  h.queue("second", { isCurrent: () => true, run: sequence => h.events.push("later:" + sequence) });
  const frame = { sequence: 1 }; h.call("rebuildHandsFallbackMaterial", frame); h.call("rebuildHandsFallbackMaterial", frame);
  assert.deepEqual(h.events, ["create-worker", "build:1"]);
  assert.equal(h.globals.deferredCpuMaterialRef.current!.jobs.size, 1);
  h.call("rebuildHandsFallbackMaterial", { sequence: 2 });
  assert.deepEqual(h.events, ["create-worker", "build:1", "later:2"]);
});

test("Hands材质构建异常消费本帧预算，并让后续跟踪继续", () => {
  const h = harness(); h.call("startHandsMaterialPipeline"); h.globals.materialFallbackRef.current = true;
  h.queue("broken", { isCurrent: () => true, run() { throw Error("paint failed"); } });
  h.queue("later", { isCurrent: () => true, run: () => h.events.push("later") });
  const frame = { sequence: 1 }; h.call("rebuildHandsFallbackMaterial", frame); h.call("rebuildHandsFallbackMaterial", frame);
  assert.deepEqual(h.events, ["create-worker", "material-error"]);
  assert.equal(h.globals.cpuMaterialBuiltFramesRef.current.has(frame), true);
  h.call("rebuildHandsFallbackMaterial", { sequence: 2 }); assert.equal(h.events.at(-1), "later");
});

test("正常异步路径和已结束会话均不执行CPU回退任务", () => {
  const h = harness(); h.call("startHandsMaterialPipeline");
  h.queue("next", { isCurrent: () => true, run: () => h.events.push("unexpected") });
  h.call("rebuildHandsFallbackMaterial", { sequence: 1 });
  h.globals.materialFallbackRef.current = true; h.globals.signal.aborted = true;
  h.call("rebuildHandsFallbackMaterial", { sequence: 2 });
  assert.deepEqual(h.events, ["create-worker"]);
});

test("Hands先提交跟踪，再执行CPU材质队列，最后等待跟踪完成", () => {
  const text = declaration("sendFrame").getText(source);
  const sent = text.indexOf("legacyTrackingTask = tracker.send("), built = text.indexOf("rebuildHandsFallbackMaterial(frame)"), waited = text.indexOf("await legacyTrackingTask");
  assert(sent >= 0 && built > sent && waited > built);
});

function workerHarness() {
  const contexts: (undefined | { willReadFrequently?: boolean })[] = [], builds: object[] = [];
  class Bitmap { closed = 0; close() { this.closed++; } }
  class Canvas {
    width: number;
    height: number;
    constructor(width: number, height: number) { this.width = width; this.height = height; }
    getContext(_kind: string, options?: { willReadFrequently?: boolean }) { contexts.push(options); return { canvas: this }; }
    transferToImageBitmap() { return new Bitmap(); }
  }
  const posts: { bitmap?: Bitmap; error?: string; transfer?: unknown[] }[] = [];
  const self = {
    onmessage: undefined as undefined | ((event: { data: object }) => void),
    postMessage(data: { bitmap?: Bitmap; error?: string }, options?: { transfer: unknown[] }) { posts.push({ ...data, transfer: options?.transfer }); },
  };
  const code = ts.transpileModule(readFileSync("src/workers/ar-material.worker.ts", "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(code, { exports: {}, self, OffscreenCanvas: Canvas, require: () => ({ createArMaterialPainter: () => ({ buildLayer: (...args: object[]) => builds.push(args) }) }) });
  const texture = new Bitmap();
  return {
    contexts, builds, posts,
    send(preferReadback?: boolean) { self.onmessage!({ data: { textureId: 1, canvasWidth: 20, canvasHeight: 40, material: { preferReadback }, copy: texture, grain: {}, retire: [] } }); },
  };
}

test("原CPU材质Worker继续使用读回优化画布和原生位图转移", () => {
  const h = workerHarness(); h.send(true);
  assert.equal(h.contexts[0]?.willReadFrequently, true); assert.equal(h.builds.length, 1);
  assert.equal(h.posts[0].transfer?.[0], h.posts[0].bitmap);
});

test("Hands材质Worker使用与主线程一致的默认画布设置", () => {
  const h = workerHarness(); h.send(false);
  assert.equal(h.contexts[0], undefined); assert.equal(h.builds.length, 1);
  assert.equal(h.posts[0].error, undefined);
});

test("同一材质Worker拒绝中途切换画布读回偏好", () => {
  const h = workerHarness(); h.send(false); h.send(true);
  assert.equal(h.builds.length, 1); assert.equal(h.contexts.length, 1);
  assert.match(h.posts[1].error!, /readback preference changed/);
});

test("旧请求未指定材质读回偏好时沿用CPU画布", () => {
  const h = workerHarness(); h.send(); assert.equal(h.contexts[0]?.willReadFrequently, true);
});
