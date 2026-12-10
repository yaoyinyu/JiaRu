import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { arHandFingerKey, createArHandRenderState, getArHandFingerCalibrationVersion, retireArHandRenderState, updateArHandCalibration } from "../src/lib/ar-hand-render-state.ts";

type SourceFrame = { sequence: number; observedAt: number };
interface CpuJob { isCurrent(): boolean; run(sequence: number): void; }

class Bitmap {
  closed = 0;
  width: number;
  height: number;
  id: number;
  constructor(width: number, height: number, id = 1) { this.width = width; this.height = height; this.id = id; }
  close() { this.closed++; }
}

class Canvas {
  width: number;
  height: number;
  constructor(width: number, height: number) { this.width = width; this.height = height; }
  getContext() { return {}; }
}

interface Slot {
  canvas: Canvas;
  bitmap?: Bitmap;
  sourceCanvas?: Canvas;
  signature: string;
  drawnWidth: number;
  drawnLength: number;
  drawnBrightness: number;
  builtAt: number;
}

function harness(useBitmap = true) {
  const source = ts.createSourceFile("ArView.tsx", readFileSync("src/components/ArView.tsx", "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = new Set(["acquireNailLayerCanvas", "paintNails", "closeMaterialPipeline", "retireHandBinding"]);
  const bodies: string[] = [];
  let budgetStatement: string | undefined;
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name && names.has(node.name.text)) bodies.push(node.getText(source));
    if (ts.isExpressionStatement(node) && node.getText(source).startsWith("layerRebuildBudgetRef.current = ")) budgetStatement = node.getText(source);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(bodies.length, names.size);
  assert.ok(budgetStatement);
  const state = createArHandRenderState<Slot, { widthScale: number }>("hand");
  const textures = Array.from({ length: 5 }, () => new Bitmap(100, 100));
  const originals: (Bitmap | Canvas)[] = [];
  const draws: { source: Bitmap | Canvas; width: number; height: number }[] = [];
  const requests: { width: number; callback: (result: { bitmap: Bitmap }) => void }[] = [];
  let busy = false;
  const jobs = {
    closed: false,
    close() { this.closed = true; busy = false; },
    submit(_texture: unknown, job: { canvasWidth: number }, _ids: unknown, callback: (result: { bitmap: Bitmap }) => void) {
      if (busy || this.closed) return false;
      busy = true;
      requests.push({ width: job.canvasWidth, callback });
      return true;
    },
  };
  const pipeline = { jobs, epoch: 0, visible: new Set<string>() };
  const context = {
    save() {}, restore() {},
    drawImage(image: Bitmap | Canvas, _x: number, _y: number, width: number, height: number) {
      assert.ok(!(image instanceof Bitmap) || image.closed === 0);
      draws.push({ source: image, width, height });
    },
  };
  const api = {} as {
    acquire(currentState: typeof state, finger: number, width: number, height: number, readback: boolean): Slot;
    paint(frame: SourceFrame): boolean[];
    resetBudget(frame: SourceFrame): void;
    close(): void;
    retire(binding: string): void;
  };
  const size = { width: 100 };
  let sequence = 0;
  const cpu = { epoch: 0, jobs: new Map<string, CpuJob>(), visible: new Set<string>() };
  const cpuBuilds: unknown[][] = [];
  const globals = {
    api, state, size, textures, context,
    OffscreenCanvas: Canvas, NAIL_LAYER_QUANTUM: 2,
    NAIL_LAYER_SIZE_TOLERANCE: 0.15, NAIL_LAYER_LIGHT_TOLERANCE: 0.12,
    NAIL_LAYER_MIN_REBUILD_MS: 100, NAIL_LAYER_FALLBACK_REBUILD_MS: 2000,
    GESTURE_PRIOR_ENABLED: false, SEG_FUSION_ENABLED: false, EMPTY_SEG_CLIPS: new Map(),
    TIPS: [4, 8, 12, 16, 20], DIPS: [3, 7, 11, 15, 19], PIPS: [2, 6, 10, 14, 18], NAIL_MCPS: [1, 5, 9, 13, 17],
    VISIBILITY_EMA_ALPHA: 0.5, VISIBILITY_SMOOTH_THRESHOLD: 0.5,
    performance: { now: () => 10000 }, WORKER_OVERLAY_MAX_AGE_MS: 150, window: { devicePixelRatio: 1 },
    ema: (_previous: number, value: number) => value,
    arHandFingerKey, getArHandFingerCalibrationVersion, retireArHandRenderState,
    computeFingerVisibility: () => true,
    computeNailGeometry: () => ({ width: size.width, length: size.width, cx: 200, cy: 200 }),
    adjustNailGeometry: (geometry: unknown) => geometry,
    smoothNailGeometry: (_previous: unknown, measured: unknown) => measured,
    getNailShapeProfile: () => ({}), glossToRenderFactor: () => 1,
    NEUTRAL_ENV_LIGHT: { brightness: 0.5 },
    getTextureFrame: () => ({ shaped: true, height: 100, bodyWidth: 100 }),
    computeTextureRenderPlan: (geometry: { length: number }) => ({ length: geometry.length, cx: 200, cy: 200 }),
    textureDrawRect: (_frame: unknown, _tw: number, _th: number, width: number, height: number) => ({ width, height }),
    textureLayerSize: (rect: unknown) => rect,
    textureLayerId: (texture: Bitmap) => texture.id,
    applyNailGeometryTransform() {},
    materialPipelineRef: { current: pipeline as typeof pipeline | null },
    deferredCpuMaterialRef: { current: null as typeof cpu | null }, materialFallbackRef: { current: false },
    cpuMaterialBuiltFramesRef: { current: new WeakSet<SourceFrame>() }, NAIL_LAYER_REBUILDS_PER_FRAME: 1,
    materialPainter: { buildLayer(...args: unknown[]) { cpuBuilds.push(args); } },
    materialRequestSeqRef: { current: 0 }, layerRebuildBudgetRef: { current: 1 },
    handStatesRef: { current: new Map([[state.bindingId, state]]) },
    modeRef: { current: "texture" }, texRef: { current: textures }, nailStylesRef: { current: undefined },
    showFitGuidesRef: { current: false }, calibrationBindingRef: { current: null },
    fitGuideRef: { current: null }, fitDragRef: { current: null },
  };
  const compiled = ts.transpileModule(`${bodies.join("\n")}\napi.acquire = acquireNailLayerCanvas; api.close = closeMaterialPipeline; api.retire = retireHandBinding;
    api.resetBudget = frame => { ${budgetStatement} };
    api.paint = frame => paintNails(context, state, Array.from({length: 21}, () => ({x: 0.5, y: 0.5, z: 0})), [], textures, "texture", 400, 800, null, 400, null, state.visibility, true, undefined, frame.sequence, false, EMPTY_SEG_CLIPS, false, frame);`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
  runInNewContext(compiled.outputText, globals);
  for (let finger = 0; finger < 5; finger++) {
    const layer = api.acquire(state, finger, 100, 100, true);
    if (useBitmap) layer.bitmap = new Bitmap(100, 100);
    originals.push(layer.bitmap ?? layer.canvas);
    Object.assign(layer, { signature: `1|${finger}|0|10|`, drawnWidth: 100, drawnLength: 100, drawnBrightness: 0.5, builtAt: 0 });
  }
  return {
    api, state, size, textures, originals, draws, requests, globals, cpu, cpuBuilds,
    enableCpu() { globals.materialPipelineRef.current = null; globals.materialFallbackRef.current = true; globals.deferredCpuMaterialRef.current = cpu; },
    paint(width: number, frame: SourceFrame = { sequence: ++sequence, observedAt: 10000 }) {
      size.width = width; draws.length = 0; pipeline.visible.clear(); cpu.visible.clear(); api.resetBudget(frame);
      return api.paint(frame);
    },
    respond(index: number) {
      const request = requests[index]; const image = new Bitmap(request.width, request.width);
      busy = false; request.callback({ bitmap: image }); return image;
    },
  };
}

test("five expanded layers keep their committed pixels and scale until asynchronous replacements arrive", () => {
  const h = harness();
  for (const width of [102, 104, 108, 112, 114]) {
    assert.equal(h.paint(width).filter(Boolean).length, 5);
    assert.equal(h.requests.length, 0);
    h.draws.forEach((draw, index) => {
      assert.equal(draw.source, h.originals[index]);
      assert.equal(draw.width, width);
      assert.equal(draw.height, width);
    });
  }
  assert.equal(h.paint(116).filter(Boolean).length, 5);
  assert.equal(h.requests.length, 1);
  const replacement = h.respond(0);
  assert.equal((h.originals[0] as Bitmap).closed, 1);
  assert.equal(h.state.layers[0]!.bitmap, replacement);
  assert.equal(h.paint(116).filter(Boolean).length, 5);
  assert.equal(h.draws[0].source, replacement);
  assert.equal(h.draws[0].width, 116);
  assert.equal(h.requests.length, 2);
  h.api.close(); h.api.retire(h.state.bindingId);
  assert.equal(replacement.closed, 1);
  h.originals.forEach(image => assert.equal((image as Bitmap).closed, 1));
  const late = h.respond(1);
  assert.equal(late.closed, 1);
});

test("another expansion rejects an older in-flight layer and transfers ownership once", () => {
  const h = harness();
  h.paint(116);
  const pendingSlot = h.state.layers[0]!;
  h.paint(118);
  assert.notEqual(h.state.layers[0], pendingSlot);
  assert.equal(pendingSlot.bitmap, undefined);
  const stale = h.respond(0);
  assert.equal(stale.closed, 1);
  assert.equal((h.originals[0] as Bitmap).closed, 0);
  assert.equal(h.paint(118).filter(Boolean).length, 5);
  const current = h.respond(1);
  assert.equal(h.state.layers[0]!.bitmap, current);
  assert.equal((h.originals[0] as Bitmap).closed, 1);
  h.api.close();
  assert.equal(current.closed, 1);
});

test("texture and calibration signatures keep previous material hidden after expansion", () => {
  for (const change of ["texture", "calibration"]) {
    const h = harness();
    h.paint(102);
    if (change === "texture") h.textures.forEach((_texture, index) => { h.textures[index] = new Bitmap(100, 100, 2); });
    else h.state.calibrationVersion++;
    assert.equal(h.paint(104).filter(Boolean).length, 0);
    assert.equal(h.requests.length, 1);
    h.respond(0);
    assert.equal(h.paint(104).filter(Boolean).length, 1);
    h.api.close();
    assert.equal(h.respond(1).closed, 1);
  }
});

test("single-finger calibration hides only its old layer while four other fingers keep drawing", () => {
  for (let finger = 0; finger < 5; finger++) {
    const h = harness();
    h.state.calibration.adjustments = Array.from({ length: 5 }, () => ({ widthScale: 1 }));
    updateArHandCalibration(h.state, {
      ...h.state.calibration,
      adjustments: h.state.calibration.adjustments.map((fit, index) => ({ widthScale: index === finger ? 1.45 : fit.widthScale })),
    });
    assert.deepEqual(Array.from(h.paint(100)), Array.from({ length: 5 }, (_, index) => index !== finger));
    assert.equal(h.requests.length, 1);
    for (let index = 0; index < 5; index++) if (index !== finger) assert.equal(h.state.layers[index]!.bitmap, h.originals[index]);
    h.respond(0);
    assert.equal(h.paint(100).filter(Boolean).length, 5);
    assert.equal(h.requests.length, 1);
    h.api.close(); h.api.retire(h.state.bindingId);
    h.originals.forEach(image => assert.equal((image as Bitmap).closed, 1));
  }
});

test("a calibration edit on another finger keeps an in-flight material reply eligible", () => {
  const h = harness();
  h.state.calibration.adjustments = Array.from({ length: 5 }, () => ({ widthScale: 1 }));
  h.paint(116);
  updateArHandCalibration(h.state, {
    ...h.state.calibration,
    adjustments: h.state.calibration.adjustments.map((fit, index) => ({ widthScale: index === 4 ? 1.45 : fit.widthScale })),
  });
  const accepted = h.respond(0);
  assert.equal(accepted.closed, 0);
  assert.equal(h.state.layers[0]!.bitmap, accepted);
  assert.deepEqual(Array.from(h.paint(116)), [true, true, true, true, false]);
  h.api.close(); h.api.retire(h.state.bindingId);
  assert.equal(accepted.closed, 1);
  assert.equal(h.respond(1).closed, 1);
});

test("a changed finger closes its own stale reply without displaying old calibration", () => {
  const h = harness();
  h.state.calibration.adjustments = Array.from({ length: 5 }, () => ({ widthScale: 1 }));
  h.paint(116);
  const original = h.state.layers[0]!.bitmap;
  updateArHandCalibration(h.state, {
    ...h.state.calibration,
    adjustments: h.state.calibration.adjustments.map((fit, index) => ({ widthScale: index === 0 ? 1.45 : fit.widthScale })),
  });
  const stale = h.respond(0);
  assert.equal(stale.closed, 1);
  assert.equal(h.state.layers[0]!.bitmap, original);
  assert.deepEqual(Array.from(h.paint(116)), [false, true, true, true, true]);
  h.api.close(); h.api.retire(h.state.bindingId);
  assert.equal(h.respond(1).closed, 1);
});

test("canvas-only layers retain one original source across expansion and release it on commit or close", () => {
  const h = harness(false);
  const previousSlots = h.state.layers.slice();
  h.paint(102);
  const intermediate = h.state.layers.slice();
  assert.equal(h.paint(104).filter(Boolean).length, 5);
  h.draws.forEach((draw, index) => {
    assert.equal(draw.source, h.originals[index]);
    assert.equal(draw.width, 104);
    assert.equal(h.state.layers[index]!.sourceCanvas, h.originals[index]);
    assert.equal(previousSlots[index]!.sourceCanvas, undefined);
    assert.equal(intermediate[index]!.sourceCanvas, undefined);
  });
  h.paint(116); h.respond(0);
  assert.equal(h.state.layers[0]!.sourceCanvas, undefined);
  h.api.close();
  h.state.layers.forEach(layer => assert.equal(layer!.sourceCanvas, undefined));
});


test("an unused CPU source frame immediately displays exactly one new-material finger", () => {
  const h = harness(); h.enableCpu();
  h.textures.forEach((_texture, i) => { h.textures[i] = new Bitmap(100, 100, 2); });
  const frame = { sequence: 1, observedAt: 10000 };
  assert.deepEqual(Array.from(h.paint(100, frame)), [true, false, false, false, false]);
  assert.equal(h.cpuBuilds.length, 1); assert.equal(h.cpu.jobs.size, 4);
  h.paint(100, frame); assert.equal(h.cpuBuilds.length, 1);
  h.paint(100, { sequence: 2, observedAt: 10033 });
  assert.equal(h.cpuBuilds.length, 2); assert.equal(h.cpu.jobs.size, 3);
  assert.equal(h.cpu.jobs.has(arHandFingerKey(h.state.bindingId, 1)), false);
  h.api.close(); h.api.retire(h.state.bindingId);
  assert.equal(h.cpu.jobs.size, 0); h.originals.forEach(b => assert.equal((b as Bitmap).closed, 1));
});

test("queued CPU work and interleaved redraws share the actual source frame budget", () => {
  const h = harness(); h.enableCpu();
  h.textures.forEach((_texture, i) => { h.textures[i] = new Bitmap(100, 100, 2); });
  const first = { sequence: 1, observedAt: 10000 }; h.paint(100, first);
  const next = { sequence: 2, observedAt: 10033 };
  const queued = h.cpu.jobs.entries().next().value!; h.cpu.jobs.delete(queued[0]);
  assert.equal(queued[1].isCurrent(), true); h.globals.cpuMaterialBuiltFramesRef.current.add(next); queued[1].run(next.sequence);
  assert.equal(h.paint(100, next).filter(Boolean).length, 2); assert.equal(h.cpuBuilds.length, 2);
  h.paint(100, first); h.paint(100, next); assert.equal(h.cpuBuilds.length, 2);
  h.api.close();
});

test("a source frame with no earlier CPU rebuild can spend its remaining first-finger budget", () => {
  const h = harness(); h.enableCpu(); const frame = { sequence: 1, observedAt: 10000 };
  assert.equal(h.paint(100, frame).filter(Boolean).length, 5); assert.equal(h.cpuBuilds.length, 0);
  h.textures.forEach((_texture, i) => { h.textures[i] = new Bitmap(100, 100, 2); });
  assert.equal(h.paint(100, frame).filter(Boolean).length, 1); assert.equal(h.cpuBuilds.length, 1);
  h.paint(100, frame); assert.equal(h.cpuBuilds.length, 1); h.api.close();
});
