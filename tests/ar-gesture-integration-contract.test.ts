import assert from "node:assert/strict";
import { traceArSegContour } from "../src/lib/ar-seg-contour.ts";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { bindMediaPipeHandsResults } from "../src/lib/mediapipe-hands-lifecycle.ts";
import { createArHandIdentityTracker } from "../src/lib/ar-hand-identity.ts";
import {
  arHandFingerKey,
  createArHandRenderState,
  getArHandFingerCalibrationVersion,
  resetArHandRenderGeometry,
  retireArHandRenderState,
} from "../src/lib/ar-hand-render-state.ts";
import {
  assignArSegInstancesToFingers,
  buildArSegFingerTargets,
  buildArSegForeshortenedHint,
  getArSegEvidenceRejectionReason,
  isArSegEvidenceCurrent,
  type ArSegFrameIdentity,
} from "../src/lib/ar-seg-keyframe.ts";
import { getArSegMaskProjection, getArSegMaskRunRectangles } from "../src/lib/ar-seg-projection.ts";
import { getArSegProjectionConflicts } from "../src/lib/ar-seg-projection-conflicts.ts";
import { paintArSegColor } from "../src/lib/ar-seg-color.ts";
import { fitArNailSurface } from "../src/lib/ar-nail-surface.ts";
import { calculateCoverVideoLayout } from "../src/lib/ar-video-layout.ts";
import { computeFingerNailOrientation, computeThumbNailOrientation, fingerJointPoints, type FingerNailOrientation } from "../src/lib/ar-nail-orientation.ts";
import { computeHandDorsumNormal } from "../src/lib/ar-nail-orientation.ts";
import { prepareArFingerPoseFrame, isArFingerPoseFrameCurrent, isArFingerPoseBackFacing, type ArFingerPoseFrame } from "../src/lib/ar-finger-pose.ts";
import { advanceArAnonymousNails } from "../src/lib/ar-anonymous-nails.ts";
import { canRedrawArSegEvidence } from "../src/lib/ar-seg-redraw.ts";
import {
  createRoiRequestSnapshot, expandRoi, isRoiRequestCurrent, remapLandmarks, roiSanity,
  type RoiRequestSnapshot,
} from "../src/lib/ar-roi-tracking.ts";
import type { ArSegKeyframeResponse, NailCoarseInstance } from "../src/lib/nail-texture-recognition/stage-a-coarse.ts";

function hand(cx: number) {
  const landmarks = Array.from({ length: 21 }, () => ({ x: cx, y: 0.5, z: 0 }));
  const palm: Record<number, [number, number]> = {
    0: [0, 0.65], 5: [-0.05, 0.5], 9: [-0.015, 0.48], 13: [0.02, 0.5], 17: [0.055, 0.53],
  };
  for (const [index, [dx, y]] of Object.entries(palm)) landmarks[Number(index)] = { x: cx + dx, y, z: 0 };
  [4, 8, 12, 16, 20].forEach((index, finger) => {
    landmarks[index] = { x: cx + (finger - 2) * 0.045, y: 0.3, z: 0 };
    landmarks[index - 1] = { x: landmarks[index].x, y: 0.35, z: 0 };
  });
  return { handedness: "Right", landmarks };
}

function frame(overrides: Partial<ArSegFrameIdentity> = {}): ArSegFrameIdentity {
  return {
    sessionEpoch: 1, sequence: 1, mediaTime: 1, capturedAt: 1000,
    sourceWidth: 1000, sourceHeight: 500, layoutKey: "portrait-cover", ...overrides,
  };
}

function instance(x: number, y: number): NailCoarseInstance {
  return {
    cx: x, cy: y, w: 0.008, h: 0.016, angle: 0, score: 0.9,
    mask: {
      width: 8, height: 8, data: new Uint8Array(64).fill(1),
      originX: x * 1000 - 4, originY: y * 500 - 4,
      scaleX: 1, scaleY: 1, sourceWidth: 1000, sourceHeight: 500,
    },
  };
}

test("request-frame targets survive detector order reversal and keep two hands' masks isolated", () => {
  const tracker = createArHandIdentityTracker();
  const hands = [hand(0.3), hand(0.7)];
  const identities = tracker.update({ mediaTime: 1, hands });
  const sourceTargets = buildArSegFingerTargets(identities.assignments.map(item => ({
    bindingId: item.bindingId, landmarks: hands[item.detectionIndex].landmarks,
  })));
  const response: ArSegKeyframeResponse = {
    id: "seg-1-1", ...frame(), elapsedMs: 15, warnings: [], available: true,
    instances: [instance(sourceTargets[5].tip.x, 0.3), instance(sourceTargets[0].tip.x, 0.3)],
  };
  const assigned = assignArSegInstancesToFingers(sourceTargets, response.instances, response);
  assert.equal(assigned.length, 2);
  const nextHands = [hand(0.705), hand(0.305)];
  const next = tracker.update({ mediaTime: 1.033, hands: nextHands });
  const currentTargets = buildArSegFingerTargets(next.assignments.map(item => ({
    bindingId: item.bindingId, landmarks: nextHands[item.detectionIndex].landmarks,
  })));
  const current = frame({ sequence: 2, mediaTime: 1.033, capturedAt: 1033 });
  assert.equal(isArSegEvidenceCurrent(response, current, { nowMs: 1040 }), true);
  for (const assignment of assigned) {
    const source = sourceTargets.find(item => item.bindingId === assignment.bindingId && item.fingerId === assignment.fingerId)!;
    const target = currentTargets.find(item => item.bindingId === assignment.bindingId && item.fingerId === assignment.fingerId)!;
    assert.ok(getArSegMaskProjection(source, target, response));
    assert.ok(getArSegMaskRunRectangles(assignment.instance.mask).length);
  }
  assert.equal(response.capturedAt, 1000);
  assert.equal(next.assignments[0].bindingId, identities.assignments[1].bindingId);
});

test("missing and reacquired hand retires material/calibration ownership and old source-mask bindings", () => {
  const tracker = createArHandIdentityTracker();
  const initialHands = [hand(0.3), hand(0.7)];
  const initial = tracker.update({ mediaTime: 1, hands: initialHands });
  const states = new Map(initial.assignments.map(item => [item.bindingId, createArHandRenderState<{ close(): void }, never>(item.bindingId)]));
  const first = states.get(initial.assignments[0].bindingId)!;
  const second = states.get(initial.assignments[1].bindingId)!;
  let released = 0;
  first.layers[0] = { close() { released += 1; } };
  first.calibration.scale = 1.4;
  const source = buildArSegFingerTargets([{ bindingId: first.bindingId, landmarks: initialHands[0].landmarks }])[0];
  const missing = tracker.update({ mediaTime: 1.033, hands: [hand(0.7)] });
  for (const bindingId of missing.retiredBindingIds) {
    const state = states.get(bindingId)!;
    retireArHandRenderState(state, layer => layer.close());
    states.delete(bindingId);
  }
  assert.equal(first.active, false);
  assert.equal(released, 1);
  assert.equal(first.calibration.scale, 1);
  assert.equal(second.active, true);
  assert.equal(second.calibration.scale, 1);
  const reentry = tracker.update({ mediaTime: 1.066, hands: [hand(0.3), hand(0.7)] });
  const fresh = createArHandRenderState(reentry.assignments[0].bindingId);
  assert.equal(fresh.calibration.scale, 1);
  assert.notEqual(fresh.bindingId, first.bindingId);
  const current = buildArSegFingerTargets([{ bindingId: fresh.bindingId, landmarks: hand(0.3).landmarks }])[0];
  assert.equal(getArSegMaskProjection(source, current, frame()), null);
  assert.notEqual(arHandFingerKey(first.bindingId, 0), arHandFingerKey(fresh.bindingId, 0));
});

test("fake-clock redraws never renew old segmentation, even while hand tracking remains fresh", () => {
  const response: ArSegKeyframeResponse = {
    id: "seg-1-1", ...frame(), instances: [instance(0.3, 0.3)], elapsedMs: 20, warnings: [], available: true,
  };
  const decisions = [1040, 1100, 1151, 1180].map(nowMs => isArSegEvidenceCurrent(response, frame({
    sequence: 2, mediaTime: 1.1, capturedAt: 1100,
  }), { nowMs }));
  // The first check also rejects a claimed capture newer than the fake current clock.
  assert.deepEqual(decisions, [false, true, false, false]);
  assert.equal(response.capturedAt, 1000);
  assert.equal(response.mediaTime, 1);
});

test("layout/session resets and repeated results reject the original source frame", () => {
  const response: ArSegKeyframeResponse = {
    id: "seg-1-1", ...frame(), instances: [instance(0.3, 0.3)], elapsedMs: 20, warnings: [], available: true,
  };
  assert.equal(isArSegEvidenceCurrent(response, frame({ sessionEpoch: 2 }), { nowMs: 1040 }), false);
  assert.equal(isArSegEvidenceCurrent(response, frame({ layoutKey: "landscape-cover" }), { nowMs: 1040 }), false);
  assert.equal(isArSegEvidenceCurrent(response, frame(), { nowMs: 1040, lastAcceptedSequence: 1 }), false);
  response.instances[0].mask!.data.fill(0);
  assert.equal(isArSegEvidenceCurrent(response, frame(), { nowMs: 1040 }), false);
  assert.deepEqual(getArSegMaskRunRectangles(response.instances[0].mask), []);
});

function arViewNode(predicate: (node: ts.Node) => boolean) {
  const source = ts.createSourceFile("ArView.tsx", readFileSync(new URL("../src/components/ArView.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (!found && predicate(node)) found = node;
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(found);
  return { source, node: found };
}

function executeSource(code: string, globals: Record<string, unknown>) {
  const script = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(script, globals);
}

test("segmentation dispatch starts before the matching hand result and sends each bitmap once", () => {
  const { source, node } = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "dispatchCapturedSeg");
  const bitmap = {};
  const pending = { id: "seg-1", identity: frame(), bitmap: bitmap as object | undefined, sent: false };
  const sent: unknown[][] = [];
  const globals = {
    dispatch: undefined as unknown as () => void, pendingSeg: pending, segWorkerReady: true,
    signal: { aborted: false }, trackingEpoch: 1, performance: { now: () => 1020 },
    WORKER_OVERLAY_MAX_AGE_MS: 150,
    ensureSegWorker: () => ({ postMessage(...args: unknown[]) { sent.push(args); } }),
    clearSegRequest() { throw Error("unexpected clear"); },
  };
  executeSource(`${node.getText(source)}\nglobalThis.dispatch = dispatchCapturedSeg;`, globals);
  globals.dispatch();
  globals.dispatch();
  assert.equal(sent.length, 1);
  assert.equal((sent[0][0] as { imageBitmap: unknown }).imageBitmap, bitmap);
  assert.equal(pending.bitmap, undefined);
  assert.equal(pending.sent, true);
});

test("early segmentation waits for same-source targets and admits them without renewing evidence time", () => {
  const { source, node } = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "completeCapturedSeg");
  const targets = buildArSegFingerTargets([{ bindingId: "early", landmarks: hand(0.5).landmarks }]);
  const response: ArSegKeyframeResponse = {
    id: "seg-1", ...frame(), available: true, warnings: [], elapsedMs: 20,
    instances: [instance(targets[0].tip.x, targets[0].tip.y)],
  };
  response.instances[0].contour = [[{ x: 1, y: 1 }, { x: 2.25, y: 1 }, { x: 2, y: 2 }]];
  for (const [expired, contour] of [[false, false], [true, false], [false, true], [true, true]]) {
    let rectangles = 0, polygonStarts = 0;
    const pending = { response, identity: frame(), targets: undefined as typeof targets | undefined, timer: undefined };
    const clock = { now: 1025 };
    const globals = {
      complete: undefined as unknown as () => void, pendingSeg: pending as typeof pending | undefined,
      segEvidence: undefined as { response: ArSegKeyframeResponse; assignments: unknown[] } | undefined,
      segInstancesRef: { current: [] }, currentSegFrame: frame(), lastSegAcceptedSequence: -1,
      performance: { now: () => clock.now }, clearTimeout() {}, traceFrame: false,
      WORKER_OVERLAY_MAX_AGE_MS: 150, clearSegRequest() { globals.pendingSeg = undefined; },
      getArSegEvidenceRejectionReason, assignArSegInstancesToFingers, getArSegMaskRunRectangles,
      SEG_CONTOUR_ENABLED: contour, traceArSegContour,
      handStatesRef: { current: new Map([["early", { active: true }]]) },
      Path2D: class { rect() { rectangles++; } moveTo() { polygonStarts++; } lineTo() {} closePath() {} }, anonymousNailTrack: undefined,
      advanceArAnonymousNails: () => undefined,
    };
    executeSource(`${node.getText(source)}\nglobalThis.complete = completeCapturedSeg;`, globals);
    globals.complete();
    assert.equal(globals.pendingSeg, pending);
    assert.equal(globals.segEvidence, undefined);
    pending.targets = targets;
    clock.now = expired ? 1151 : 1025;
    globals.complete();
    assert.equal(globals.pendingSeg, undefined);
    const admitted = globals.segEvidence as { assignments: unknown[] } | undefined;
    assert.equal(admitted?.assignments.length ?? 0, expired ? 0 : 1);
    assert.equal(rectangles > 0, !expired && !contour);
    assert.equal(polygonStarts, !expired && contour ? 1 : 0);
    assert.equal(response.capturedAt, 1000);
    globals.pendingSeg = { response, identity: frame(), targets: undefined, timer: undefined };
    clock.now = 1151;
    globals.complete();
    assert.equal(globals.pendingSeg, undefined, "missing hand targets must not occupy the 15-second request slot");
  }
});

function currentFingerVisibility(gesturePrior: boolean, segFusion: boolean) {
  const globals = {
    visible: undefined as unknown as (lm: unknown[], finger: number, smooth: unknown,
      orientation: FingerNailOrientation | null, pixels: boolean, required: boolean) => boolean,
    GESTURE_PRIOR_ENABLED: gesturePrior, SEG_FUSION_ENABLED: segFusion,
  };
  const constants = ["NAIL_PALM_Z_THRESHOLD", "NAIL_PALM_Z_THRESHOLD_B", "FORESHORTEN_THRESHOLD", "EXTENSION_ANGLE_THRESHOLD"]
    .map(name => {
      const { source, node } = arViewNode(node => ts.isVariableDeclaration(node) && node.name.getText() === name);
      assert.ok(ts.isVariableDeclaration(node) && node.initializer);
      return `const ${name} = ${node.initializer.getText(source)};`;
    });
  const functions = ["computeFingerExtensionAngle", "computeFingerVisibility"].map(name => {
    const { source, node } = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    return node.getText(source);
  });
  executeSource([...constants, ...functions, "globalThis.visible = computeFingerVisibility;"].join("\n"), globals);
  return globals.visible;
}

const openFinger = {
  mcp: { x: 0.5, y: 0.6, z: 0 }, pip: { x: 0.5, y: 0.5, z: 0 },
  dip: { x: 0.5, y: 0.4, z: 0 }, tip: { x: 0.5, y: 0.3, z: 0 },
};

test("actual visibility rejects a back-facing straight palm even with a false-positive segmentation mask", () => {
  const orientation = computeFingerNailOrientation(openFinger, { x: 0, y: 0, z: 1 }, 1);
  assert.ok(orientation && !orientation.facingCamera && !orientation.edgeOn);
  for (const [prior, segmentation] of [[true, false], [false, true], [true, true]]) {
    assert.equal(currentFingerVisibility(prior, segmentation)([], 2, openFinger, orientation, true, true), false);
  }
});

test("actual visibility keeps a palm-curled camera-facing nail with current pixel evidence", () => {
  const curled = {
    mcp: { x: 0.5, y: 0.6, z: 0 }, pip: { x: 0.5, y: 0.5, z: 0 },
    dip: { x: 0.5, y: 0.4, z: 0 }, tip: { x: 0.5, y: 0.45, z: -0.0866 },
  };
  const orientation = computeFingerNailOrientation(curled, { x: 0, y: 0, z: 1 }, 1);
  assert.ok(orientation?.facingCamera);
  const visible = currentFingerVisibility(true, true);
  assert.equal(visible([], 2, curled, orientation, true, true), true);
  assert.equal(visible([], 2, curled, orientation, false, true), false);
});

test("actual visibility retains pixel support for edge-on or unavailable nail normals", () => {
  const orientation = computeFingerNailOrientation(openFinger, { x: 1, y: 0, z: 0 }, 1);
  assert.ok(orientation?.edgeOn);
  const visible = currentFingerVisibility(true, true);
  assert.equal(visible([], 2, openFinger, orientation, true, true), true);
  assert.equal(visible([], 2, openFinger, null, true, true), true);
  assert.equal(visible([], 2, openFinger, null, false, true), false);
  assert.equal(currentFingerVisibility(false, false)([], 2, openFinger, null, false, false), true);
});

test("拇指屈曲候选保留掌面假阳性和缺少当前像素的拒贴", () => {
  const visible = currentFingerVisibility(true, true);
  const straight = computeThumbNailOrientation(openFinger, { x: 0, y: 0, z: 1 }, 1);
  assert.ok(straight && !straight.facingCamera && !straight.edgeOn);
  assert.equal(visible([], 0, openFinger, straight, true, true), false);
  const bent = {
    mcp: { x: 0, y: 0, z: 0 }, pip: { x: 0, y: -.1, z: 0 },
    dip: { x: 0, y: -.1 - .1 * Math.cos(.4), z: .1 * Math.sin(.4) },
    tip: { x: 0, y: -.1 - .1 * Math.cos(.4) - .1 * Math.cos(.8), z: .1 * (Math.sin(.4) + Math.sin(.8)) },
  };
  const orientation = computeThumbNailOrientation(bent, { x: 0, y: 0, z: 1 }, 1);
  assert.ok(orientation?.facingCamera);
  assert.equal(visible([], 0, bent, orientation, false, true), false);
  assert.equal(visible([], 0, bent, orientation, true, true), true);
});

/** Execute the current ArView paintNails body with deterministic rendering dependencies. */
function currentPainter(throwAt?: "fill" | "material", segmented = true, materialMode?: "worker" | "cpu", orientation?: FingerNailOrientation) {
  const { source, node } = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "paintNails");
  const stack: { clipped: boolean }[] = [];
  let clipped = false;
  let drawnImages = 0;
  let cpuBuilds = 0;
  let templateDraws = 0;
  const clock = { now: 1000, buildMs: 0, drawMs: 0 };
  const fillPaths: unknown[] = [];
  const context = {
    clearRect() {},
    save() { stack.push({ clipped }); },
    restore() { const previous = stack.pop(); assert.ok(previous); clipped = previous.clipped; },
    getTransform: () => ({}), transform() {}, setTransform() {},
    clip() { clipped = true; },
    fill(path?: unknown) {
      if (throwAt === "fill") throw new Error("synthetic draw failure");
      fillPaths.push(path);
    },
    drawImage() { drawnImages += 1; clock.now += clock.drawMs; },
  };
  const layer = {
    canvas: {
      width: 32, height: 48,
      transferToImageBitmap: undefined as undefined | (() => { close(): void }),
    }, ctx: {}, signature: "", builtAt: 0,
    drawnWidth: 0, drawnLength: 0, drawnBrightness: 0,
    bitmap: undefined as { close(): void } | undefined,
    pendingSignature: undefined as string | undefined, pendingToken: undefined as number | undefined,
  };
  const state = createArHandRenderState<typeof layer, never>("paint-binding");
  const callbacks: ((result: { bitmap: { close(): void } } | { error: string }) => void)[] = [];
  const pipeline = materialMode === "worker" ? {
    epoch: 0, visible: new Set<string>(), jobs: {
      closed: false,
      submit(_texture: unknown, _job: unknown, _textures: unknown, callback: typeof callbacks[number]) {
        callbacks.push(callback);
        return true;
      },
      close() {},
    },
  } : null;
  const deferred = materialMode === "cpu" ? {
    epoch: 0, visible: new Set<string>(), jobs: new Map<string, { isCurrent(): boolean; run(): void }>(),
  } : null;
  const textures = materialMode ? [{ width: 64, height: 96 }, null, null, null, null] : undefined;
  const geometry = { cx: 500, cy: 150, width: 20, length: 30, angle: 0 };
  const globals = {
    paint: undefined as unknown as (...args: unknown[]) => boolean[],
    EMPTY_SEG_CLIPS: new Map(),
    materialPipelineRef: { current: pipeline }, deferredCpuMaterialRef: { current: deferred },
    materialFallbackRef: { current: materialMode === "cpu" }, materialRequestSeqRef: { current: 0 },
    cpuMaterialBuiltFramesRef: { current: new WeakSet<object>() },
    // CPU 队列用例模拟当前源帧的重建预算已耗尽；即时首指另由容量用例覆盖。
    layerRebuildBudgetRef: { current: materialMode === "cpu" ? 0 : 1 },
    handStatesRef: { current: new Map([[state.bindingId, state]]) },
    modeRef: { current: materialMode ? "texture" : "color" }, texRef: { current: textures },
    NAIL_LAYER_SIZE_TOLERANCE: 0.15, NAIL_LAYER_LIGHT_TOLERANCE: 0.12,
    NAIL_LAYER_FALLBACK_REBUILD_MS: 2000, NAIL_LAYER_MIN_REBUILD_MS: 100,
    performance: { now: () => clock.now }, WORKER_OVERLAY_MAX_AGE_MS: 150, window: { devicePixelRatio: 1 },
    TIPS: [4, 8, 12, 16, 20], DIPS: [3, 7, 11, 15, 19], PIPS: [2, 6, 10, 14, 18], NAIL_MCPS: [1, 5, 9, 13, 17],
    GESTURE_PRIOR_ENABLED: !!orientation, SEG_FUSION_ENABLED: false,
    computeFingerNailOrientation: () => orientation, fingerJointPoints: () => ({}), CURL_GEOMETRY_THRESHOLD: 0.35,
    VISIBILITY_EMA_ALPHA: orientation ? 0.3 : 1, VISIBILITY_SMOOTH_THRESHOLD: 0.5,
    arHandFingerKey, getArHandFingerCalibrationVersion, ema: (previous: number, value: number, alpha = 1) => previous * (1 - alpha) + value * alpha,
    computeFingerVisibility: orientation ? currentFingerVisibility(true, true) :
      (_lm: unknown, _finger: unknown, _smooth: unknown, _fo: unknown, pixels: boolean, required: boolean) => !required || pixels,
    computeNailGeometry: () => geometry, adjustNailGeometry: (value: unknown) => value,
    smoothNailGeometry: (_old: unknown, value: unknown) => value,
    nailStylesRef: { current: [] }, getNailShapeProfile: () => ({}), glossToRenderFactor: () => 1,
    NEUTRAL_ENV_LIGHT: { brightness: 1 },
    getTextureFrame: () => materialMode ? { shaped: true, height: 96, bodyWidth: 64 } : null,
    computeTextureRenderPlan: () => ({ length: 30, cx: 500, cy: 150 }),
    textureDrawRect: () => ({}), textureLayerSize: () => ({ width: 32, height: 48 }),
    textureLayerId: () => 1,
    acquireNailLayerCanvas() { state.layers[0] = layer; return layer; },
    materialPainter: { buildLayer() { cpuBuilds += 1; clock.now += clock.buildMs; } },
    paintArSegColor, fitArNailSurface,
    applyNailGeometryTransform() {}, drawNailShape() { templateDraws += 1; },
    drawMaterialDetails() { if (throwAt === "material") throw new Error("synthetic draw failure"); },
    drawSpecularHighlight() {}, showFitGuidesRef: { current: false },
  };
  executeSource(`${node.getText(source)}\nglobalThis.paint = paintNails;`, globals);
  return {
    state, layer, callbacks, clock, globals, context,
    run(clipsOverride?: ReadonlyMap<number, unknown>, sequence = 1, observedAt?: number,
      landmarks = hand(0.5).landmarks, translation?: { x: number; y: number }, preparedPose?: ArFingerPoseFrame) {
      return globals.paint(context, state, landmarks, Array(5).fill("red"), textures,
        materialMode ? "texture" : "color", 1000, 500, null, 1000, orientation ? { x: 0, y: 0, z: 1 } : null, state.visibility, !!materialMode, translation, sequence, false,
        clipsOverride ?? (segmented ? new Map([[0, { path: {}, transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } }]]) : undefined), segmented,
        observedAt === undefined ? undefined : { observedAt, mediaTime: preparedPose?.identity.mediaTime }, preparedPose);
    },
    get cpuJob() { return deferred?.jobs.get(arHandFingerKey(state.bindingId, 0)); },
    get cpuBuilds() { return cpuBuilds; },
    get drawnImages() { return drawnImages; },
    get depth() { return stack.length; },
    get clipped() { return clipped; },
    get templateDraws() { return templateDraws; },
    fillPaths,
  };
}

function sharedPosePipeline(landmarks: ReturnType<typeof hand>["landmarks"], thumbFlexion = false, physicalDistalWidth = false) {
  const painter = currentPainter();
  painter.globals.SEG_FUSION_ENABLED = true;
  const currentFrame = frame();
  const identities = { assignments: [{ detectionIndex: 0, bindingId: painter.state.bindingId, ambiguous: false }] };
  const preparedHands = new Map<number, { state: typeof painter.state; pose: ArFingerPoseFrame }>();
  const preparation = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "prepareTrackedHand");
  const targets = arViewNode(node => ts.isVariableDeclaration(node) && node.name.getText() === "segTargets");
  const completion = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "completeCapturedSeg");
  const projection = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "currentSegClips");
  type Evidence = { response: ArSegKeyframeResponse; targets: ReturnType<typeof buildArSegFingerTargets>;
    assignments: ReturnType<typeof assignArSegInstancesToFingers>; paths: Map<number, object>;
    runs: Map<number, ReturnType<typeof getArSegMaskRunRectangles>> };
  const response: ArSegKeyframeResponse = { ...currentFrame, id: "shared-pose", elapsedMs: 20,
    available: true, warnings: [], instances: [instance(.5, .5)] };
  const pending = { response: response as ArSegKeyframeResponse | undefined, identity: currentFrame,
    targets: undefined as Evidence["targets"] | undefined, timer: undefined };
  const clock = { now: 1020 };
  const globals = {
    prepare: undefined as unknown as (index: number) => { state: typeof painter.state; pose: ArFingerPoseFrame },
    targets: [] as Evidence["targets"], complete: undefined as unknown as () => void,
    clips: undefined as unknown as (targets: Evidence["targets"], identity: ArSegFrameIdentity) => Map<string, Map<number, unknown>>,
    res: { multiHandLandmarks: [landmarks], multiHandedness: [{ label: "Right" }] },
    identities, preparedHands, cvs: { width: 1000, height: 500 }, canvas: { width: 1000, height: 500 },
    tx2px: (x: number) => x * 1000, ty2py: (y: number) => y * 500, vw: 1000, scale: 1,
    currentSegFrame: currentFrame, frame: { ...currentFrame, observedAt: currentFrame.capturedAt },
    handStatesRef: { current: new Map([[painter.state.bindingId, painter.state]]) },
    calibrationBindingRef: { current: painter.state.bindingId }, initialCalibrationBoundRef: { current: true },
    SEG_FUSION_ENABLED: true, GESTURE_PRIOR_ENABLED: false, SEG_CONTOUR_ENABLED: false, THUMB_FLEXION_ENABLED: thumbFlexion,
    SEG_PHYSICAL_WIDTH_ENABLED: physicalDistalWidth,
    repaint: false, EMA_ALPHA_PALM: .5, splitPalmMotion: false,
    ema: (previous: number, value: number, alpha: number) => Number.isNaN(previous) ? value : previous + alpha * (value - previous),
    shouldRenderNails: () => ({ orientation: "palm", render: false }), updateStableOrientation: () => "palm",
    computeHandDorsumNormal, prepareArFingerPoseFrame, isArFingerPoseFrameCurrent, isArFingerPoseBackFacing,
    buildArSegFingerTargets, buildArSegForeshortenedHint, getArSegEvidenceRejectionReason, assignArSegInstancesToFingers,
    getArSegMaskRunRectangles, getArSegMaskProjection, getArSegProjectionConflicts, isArSegEvidenceCurrent, calculateCoverVideoLayout,
    pendingSeg: pending as typeof pending | undefined, segEvidence: undefined as Evidence | undefined,
    segInstancesRef: { current: [] }, lastSegAcceptedSequence: -1, traceFrame: false,
    performance: { now: () => clock.now }, clearTimeout() {}, WORKER_OVERLAY_MAX_AGE_MS: 150,
    clearSegRequest() { globals.pendingSeg = undefined; },
    createArHandRenderState,
    Path2D: class { rect() {} }, anonymousNailTrack: undefined, advanceArAnonymousNails,
  };
  executeSource(`${preparation.node.getText(preparation.source)}\nglobalThis.prepare = prepareTrackedHand;
    ${completion.node.getText(completion.source)}\nglobalThis.complete = completeCapturedSeg;
    ${projection.node.getText(projection.source)}\nglobalThis.clips = currentSegClips;`, globals);
  const prepared = globals.prepare(0);
  preparedHands.set(0, prepared);
  executeSource(`${targets.node.getText(targets.source)};\nglobalThis.targets = segTargets;`, globals);
  return { painter, globals, pending, prepared, response, clock, currentFrame };
}

test("三维甲宽候选在实际源帧目标中传递原始深度，重绘不续期", () => {
  const points = hand(.5).landmarks;
  points[4] = { ...points[4], z: -.05 };
  points[3] = { ...points[3], z: .01 };
  const baseline = sharedPosePipeline(points);
  const candidate = sharedPosePipeline(points, false, true);
  assert.ok(baseline.globals.targets.every(target => target.distalDepth === undefined));
  assert.equal(candidate.globals.targets[0].distalDepth, points[4].z - points[3].z);
  for (let finger = 0; finger < 5; finger++) {
    const { distalDepth: _depth, ...target } = candidate.globals.targets[finger];
    assert.deepEqual(JSON.parse(JSON.stringify(target)), JSON.parse(JSON.stringify(baseline.globals.targets[finger])));
  }
  candidate.pending.targets = candidate.globals.targets;
  candidate.globals.complete();
  assert.equal(candidate.response.capturedAt, 1000);
  candidate.clock.now = 1151;
  assert.equal(candidate.globals.clips(candidate.globals.targets,
    frame({ sequence: 2, mediaTime: 1.02, capturedAt: 1020 })).size, 0);
});

function crossingFingers() {
  const landmarks = hand(.5).landmarks;
  for (const [index, y] of [[1, .98], [2, .82], [3, .66], [4, .5]]) landmarks[index] = { x: .5, y, z: 0 };
  for (const [index, y] of [[5, .34], [6, .5], [7, .66], [8, .5]]) landmarks[index] = { x: .52, y, z: index === 8 ? -.05 : 0 };
  return landmarks;
}

function foreshortenedFinger() {
  const points = Array.from({ length: 21 }, () => ({ x: .5, y: .8, z: 0 }));
  for (const [index, x, y, z] of [[0, .6, .85, 0], [5, .5, .65, 0], [6, .5, .58, 0],
    [7, .5, .501, 0], [8, .5, .5, -.04], [9, .65, .65, 0], [17, .9, .7, 0]]) {
    points[index] = { x, y, z };
  }
  return points;
}

test("short projected distal bone retains same-source mask ownership through actual drawing", () => {
  const points = foreshortenedFinger();
  const h = sharedPosePipeline(points);
  const target = h.globals.targets[1];
  assert.equal(target.backFacing, false);
  assert.ok(target.foreshortened);
  assert.ok(Math.abs(target.foreshortened.distalLength - Math.hypot(.5, 40)) < 1e-10);
  h.response.instances[0] = { ...instance(.5, .5), mask: {
    width: 22, height: 8, data: new Uint8Array(176).fill(1), originX: 489, originY: 246,
    scaleX: 1, scaleY: 1, sourceWidth: 1000, sourceHeight: 500,
  } };
  assert.equal(assignArSegInstancesToFingers(h.globals.targets.map(item => ({ ...item, foreshortened: undefined })),
    h.response.instances, h.response).length, 0);
  h.pending.targets = h.globals.targets;
  h.globals.complete();
  assert.deepEqual(Array.from(h.globals.segEvidence!.assignments, item => item.fingerId), [1]);
  const clips = h.globals.clips(h.globals.targets, h.currentFrame);
  assert.equal(clips.get(h.painter.state.bindingId)?.size, 1);
  assert.deepEqual(Array.from(h.painter.run(clips.get(h.painter.state.bindingId), 1, 1000, points,
    undefined, h.prepared.pose)), [false, true, false, false, false]);
  assert.equal(h.painter.fillPaths.length, 1);
  h.clock.now = 1151;
  assert.equal(h.globals.clips(h.globals.targets, frame({ sequence: 2, mediaTime: 1.02, capturedAt: 1020 })).size, 0);
  assert.equal(h.response.capturedAt, 1000);
});

test("short-axis hints use source pixels under cover scaling and reject another pose frame", () => {
  const h = sharedPosePipeline(foreshortenedFinger());
  const original = h.globals.targets[1].foreshortened!;
  const targets = arViewNode(node => ts.isVariableDeclaration(node) && node.name.getText() === "segTargets");
  h.globals.cvs.width = 500;
  h.globals.cvs.height = 250;
  h.globals.scale = .5;
  executeSource(`${targets.node.getText(targets.source)};\nglobalThis.targets = segTargets;`, h.globals);
  assert.deepEqual(h.globals.targets[1].foreshortened!.direction, original.direction);
  assert.equal(h.globals.targets[1].foreshortened!.distalLength, original.distalLength);
  assert.equal(h.globals.targets[1].foreshortened!.minimumLength, 8);
  const joints = h.prepared.pose.fingers[1]!.joints;
  joints.tip.y = joints.dip.y - .012; // 6 source pixels, 3 canvas pixels at 0.5 cover.
  executeSource(`${targets.node.getText(targets.source)};\nglobalThis.targets = segTargets;`, h.globals);
  assert.ok(h.globals.targets[1].foreshortened);
  h.globals.cvs.width = 2000;
  h.globals.cvs.height = 1000;
  h.globals.scale = 2;
  joints.tip.y = joints.dip.y - .006; // 3 source pixels, 6 canvas pixels at 2x cover.
  executeSource(`${targets.node.getText(targets.source)};\nglobalThis.targets = segTargets;`, h.globals);
  assert.equal(h.globals.targets[1].foreshortened, undefined);
  h.prepared.pose.identity = { ...h.prepared.pose.identity, sequence: 99 };
  executeSource(`${targets.node.getText(targets.source)};\nglobalThis.targets = segTargets;`, h.globals);
  assert.ok(h.globals.targets.every(target => target.foreshortened === undefined));
});

test("actual preparation, assignment, projection and painter share the same facing pose", () => {
  const h = sharedPosePipeline(crossingFingers());
  assert.equal(h.globals.targets.length, 5);
  assert.equal(h.globals.targets[0].backFacing, true);
  assert.equal(h.globals.targets[1].backFacing, false);
  assert.equal(h.prepared.pose.fingers[1]!.orientation!.facingCamera, true);
  const legacy = assignArSegInstancesToFingers(h.globals.targets.map(target => ({ ...target, backFacing: undefined })), h.response.instances, h.response);
  assert.deepEqual(legacy.map(item => item.fingerId), [0]);
  h.globals.complete();
  assert.equal(h.globals.pendingSeg, h.pending, "early response waits for source-bound poses");
  h.pending.targets = h.globals.targets;
  h.globals.complete();
  assert.deepEqual(Array.from(h.globals.segEvidence!.assignments, item => item.fingerId), [1]);
  assert.equal(h.globals.anonymousNailTrack, undefined);
  const clips = h.globals.clips(h.globals.targets, h.currentFrame);
  const smoothingBefore = JSON.stringify(h.painter.state.smooth);
  assert.deepEqual(Array.from(h.painter.run(clips.get(h.painter.state.bindingId), 1, 1000, crossingFingers(), undefined, h.prepared.pose)), [false, true, false, false, false]);
  assert.equal(JSON.stringify(h.painter.state.smooth), smoothingBefore);
  h.painter.run(clips.get(h.painter.state.bindingId), 1, 1000, crossingFingers(), undefined, h.prepared.pose);
  assert.equal(JSON.stringify(h.painter.state.smooth), smoothingBefore);
  h.clock.now = 1151;
  assert.equal(h.globals.clips(h.globals.targets, frame({ sequence: 2, mediaTime: 1.02, capturedAt: 1020 })).size, 0);
  assert.equal(h.response.capturedAt, 1000);
});

test("back-facing targets keep the source target denominator and never become anonymous paint", () => {
  const points = hand(.5).landmarks;
  for (let finger = 0; finger < 5; finger++) {
    for (const [index, y] of [[finger * 4 + 1, .98], [finger * 4 + 2, .82], [finger * 4 + 3, .66], [finger * 4 + 4, .5]]) {
      points[index] = { x: .5 + finger * .02, y, z: 0 };
    }
  }
  const h = sharedPosePipeline(points);
  assert.ok(h.globals.targets.every(target => target.backFacing));
  assert.equal(h.globals.targets.length, 5);
  h.pending.targets = h.globals.targets;
  h.globals.complete();
  assert.equal(h.globals.segEvidence!.assignments.length, 0);
  assert.equal(h.globals.segEvidence!.paths.size, 0);
  assert.equal(h.globals.anonymousNailTrack, undefined);
});

function fullResultsPipeline(landmarks: ReturnType<typeof hand>["landmarks"], fusion = true, thumbFlexion = false) {
  const h = sharedPosePipeline(landmarks, thumbFlexion);
  resetArHandRenderGeometry(h.painter.state);
  const trackedFrame = { sequence: 1, mediaTime: 1, observedAt: 1000, width: 1000, height: 500 };
  const currentCanvas = { width: 1000, height: 500, getContext: () => h.painter.context };
  let identityUpdates = 0;
  const visible: boolean[][] = [];
  const fragment = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "applyResults");
  const globals = Object.assign(h.globals, {
    apply: undefined as unknown as (res: typeof h.globals.res, frame: typeof trackedFrame, worker: boolean, repaint: boolean) => void,
    latestTrackedResult: undefined as { preparedHands: Map<number, { pose: ArFingerPoseFrame }> } | undefined,
    signal: { aborted: false }, hadFrameActivity: false, lastFrameActivity: 1000, AR_BACKGROUND_STALL_MS: 5000,
    cref: { current: currentCanvas }, video: { getBoundingClientRect: () => ({ width: 1000, height: 500 }) },
    trackingLayout: undefined as string | undefined, trackingEpoch: 1, lastAcceptedMediaTime: -Infinity,
    lastSourceFrameAt: 1000, workerOverlayPainted: false, twoHandRef: { current: false },
    identityTracker: { update() { identityUpdates++; return { ...h.globals.identities, retiredBindingIds: [] }; } },
    retireHandBinding() { throw Error("unexpected retirement"); },
    resetTrackingGeometry() { throw Error("unexpected reset"); },
    teardownToInit() { throw Error("unexpected stall"); },
    segFrameIdentity: () => ({ ...h.currentFrame }), dispatchCapturedSeg() {},
    materialPipelineRef: { current: null }, deferredCpuMaterialRef: { current: null },
    layerRebuildBudgetRef: { current: 1 }, cpuMaterialBuiltFramesRef: { current: new WeakSet() }, NAIL_LAYER_REBUILDS_PER_FRAME: 1,
    emptyStreakRef: { current: 0 }, lastHandBboxRef: { current: null }, lastHandBboxAtRef: { current: 1000 },
    bboxFromLandmarks: () => null, handCntUiRef: { current: 1 }, setHandCnt() {}, handFlipRef: { current: false },
    handLabelUiRef: { current: null }, setHandLabel() {},
    lightSampler: undefined, readEnvLightFrame: () => null,
    colRef: { current: Array(5).fill("red") }, texRef: { current: undefined }, modeRef: { current: "color" },
    preferLayerReadback: false, paintNails: h.painter.globals.paint,
    updateFingerVisibility(value: boolean[]) { visible.push(Array.from(value)); },
    overlayTimer: undefined, setTimeout() { return 1; }, expireOverlay() {}, canRedrawArSegEvidence,
    SEG_FUSION_ENABLED: fusion,
    shouldRenderNails: () => ({ orientation: fusion ? "palm" : "dorsum", render: !fusion }),
    updateStableOrientation: () => fusion ? "palm" : "dorsum",
  });
  h.painter.globals.SEG_FUSION_ENABLED = fusion;
  executeSource(`${fragment.node.getText(fragment.source)}\nglobalThis.apply = applyResults;`, globals);
  return { ...h, globals, trackedFrame, visible, get identityUpdates() { return identityUpdates; } };
}

test("actual applyResults handles early and late masks using one frozen source pose", () => {
  for (const early of [true, false]) {
    const h = fullResultsPipeline(crossingFingers());
    h.globals.handStatesRef.current.clear();
    h.globals.calibrationBindingRef.current = "paint-binding";
    if (!early) h.pending.response = undefined;
    h.globals.apply(h.globals.res, h.trackedFrame, true, false);
    const prepared = h.globals.latestTrackedResult!.preparedHands;
    const frozenPose = prepared.get(0)!.pose;
    const liveState = h.globals.handStatesRef.current.get("paint-binding")!;
    assert.ok(liveState.active, "first binding exists before a fast segmentation result is assigned");
    const smoothing = JSON.stringify(liveState.smooth);
    assert.equal(h.pending.targets!.length, 5);
    assert.equal(h.pending.targets![0].backFacing, true);
    if (!early) {
      assert.ok(h.visible.at(-1)!.every(value => !value));
      h.pending.response = h.response;
      h.globals.complete();
      h.globals.apply(h.globals.res, h.trackedFrame, true, true);
    }
    assert.deepEqual(h.visible.at(-1), [false, true, false, false, false]);
    assert.equal(h.globals.latestTrackedResult!.preparedHands, prepared);
    assert.equal(h.globals.latestTrackedResult!.preparedHands.get(0)!.pose, frozenPose);
    assert.equal(JSON.stringify(liveState.smooth), smoothing);
    assert.equal(h.identityUpdates, 1);
    assert.equal(h.response.capturedAt, 1000);
    h.clock.now = 1151;
    h.globals.apply(h.globals.res, h.trackedFrame, true, true);
    assert.equal(h.visible.length, early ? 1 : 2, "expired repaint does not produce a new visible result");
  }
});

test("actual applyResults keeps the default flags-off path and its five-finger paint", () => {
  for (const thumbFlexion of [false, true]) {
    const h = fullResultsPipeline(hand(.5).landmarks, false, thumbFlexion);
    h.globals.pendingSeg = undefined;
    h.globals.apply(h.globals.res, h.trackedFrame, true, false);
    assert.deepEqual(h.visible.at(-1), Array(5).fill(true));
    assert.equal(h.globals.latestTrackedResult, undefined);
    assert.equal(h.globals.segEvidence, undefined);
    assert.equal(h.identityUpdates, 1);
  }
});

test("actual applyResults shares the opt-in thumb pose with assignment and paint without renewing evidence", () => {
  const points = hand(.5).landmarks;
  let point = { x: .5, y: .65, z: 0 };
  points[1] = point;
  for (const [index, angle] of [0, -.4, -.8].entries()) {
    point = { x: point.x, y: point.y - .08 * Math.cos(angle), z: point.z - .04 * Math.sin(angle) };
    points[index + 2] = point;
  }
  for (const enabled of [false, true]) for (const early of [false, true]) {
    const h = fullResultsPipeline(points, true, enabled);
    h.painter.globals.computeFingerVisibility = currentFingerVisibility(true, true);
    const target = h.globals.targets[0];
    h.response.instances = [instance(target.tip.x, target.tip.y)];
    if (!early) h.pending.response = undefined;
    h.globals.apply(h.globals.res, h.trackedFrame, true, false);
    const prepared = h.globals.latestTrackedResult!.preparedHands;
    const pose = prepared.get(0)!.pose;
    const frozenJoints = JSON.stringify(h.painter.state.smooth);
    assert.equal(isArFingerPoseBackFacing(pose.fingers[0]), !enabled);
    assert.equal(h.pending.targets![0].backFacing, !enabled);
    if (!early) {
      assert.equal(h.visible.at(-1)![0], false, "thumb geometry alone cannot paint without a current mask");
      h.pending.response = h.response;
      h.globals.complete();
      h.globals.apply(h.globals.res, h.trackedFrame, true, true);
    }
    assert.equal(h.visible.at(-1)![0], enabled);
    assert.equal(h.globals.segEvidence!.assignments.some(value => value.fingerId === 0), enabled);
    assert.equal(h.globals.latestTrackedResult!.preparedHands.get(0)!.pose, pose);
    assert.equal(JSON.stringify(h.painter.state.smooth), frozenJoints);
    assert.equal(h.identityUpdates, 1);
    assert.equal(h.response.capturedAt, 1000);
    const visibleCount = h.visible.length;
    h.clock.now = 1151;
    h.globals.apply(h.globals.res, h.trackedFrame, true, true);
    assert.equal(h.visible.length, visibleCount, "thumb option cannot extend the source evidence lifetime");
  }
});

test("actual projection excludes a currently back-facing mask before testing cross-finger collisions", () => {
  const fragment = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "currentSegClips");
  const sourceTargets = [
    { bindingId: "a", fingerId: 0, tip: { x: .3, y: .3 }, base: { x: .3, y: .4 } },
    { bindingId: "b", fingerId: 0, tip: { x: .32, y: .3 }, base: { x: .32, y: .4 } },
  ];
  const response: ArSegKeyframeResponse = { ...frame(), id: "collision", elapsedMs: 20, available: true, warnings: [],
    instances: [instance(.3, .3), instance(.32, .3)] };
  const assignments = assignArSegInstancesToFingers(sourceTargets, response.instances, response);
  assert.equal(assignments.length, 2);
  const globals = {
    clips: undefined as unknown as (targets: (typeof sourceTargets[number] & { backFacing?: boolean })[], identity: ArSegFrameIdentity) => Map<string, Map<number, unknown>>,
    segEvidence: { response, targets: sourceTargets, assignments, paths: new Map([[0, {}], [1, {}]]),
      runs: new Map(response.instances.map((value, index) => [index, getArSegMaskRunRectangles(value.mask)])) },
    segInstancesRef: { current: response.instances }, canvas: { width: 1000, height: 500 },
    performance: { now: () => 1040 }, isArSegEvidenceCurrent, calculateCoverVideoLayout,
    getArSegMaskProjection, getArSegProjectionConflicts, SEG_CONTOUR_ENABLED: false,
  };
  executeSource(`${fragment.node.getText(fragment.source)}\nglobalThis.clips = currentSegClips;`, globals);
  const moved = sourceTargets.map(target => ({ ...target, tip: { x: .31, y: .3 }, base: { x: .31, y: .4 } }));
  const current = frame({ sequence: 2, mediaTime: 1.033, capturedAt: 1033 });
  assert.equal(globals.clips(moved, current).size, 0);
  const visible = globals.clips(moved.map((target, index) => ({ ...target, backFacing: index === 0 })), current);
  assert.equal(visible.has("a"), false);
  assert.equal(visible.has("b"), true);
  assert.equal(response.capturedAt, 1000);
});

test("actual painter preserves curled-nail orientation under translation and same-frame repaint", () => {
  const normal = { x: 0, y: 0, z: 1 };
  const facing = 0.26;
  const dy = 0.1 * facing, dz = -0.05 * Math.sqrt(1 - facing * facing);
  const landmarks = hand(0.5).landmarks.map(point => ({ ...point }));
  landmarks[9] = { x: 0.5, y: 0.6, z: 0 };
  landmarks[10] = { x: 0.5, y: 0.5, z: 0 };
  landmarks[11] = { x: 0.5, y: 0.5 + dy, z: dz };
  landmarks[12] = { x: 0.5, y: 0.5 + 2 * dy, z: 2 * dz };
  const reference = computeFingerNailOrientation({
    mcp: landmarks[9], pip: landmarks[10], dip: landmarks[11], tip: landmarks[12],
  }, normal, { x: 1000, y: 500, z: 1000 });
  assert.ok(reference);
  const painter = currentPainter(undefined, false, undefined, reference);
  const observed: (FingerNailOrientation | null)[] = [];
  Object.assign(painter.globals, {
    fingerJointPoints,
    computeFingerNailOrientation: (...args: Parameters<typeof computeFingerNailOrientation>) => {
      const value = computeFingerNailOrientation(...args);
      observed.push(value);
      return value;
    },
    ema: (previous: number, value: number, alpha = 0.66) =>
      Number.isFinite(previous) ? previous * (1 - alpha) + value * alpha : value,
  });
  painter.run(undefined, 1, undefined, landmarks);
  const first = observed[2];
  assert.ok(first);
  assert.equal(first.facingCamera, true);
  for (const shift of [0.1, 0.2, 0.1, 0]) {
    observed.length = 0;
    const moved = landmarks.map(point => ({ ...point, x: point.x + shift }));
    const sequence = (painter.state.smoothingSequence[2] ?? 0) + 1;
    painter.run(undefined, sequence, undefined, moved);
    const current = observed[2];
    assert.ok(current);
    assert.equal(current.facingCamera, true);
    assert.ok(Math.abs(current.nailNormal.z - first.nailNormal.z) < 1e-12);
    assert.ok(Math.abs(current.curl - first.curl) < 1e-12);
    const before = JSON.stringify(painter.state.smooth);
    painter.run(undefined, sequence, undefined, moved);
    assert.equal(JSON.stringify(painter.state.smooth), before);
  }
  observed.length = 0;
  painter.run(undefined, 6, undefined, landmarks.map(point => ({ ...point, x: point.x + 0.15 })), { x: 150, y: 0 });
  assert.ok(observed[2]);
  assert.ok(Math.abs(observed[2].nailNormal.z - first.nailNormal.z) < 1e-12);
  assert.ok(Math.abs(observed[2].curl - first.curl) < 1e-12);
});

test("actual painter skips expired frames before changing geometry or building material", () => {
  const painter = currentPainter(undefined, false, "cpu");
  painter.globals.layerRebuildBudgetRef.current = 1;
  assert.equal(painter.run(undefined, 1, 850).some(Boolean), false);
  assert.equal(painter.cpuBuilds, 0);
  assert.equal(painter.drawnImages, 0);
  assert.ok(painter.state.geometrySequence.every(value => value === undefined));
  assert.equal(painter.depth, 0);
});

test("actual painter keeps a completed material cache but skips paint when its build crosses expiry", () => {
  const painter = currentPainter(undefined, false, "cpu");
  painter.globals.layerRebuildBudgetRef.current = 1;
  painter.clock.buildMs = 151;
  assert.equal(painter.run(undefined, 1, 1000).some(Boolean), false);
  assert.equal(painter.cpuBuilds, 1);
  assert.equal(painter.drawnImages, 0);
  assert.equal(painter.depth, 0);
  assert.ok(painter.layer.signature);
  assert.equal(painter.run(undefined, 2, 1151)[0], true);
  assert.equal(painter.cpuBuilds, 1, "the fresh frame reuses the completed protected material");
  assert.equal(painter.drawnImages, 1);
});

test("actual color painter covers the admitted mask without a second skeletal shape cut", () => {
  const painter = currentPainter();
  const path = {};
  const clips = new Map([[0, { path, transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } }]]);
  assert.equal(painter.run(clips)[0], true);
  assert.deepEqual(painter.fillPaths, [path]);
  assert.equal(painter.templateDraws, 0);
  assert.equal(painter.depth, 0);

  const legacy = currentPainter(undefined, false);
  assert.ok(legacy.run().every(Boolean));
  assert.equal(legacy.templateDraws, 5);
  assert.ok(legacy.fillPaths.every(path => path === undefined));
});

test("a late same-frame mask draws once available and repeat paints preserve temporal state", () => {
  const painter = currentPainter();
  painter.state.visibility.fill(0.6);
  painter.run(new Map(), 7);
  assert.equal(painter.state.smoothingSequence[0], 7);
  assert.equal(painter.state.visibilitySequence[0], undefined);
  assert.equal(painter.state.geometrySequence[0], undefined);
  const pointsBefore = JSON.stringify(painter.state.smooth);
  const clips = new Map([[0, { path: {}, transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } }]]);
  assert.equal(painter.run(clips, 7)[0], true);
  assert.equal(JSON.stringify(painter.state.smooth), pointsBefore);
  assert.equal(painter.state.visibilitySequence[0], 7);
  assert.equal(painter.state.geometrySequence[0], 7);
  const visibility = [...painter.state.visibility], geometry = painter.state.geometry[0];
  assert.equal(painter.run(clips, 7)[0], true);
  assert.deepEqual(painter.state.visibility, visibility);
  assert.equal(painter.state.geometry[0], geometry);
  painter.run(clips, 8);
  assert.equal(painter.state.smoothingSequence[0], 8);
  assert.equal(painter.state.geometrySequence[0], 8);
});

test("actual final-paint deadline clears synchronously if drawing consumes the remaining lifetime", () => {
  const found = arViewNode(node => ts.isIfStatement(node) && node.expression.getText() === "workerOverlayPainted" &&
    node.thenStatement.getText().includes("remainingMs"));
  for (const now of [1149, 1150, 1170]) {
    let cleared = 0;
    const timers: number[] = [];
    executeSource(found.node.getText(found.source), {
      workerOverlayPainted: true, frame: { observedAt: 1040 }, WORKER_OVERLAY_MAX_AGE_MS: 150,
      SEG_FUSION_ENABLED: true, segEvidence: { response: { capturedAt: 1000 } },
      performance: { now: () => now }, expireOverlay() { cleared++; },
      setTimeout(_callback: unknown, delay: number) { timers.push(delay); },
    });
    assert.equal(cleared, now >= 1150 ? 1 : 0);
    assert.deepEqual(timers, now < 1150 ? [1] : []);
  }
});

test("actual final-paint deadline clears an expired partial finger even without a completed draw", () => {
  const found = arViewNode(node => ts.isIfStatement(node) && node.expression.getText() === "workerOverlayPainted" &&
    node.thenStatement.getText().includes("remainingMs"));
  for (const now of [1149, 1150, 1170]) {
    let cleared = 0;
    executeSource(found.node.getText(found.source), {
      workerOverlayPainted: false, frame: { observedAt: 1000 }, WORKER_OVERLAY_MAX_AGE_MS: 150,
      performance: { now: () => now }, expireOverlay() { cleared++; },
    });
    assert.equal(cleared, now >= 1150 ? 1 : 0);
  }
});

test("actual texture painter keeps observed full surface when later evidence is partially occluded or expires", () => {
  const painter = currentPainter(undefined, true, "worker");
  const clip = { path: {}, transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, sourceSequence: 1,
    sourceRuns: [{ x: 480, y: 130, width: 40, height: 40 }] };
  painter.run(new Map([[0, clip]]));
  assert.equal(painter.state.geometry[0]?.width, 40);
  assert.equal(painter.state.geometry[0]?.length, 40);
  const fullGeometry = { ...painter.state.geometry[0] };
  painter.run(new Map([[0, { ...clip, sourceSequence: 2,
    sourceRuns: [{ x: 485, y: 132, width: 10, height: 12 }] }]]));
  assert.deepEqual(painter.state.geometry[0], fullGeometry);
  assert.equal(painter.run(new Map()).some(Boolean), false);
  assert.deepEqual(painter.state.geometry[0], fullGeometry);
});

test("actual ArView painter restores the mask clipping context after a normal color draw", () => {
  const painter = currentPainter();
  assert.equal(painter.run()[0], true);
  assert.equal(painter.depth, 0);
  assert.equal(painter.clipped, false);
});

test("flags-off painter preserves the permitted five-finger color path without segmentation masks", () => {
  const painter = currentPainter(undefined, false);
  assert.deepEqual(Array.from(painter.run()), [true, true, true, true, true]);
  assert.equal(painter.depth, 0);
  assert.equal(painter.clipped, false);
});

test("actual painter immediately hides a back-facing nail despite a previously visible smoothed score", () => {
  const orientation = computeFingerNailOrientation(openFinger, { x: 0, y: 0, z: 1 }, 1)!;
  assert.equal(orientation.facingCamera, false);
  const painter = currentPainter(undefined, true, undefined, orientation);
  painter.state.visibility.fill(1);
  assert.equal(painter.run()[0], false);
  assert.equal(painter.state.visibility[0], 0);
});

test("a missing mask withholds paint without erasing visibility before a fresh mask arrives", () => {
  const painter = currentPainter();
  painter.state.visibility.fill(1);
  assert.deepEqual(Array.from(painter.run(new Map())), [false, false, false, false, false]);
  assert.equal(painter.state.visibility[0], 1);
  assert.equal(painter.run()[0], true);
});

test("actual ArView painter restores clipping and nested saves after rendering exceptions", () => {
  for (const stage of ["fill", "material"] as const) {
    const painter = currentPainter(stage);
    assert.throws(() => painter.run(), /synthetic draw failure/);
    assert.equal(painter.depth, 0, `unbalanced Canvas state after ${stage}`);
    assert.equal(painter.clipped, false);
  }
});

test("actual painter accepts current calibration material but closes an old-calibration reply without replacing the new request", () => {
  const painter = currentPainter(undefined, true, "worker");
  assert.equal(painter.run()[0], false);
  assert.equal(painter.callbacks.length, 1);
  const oldVersion = painter.state.calibrationVersion;
  painter.state.calibrationVersion += 1;
  painter.run();
  assert.equal(painter.callbacks.length, 2);
  const currentToken = painter.layer.pendingToken;
  let oldClosed = 0;
  const staleBitmap = { close() { oldClosed += 1; } };
  painter.callbacks[0]({ bitmap: staleBitmap });
  assert.equal(oldClosed, 1);
  assert.equal(painter.layer.bitmap, undefined);
  assert.equal(painter.layer.pendingToken, currentToken);
  assert.equal(painter.drawnImages, 0);
  const currentBitmap = { close() {} };
  painter.callbacks[1]({ bitmap: currentBitmap });
  assert.equal(painter.layer.bitmap, currentBitmap);
  assert.equal(painter.layer.pendingToken, undefined);
  assert.equal(painter.run()[0], true);
  assert.equal(painter.drawnImages, 1);
  assert.equal(painter.state.calibrationVersion, oldVersion + 1);
  assert.equal(painter.depth, 0);
  assert.equal(painter.clipped, false);
});

test("actual painter's deferred CPU job expires on calibration changes and a new job remains executable", () => {
  const painter = currentPainter(undefined, true, "cpu");
  painter.run();
  const staleJob = painter.cpuJob;
  assert.ok(staleJob);
  assert.equal(staleJob.isCurrent(), true);
  painter.state.calibrationVersion += 1;
  assert.equal(staleJob.isCurrent(), false);
  if (staleJob.isCurrent()) staleJob.run();
  assert.equal(painter.cpuBuilds, 0);
  painter.run();
  const currentJob = painter.cpuJob;
  assert.ok(currentJob);
  assert.notEqual(currentJob, staleJob);
  assert.equal(currentJob.isCurrent(), true);
  currentJob.run();
  assert.equal(painter.cpuBuilds, 1);
  assert.equal(painter.run()[0], true);
  assert.equal(painter.drawnImages, 1);
  assert.equal(painter.depth, 0);
});

test("another finger's calibration preserves a deferred CPU job but its own edit expires it", () => {
  const painter = currentPainter(undefined, true, "cpu");
  painter.run();
  const pending = painter.cpuJob;
  assert.ok(pending);
  painter.state.fingerCalibrationVersions[4]++;
  assert.equal(pending.isCurrent(), true);
  pending.run();
  assert.equal(painter.run()[0], true);
  assert.equal(painter.cpuBuilds, 1);
  painter.state.fingerCalibrationVersions[0]++;
  assert.equal(pending.isCurrent(), false);
  painter.layer.builtAt = 0;
  assert.equal(painter.run()[0], false);
  const replacement = painter.cpuJob;
  assert.ok(replacement);
  assert.notEqual(replacement, pending);
  assert.equal(replacement.isCurrent(), true);
  replacement.run();
  assert.equal(painter.run()[0], true);
  assert.equal(painter.cpuBuilds, 2);
  assert.equal(painter.depth, 0);
});

test("CPU material snapshots replace and release the prior bitmap after a successful build", () => {
  const painter = currentPainter(undefined, true, "cpu");
  let closed = 0;
  const bitmaps = [{ close() { closed++; } }, { close() { closed++; } }];
  let transfers = 0;
  painter.layer.canvas.transferToImageBitmap = () => bitmaps[transfers++];
  painter.run();
  painter.cpuJob!.run();
  assert.equal(painter.layer.bitmap, bitmaps[0]);
  assert.equal(painter.run()[0], true);
  assert.equal(transfers, 1);
  assert.equal(closed, 0);
  painter.state.calibrationVersion++;
  painter.layer.builtAt = 0;
  painter.run();
  painter.cpuJob!.run();
  assert.equal(painter.layer.bitmap, bitmaps[1]);
  assert.equal(transfers, 2);
  assert.equal(closed, 1);
  assert.equal(painter.run()[0], true);
  assert.equal(painter.depth, 0);
});

test("CPU material keeps its existing bitmap if snapshot creation fails", () => {
  const painter = currentPainter(undefined, true, "cpu");
  let closed = 0;
  const previous = { close() { closed++; } };
  painter.layer.bitmap = previous;
  painter.layer.canvas.transferToImageBitmap = () => { throw Error("snapshot failed"); };
  painter.run();
  assert.throws(() => painter.cpuJob!.run(), /snapshot failed/);
  assert.equal(painter.layer.bitmap, previous);
  assert.equal(painter.layer.drawnWidth, 0);
  assert.equal(closed, 0);
  assert.equal(painter.run()[0], false);
});

test("actual clip admission expires the original mask and the painter immediately withholds that finger", () => {
  const fragment = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "currentSegClips");
  const targets = buildArSegFingerTargets([{ bindingId: "paint-binding", landmarks: hand(0.5).landmarks }]);
  const response: ArSegKeyframeResponse = {
    id: "seg-1-1", ...frame(), available: true, elapsedMs: 20, warnings: [],
    instances: [instance(targets[0].tip.x, targets[0].tip.y)],
  };
  const assignments = assignArSegInstancesToFingers(targets, response.instances, response);
  assert.equal(assignments.length, 1);
  const clock = { now: 1020 };
  const globals = {
    clips: undefined as unknown as (currentTargets: typeof targets, frame: ArSegFrameIdentity) => Map<string, Map<number, unknown>>,
    segEvidence: { response, assignments, targets, paths: new Map([[0, {}]]),
      runs: new Map([[0, getArSegMaskRunRectangles(response.instances[0].mask)]]) },
    segInstancesRef: { current: response.instances },
    canvas: { width: 390, height: 844 }, performance: { now: () => clock.now },
    isArSegEvidenceCurrent, calculateCoverVideoLayout, getArSegMaskProjection, getArSegProjectionConflicts,
    SEG_CONTOUR_ENABLED: false,
  };
  executeSource(`${fragment.node.getText(fragment.source)}\nglobalThis.clips = currentSegClips;`, globals);
  const painter = currentPainter();
  const fresh = globals.clips(targets, frame({ sequence: 2, mediaTime: 1.02, capturedAt: 1020 }));
  assert.equal(painter.run(fresh.get("paint-binding"))[0], true);
  clock.now = 1151;
  const expired = globals.clips(targets, frame({ sequence: 6, mediaTime: 1.15, capturedAt: 1150 }));
  assert.equal(expired.size, 0);
  assert.equal(painter.run(expired.get("paint-binding") ?? new Map()).some(Boolean), false);
  assert.equal(globals.segInstancesRef.current.length, 0);
  assert.equal(response.capturedAt, 1000);
  assert.equal(painter.depth, 0);
  assert.equal(painter.clipped, false);
});

test("actual clip admission pauses moving cross-hand collisions and restores separated targets", () => {
  const fragment = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "currentSegClips");
  const targets = [
    { bindingId: "first", fingerId: 0, tip: { x: .3, y: .3 }, base: { x: .3, y: .4 } },
    { bindingId: "second", fingerId: 0, tip: { x: .32, y: .3 }, base: { x: .32, y: .4 } },
    { bindingId: "first", fingerId: 1, tip: { x: .6, y: .3 }, base: { x: .6, y: .4 } },
  ];
  const instances = targets.map(t => instance(t.tip.x, t.tip.y));
  const response = { ...frame(), instances, available: true };
  const globals = {
    clips: undefined as unknown as (currentTargets: typeof targets, current: ArSegFrameIdentity) => Map<string, Map<number, unknown>>,
    segEvidence: { response, targets, assignments: targets.map((t, i) => ({ ...t, instanceIndex: i, instance: instances[i] })),
      paths: new Map(instances.map((_, i) => [i, {}])),
      runs: new Map(instances.map((v, i) => [i, getArSegMaskRunRectangles(v.mask)])) },
    segInstancesRef: { current: instances }, canvas: { width: 390, height: 844 },
    performance: { now: () => 1050 }, isArSegEvidenceCurrent, calculateCoverVideoLayout,
    getArSegMaskProjection, getArSegProjectionConflicts, SEG_CONTOUR_ENABLED: false,
  };
  executeSource(`${fragment.node.getText(fragment.source)}\nglobalThis.clips = currentSegClips;`, globals);
  const current = frame({ sequence: 2, mediaTime: 1.05, capturedAt: 1050 });
  const moved = targets.map((t, i) => i < 2 ? { ...t, tip: { x: .31, y: .3 }, base: { x: .31, y: .4 } } : t);
  const collided = globals.clips(moved, current);
  assert.equal(collided.get("first")?.has(0) ?? false, false);
  assert.equal(collided.get("second")?.has(0) ?? false, false);
  assert.equal(collided.get("first")?.has(1), true);
  const separated = globals.clips(targets, current);
  assert.equal(separated.get("first")?.size, 2);
  assert.equal(separated.get("second")?.size, 1);
  assert.equal(response.capturedAt, 1000);
});

test("actual continuous clip admission catches edge-only cross-hand collisions and keeps source expiry", () => {
  const fragment = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "currentSegClips");
  const targets = [
    { bindingId: "first", fingerId: 0, tip: { x: .3, y: .3 }, base: { x: .3, y: .4 } },
    { bindingId: "second", fingerId: 0, tip: { x: .32, y: .3 }, base: { x: .32, y: .4 } },
    { bindingId: "first", fingerId: 1, tip: { x: .6, y: .3 }, base: { x: .6, y: .4 } },
  ];
  const instances = targets.map(t => ({ ...instance(t.tip.x, t.tip.y), contour: [[
    { x: t.tip.x * 1000 - 5, y: 145 }, { x: t.tip.x * 1000 + 5, y: 145 },
    { x: t.tip.x * 1000 + 5, y: 155 }, { x: t.tip.x * 1000 - 5, y: 155 },
  ]] }));
  const response = { ...frame(), instances, available: true };
  const clock = { now: 1050 };
  const globals = {
    clips: undefined as unknown as (currentTargets: typeof targets, current: ArSegFrameIdentity) => Map<string, Map<number, unknown>>,
    segEvidence: { response, targets, assignments: targets.map((t, i) => ({ ...t, instanceIndex: i, instance: instances[i] })),
      paths: new Map(instances.map((_, i) => [i, {}])),
      runs: new Map(instances.map((v, i) => [i, getArSegMaskRunRectangles(v.mask)])) },
    segInstancesRef: { current: instances }, canvas: { width: 1000, height: 500 },
    performance: { now: () => clock.now }, isArSegEvidenceCurrent, calculateCoverVideoLayout,
    getArSegMaskProjection, getArSegProjectionConflicts, SEG_CONTOUR_ENABLED: true,
  };
  executeSource(`${fragment.node.getText(fragment.source)}\nglobalThis.clips = currentSegClips;`, globals);
  const current = frame({ sequence: 2, mediaTime: 1.05, capturedAt: 1050 });
  // Binary masks only touch; the actual continuous paths overlap by two source pixels.
  const moved = targets.map((t, i) => i < 2 ? {
    ...t, tip: { x: i ? .314 : .306, y: .3 }, base: { x: i ? .314 : .306, y: .4 },
  } : t);
  const collided = globals.clips(moved, current);
  assert.equal(collided.get("first")?.has(0) ?? false, false);
  assert.equal(collided.get("second")?.has(0) ?? false, false);
  assert.equal(collided.get("first")?.has(1), true);
  globals.SEG_CONTOUR_ENABLED = false;
  assert.equal(globals.clips(moved, current).get("first")?.size, 2);
  assert.equal(globals.clips(moved, current).get("second")?.size, 1);
  globals.SEG_CONTOUR_ENABLED = true;
  const separated = globals.clips(targets, current);
  assert.equal(separated.get("first")?.size, 2);
  assert.equal(separated.get("second")?.size, 1);
  clock.now = 1151;
  assert.equal(globals.clips(targets, frame({ sequence: 3, mediaTime: 1.151, capturedAt: 1151 })).size, 0);
  assert.equal(response.capturedAt, 1000);
  assert.equal(globals.segInstancesRef.current.length, 0);
});

test("actual hand-binding callback synchronizes the page fits before editing the new target", () => {
  const { source, node } = arViewNode(node => ts.isIfStatement(node) &&
    ts.isPrefixUnaryExpression(node.expression) && ts.isPropertyAccessExpression(node.expression.operand) &&
    ts.isIdentifier(node.expression.operand.expression) && node.expression.operand.expression.text === "calibrationBindingRef");
  const page = ts.createSourceFile("page.tsx", readFileSync(new URL("../src/app/ar-tryon/page.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let pageCallback: ts.ArrowFunction | undefined;
  function visitPage(node: ts.Node) {
    if (ts.isJsxAttribute(node) && node.name.getText(page) === "onCalibrationChange" &&
        node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression &&
        ts.isArrowFunction(node.initializer.expression)) pageCallback = node.initializer.expression;
    ts.forEachChild(node, visitPage);
  }
  visitPage(page);
  assert.ok(pageCallback);
  type Fit = { lengthScale: number; widthScale: number; rootOffset: number; sideOffset: number; rotationOffset: number };
  const fit = { lengthScale: 1.4, widthScale: 1.2, rootOffset: 0.1, sideOffset: 0.05, rotationOffset: 0.2 };
  const first = createArHandRenderState<never, Fit>("first");
  first.calibration.adjustments = [fit];
  const second = createArHandRenderState<never, Fit>("second");
  const controls = { fits: [] as Fit[] };
  const pageGlobals = {
    callback: undefined as unknown as (calibration: { scale: number; offset: number; adjustments: Fit[] }) => void,
    setNailFits(fits: Fit[]) { controls.fits = fits; },
  };
  executeSource(`globalThis.callback = ${pageCallback.getText(page)};`, pageGlobals);
  const globals = {
    state: first, calibrationBindingRef: { current: null as string | null },
    calibrationChangeRef: { current: pageGlobals.callback },
  };
  executeSource(node.getText(source), globals);
  assert.deepEqual({ ...controls.fits[0] }, fit);
  globals.calibrationBindingRef.current = null;
  globals.state = second;
  executeSource(node.getText(source), globals);
  assert.equal(globals.calibrationBindingRef.current, "second");
  assert.deepEqual({ ...controls.fits[0] }, {
    lengthScale: 1, widthScale: 1, rootOffset: 0, sideOffset: 0, rotationOffset: 0,
  });
  assert.deepEqual({ ...first.calibration.adjustments[0] }, fit);
  assert.deepEqual(Array.from(first.fingerCalibrationVersions), [0, 0, 0, 0, 0]);
  assert.equal(second.calibration.scale, 1);
});

test("actual same-source layout reset preserves identity and calibration while clearing source evidence", () => {
  const reset = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "resetTrackingGeometry");
  const resize = arViewNode(node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
    node.expression.text === "resetTrackingGeometry" && node.arguments.length === 1 &&
    ts.isCallExpression(node.arguments[0]) && ts.isIdentifier(node.arguments[0].expression) &&
    node.arguments[0].expression.text === "Boolean");
  const resizeStatement = resize.node.parent.parent.parent;
  assert.ok(ts.isIfStatement(resizeStatement));
  const tracker = createArHandIdentityTracker();
  const original = tracker.update({ mediaTime: 1, hands: [hand(0.5)] }).assignments[0];
  const state = createArHandRenderState(original.bindingId);
  state.calibration.scale = 1.4;
  state.smooth[0].tip.x = 0.2;
  let retired = 0;
  const globals = {
    trackingEpoch: 1, lastSourceFrameAt: 1000, lastHandBboxAtRef: { current: 1000 }, activeRoiRequest: {},
    clearSegRequest() {}, segWorkerRef: { current: { terminate() {} } },
    pendingSeg: undefined, signal: { aborted: false },
    segEvidence: {}, currentSegFrame: {}, lastSegAcceptedSequence: 1, lastSegKeyframeAt: 1000,
    handStatesRef: { current: new Map([[state.bindingId, state]]) },
    resetArHandRenderGeometry, identityTracker: tracker,
    handRecoverySelector: { reset() {} },
    retireHandBinding(bindingId: string) { retired += 1; globals.handStatesRef.current.delete(bindingId); },
    lastAcceptedMediaTime: 1, trackingLayout: "390:844:1000:500", segInstancesRef: { current: [] },
    deferredCpuMaterialRef: { current: null }, materialPipelineRef: { current: null },
    fitGuideRef: { current: {} }, fitDragRef: { current: {} },
    cw: 844, ch: 390, cvs: { width: 390, height: 844 }, frame: { width: 1000, height: 500 }, repaint: false,
    latestTrackedResult: {},
  };
  executeSource(`${reset.node.getText(reset.source)}\n(()=>{${resizeStatement.getText(resize.source)}})();`, globals);
  assert.equal(retired, 0);
  assert.equal(state.active, true);
  assert.equal(state.calibration.scale, 1.4);
  assert.equal(Number.isNaN(state.smooth[0].tip.x), true);
  assert.equal(globals.segEvidence, undefined);
  assert.equal(globals.currentSegFrame, undefined);
  assert.equal(globals.latestTrackedResult, undefined);
  assert.equal(globals.trackingEpoch, 2);
  assert.equal(globals.cvs.width, 844);
  assert.equal(tracker.update({ mediaTime: 1.033, hands: [hand(0.5)] }).assignments[0].bindingId, original.bindingId);
});

test("geometry reset retains an idle segmentation worker but terminates in-flight work and closed sessions", () => {
  const reset = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "resetTrackingGeometry");
  for (const sent of [undefined, false, true]) for (const aborted of [false, true]) {
    let terminated = 0, closed = 0;
    const worker = { terminate() { terminated++; } };
    const globals = {
      reset: undefined as unknown as () => void,
      trackingEpoch: 2, lastSourceFrameAt: 1000, lastHandBboxAtRef: { current: 1000 }, activeRoiRequest: {},
      pendingSeg: sent === undefined ? undefined : { sent, bitmap: { close() { closed++; } } },
      clearSegRequest() { globals.pendingSeg?.bitmap.close(); globals.pendingSeg = undefined; },
      signal: { aborted }, segWorkerRef: { current: worker as typeof worker | null },
      segEvidence: {}, currentSegFrame: {}, lastSegAcceptedSequence: 1, lastSegKeyframeAt: 1000,
      handStatesRef: { current: new Map() }, resetArHandRenderGeometry,
      identityTracker: { reset() {} }, handRecoverySelector: { reset() {} }, retireHandBinding() {},
      lastAcceptedMediaTime: 1, trackingLayout: "390:844:1000:500", segInstancesRef: { current: [{}] },
      deferredCpuMaterialRef: { current: null }, materialPipelineRef: { current: null },
      fitGuideRef: { current: {} }, fitDragRef: { current: {} }, latestTrackedResult: {},
    };
    executeSource(`${reset.node.getText(reset.source)}\nglobalThis.reset = resetTrackingGeometry;`, globals);
    globals.reset();
    assert.equal(terminated, sent || aborted ? 1 : 0);
    assert.equal(globals.segWorkerRef.current, sent || aborted ? null : worker);
    assert.equal(closed, sent === undefined ? 0 : 1);
    assert.equal(globals.pendingSeg, undefined);
    assert.equal(globals.trackingEpoch, 3);
    assert.equal(globals.segEvidence, undefined);
    assert.equal(globals.currentSegFrame, undefined);
    assert.equal(globals.latestTrackedResult, undefined);
    assert.equal(globals.segInstancesRef.current.length, 0);
  }
});

/** Execute the current ROI request/callback branch without a camera, pixels or model. */
function currentRoiFallback(captureMs: number, hold = false) {
  const { source, node } = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "sendRoiFallback");
  const presenter = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "presentLegacyResult");
  const clock = { now: 1000 };
  const video = { videoWidth: 1000, videoHeight: 500, currentTime: 1 };
  type RoiResult = { multiHandLandmarks: ReturnType<typeof hand>["landmarks"][]; multiHandedness: { label: string }[] };
  const result: RoiResult = { multiHandLandmarks: [hand(0.5).landmarks], multiHandedness: [{ label: "Right" }] };
  let emit = () => {};
  let finish = () => {};
  let sent = 0;
  class RoiHands {
    callback?: (result: RoiResult) => void;
    setOptions() {}
    onResults(callback: (result: RoiResult) => void) { this.callback = callback; }
    close() {}
    send() {
      sent++;
      emit = () => this.callback?.(result);
      if (hold) return new Promise<void>(resolve => { finish = resolve; });
      emit();
      return Promise.resolve();
    }
  }
  const applied: { frame: { mediaTime: number; observedAt: number; width: number; height: number } }[] = [];
  const failures = { count: 0, expired: 0 };
  const canvas = { width: 0, height: 0, getContext: () => ({
    drawImage() { clock.now += captureMs; video.currentTime += captureMs / 1000; },
  }) };
  const globals = {
    run: undefined as unknown as () => Promise<void>,
    lastHandBboxRef: { current: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 } },
    currentSegFrame: undefined, segEvidence: undefined, isArSegEvidenceCurrent,
    performance: { now: () => clock.now },
    segBootstrapBox() { throw new Error("unexpected segmentation bootstrap"); },
    video, expandRoi, window: { Hands: RoiHands }, roiTrackerRef: { current: null as RoiHands | null },
    resolveMediaPipeHandsAsset: () => "synthetic-unused", session: { own() {} }, bindMediaPipeHandsResults,
    preview: { isCurrent: () => true }, activePreviewTicket: {},
    activeRoiRequest: null as RoiRequestSnapshot | null, trackingEpoch: 1,
    activeHandRecoveryCapture: null,
    ROI_TRACKING_ENABLED: false, twoHandRef: { current: false },
    handRecoverySelector: { reset() {} },
    isRoiRequestCurrent, createRoiRequestSnapshot, remapLandmarks, roiSanity,
    applyResults(_result: unknown, frame: typeof applied[number]["frame"]) { applied.push({ frame }); },
    legacyResultFailed: false, traceFrame: false, consecutiveErrors: 0,
    onTrackingError() { failures.count++; }, expireOverlay() { failures.expired++; },
    legacySequence: 0, roiCanvasRef: { current: null }, document: { createElement: () => canvas },
  };
  executeSource(`${presenter.node.getText(presenter.source)}\n${node.getText(source)}\nrun = sendRoiFallback;`, globals);
  return { globals, clock, applied, failures, run: () => globals.run(), emit: () => emit(), finish: () => finish(), sent: () => sent };
}

test("actual Hands listener contains a render failure and accepts the next source result", () => {
  const presenter = arViewNode(node => ts.isFunctionDeclaration(node) && node.name?.text === "presentLegacyResult");
  const registration = arViewNode(node => ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) && node.expression.text === "bindMediaPipeHandsResults" &&
    node.arguments[0]?.getText() === "tracker");
  let listener: (result: unknown) => void = () => { throw new Error("listener not registered"); };
  const counters = { applied: 0, errors: 0, expired: 0 };
  const globals = {
    bindMediaPipeHandsResults,
    tracker: { onResults(callback: typeof listener) { listener = callback; } },
    legacyConfiguring: false, activeLegacyFrame: {}, activePreviewTicket: {},
    preview: { isCurrent: () => true }, legacyResultFailed: false, traceFrame: false, consecutiveErrors: 0,
    ROI_TRACKING_ENABLED: false, twoHandRef: { current: false },
    applyResults() { if (++counters.applied === 1) throw new Error("synthetic render failure"); },
    onTrackingError() { counters.errors++; }, expireOverlay() { counters.expired++; },
  };
  executeSource(`${presenter.node.getText(presenter.source)}\n${registration.node.getText(registration.source)};`, globals);
  assert.doesNotThrow(() => listener({}));
  assert.equal(globals.legacyResultFailed, true);
  assert.equal(counters.errors, 1);
  assert.equal(counters.expired, 1);
  globals.legacyResultFailed = false;
  assert.doesNotThrow(() => listener({}));
  assert.equal(globals.legacyResultFailed, false);
  assert.equal(counters.applied, 2);
  assert.equal(counters.errors, 1);
  globals.legacyConfiguring = true;
  listener({});
  assert.equal(counters.applied, 2);
});

test("actual ROI result callback contains drawing errors and releases its in-flight request", async () => {
  const runtime = currentRoiFallback(20);
  runtime.globals.applyResults = () => { throw new Error("synthetic ROI draw failure"); };
  await runtime.run();
  assert.equal(runtime.globals.legacyResultFailed, true);
  assert.equal(runtime.failures.count, 1);
  assert.equal(runtime.failures.expired, 1);
  assert.equal(runtime.globals.activeRoiRequest, null);
});

test("actual ROI capture time counts toward expiry and keeps the pre-capture source timestamp", async () => {
  const slow = currentRoiFallback(151);
  await slow.run();
  assert.equal(slow.sent(), 1);
  assert.equal(slow.applied.length, 0, "pixel capture alone exhausted the 150ms source age");
  assert.equal(slow.globals.activeRoiRequest, null);
  const fresh = currentRoiFallback(40);
  await fresh.run();
  assert.equal(fresh.applied.length, 1);
  assert.equal(fresh.applied[0].frame.mediaTime, 1);
  assert.equal(fresh.applied[0].frame.observedAt, 1000);
  assert.equal(fresh.applied[0].frame.width, 1000);
  assert.equal(fresh.applied[0].frame.height, 500);
  assert.equal(fresh.globals.video.currentTime, 1.04);
  assert.equal(fresh.globals.activeRoiRequest, null);
});

test("actual ROI callback rejects replaced epochs and changed source dimensions", async () => {
  for (const mutation of ["epoch", "width", "height"] as const) {
    const runtime = currentRoiFallback(20, true);
    const work = runtime.run();
    assert.equal(runtime.sent(), 1);
    if (mutation === "epoch") runtime.globals.trackingEpoch++;
    if (mutation === "width") runtime.globals.video.videoWidth++;
    if (mutation === "height") runtime.globals.video.videoHeight++;
    runtime.emit(); runtime.finish(); await work;
    assert.equal(runtime.applied.length, 0, mutation);
    assert.equal(runtime.globals.activeRoiRequest, null);
  }
});

test("actual ROI completion clears only the request it started", async () => {
  const runtime = currentRoiFallback(20, true);
  const work = runtime.run();
  const original = runtime.globals.activeRoiRequest;
  assert.ok(original);
  const replacement = createRoiRequestSnapshot({ ...original, capturedAt: 1020, mediaTime: 1.02, epoch: 2 });
  assert.ok(replacement);
  runtime.globals.activeRoiRequest = replacement;
  runtime.globals.trackingEpoch = 2;
  runtime.finish(); await work;
  assert.equal(runtime.globals.activeRoiRequest, replacement);
});

test("two-hand recovery scans the same captured frame and merges one isolated ROI result", () => {
  const { source, node } = arViewNode(n => ts.isFunctionDeclaration(n) && n.name?.text === "sendFrame");
  const body = node.getText(source);
  assert.match(body, /ROI_TRACKING_ENABLED && twoHandRef\.current/);
  assert.match(body, /handRecoverySelector\.update\(/);
  assert.match(body, /context\.drawImage\(input, 0, 0\)/);
  assert.doesNotMatch(body, /context\.drawImage\(video, 0, 0\)/);
  assert.match(body, /tracker\.send\(\{ image: input as HTMLVideoElement \}\)/);
  assert.match(body, /recoverMissingHand\(snapshot, frame, recoveryTarget\.box\)/);
  assert.match(body, /mergeArHandRecovery\(primaryHands/);
  assert.match(body, /presentLegacyResult\(combined, frame\)/);
});
