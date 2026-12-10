import assert from "node:assert/strict";
import test from "node:test";
import {
  arHandFingerKey,
  createArHandRenderState,
  getArHandFingerCalibrationVersion,
  resetArHandRenderGeometry,
  retireArHandRenderState,
  updateArHandCalibration,
} from "../src/lib/ar-hand-render-state.ts";

test("each hand and finger own independent smoothing, geometry and material slots", () => {
  const first = createArHandRenderState<object, object>("first");
  const second = createArHandRenderState<object, object>("second");
  first.smooth[0].tip.x = 0.3;
  first.smooth[0].mcp.x = 0.4;
  first.layers[0] = {};
  first.visibility[0] = 1;
  first.surfaces[0] = { minX: -1, maxX: 1, minY: -1, maxY: 0.5, sequence: 1 };
  assert.ok(Number.isNaN(second.smooth[0].tip.x));
  assert.ok(Number.isNaN(first.smooth[1].tip.x));
  assert.ok(Number.isNaN(second.smooth[0].mcp.x));
  assert.ok(Number.isNaN(first.smooth[1].mcp.x));
  assert.equal(second.layers[0], null);
  assert.equal(second.surfaces[0], undefined);
  assert.ok(Number.isNaN(second.visibility[0]));
  assert.notEqual(arHandFingerKey(first.bindingId, 0), arHandFingerKey(second.bindingId, 0));
});

test("retirement invalidates callbacks before closing each resource exactly once", () => {
  const state = createArHandRenderState<{ id: number }, object>("old");
  state.layers[0] = { id: 1 };
  state.layers[4] = { id: 2 };
  state.surfaces[0] = { minX: -1, maxX: 1, minY: -1, maxY: 0.5, sequence: 1 };
  state.calibration = { scale: 1.3, offset: 0.2, adjustments: [{}] };
  const released: number[] = [];
  const release = (layer: { id: number }) => {
    assert.equal(state.active, false);
    released.push(layer.id);
  };
  retireArHandRenderState(state, release);
  retireArHandRenderState(state, release);
  assert.deepEqual(released, [1, 2]);
  assert.deepEqual(state.layers, [null, null, null, null, null]);
  assert.ok(state.surfaces.every(value => value === undefined));
  assert.deepEqual(state.calibration, { scale: 1, offset: 0 });
});

test("reacquisition starts without previous calibration or visibility", () => {
  const old = createArHandRenderState<object, object>("old");
  old.calibration.scale = 1.5;
  old.visibility.fill(1);
  retireArHandRenderState(old, () => {});
  const current = createArHandRenderState<object, object>("new");
  assert.equal(current.calibration.scale, 1);
  assert.ok(current.visibility.every(Number.isNaN));
  assert.equal(current.orientation, "none");
});

test("finger keys reject invalid indices", () => {
  for (const finger of [-1, 5, NaN, 0.5]) {
    assert.throws(() => arHandFingerKey("hand", finger), RangeError);
  }
});

test("layout resets keep the same hand calibration and invalidate display geometry", () => {
  const state = createArHandRenderState<object, { widthScale: number }>("same-source");
  const adjustments = [{ widthScale: 1.4 }];
  state.calibration = { scale: 1.4, offset: 0.1, adjustments };
  state.smooth[0].tip.x = 0.3;
  state.smooth[0].mcp = { x: 0.4, y: 0.5, z: 0.6 };
  state.visibility.fill(1);
  state.surfaces[0] = { minX: -1, maxX: 1, minY: -1, maxY: 0.5, sequence: 1 };
  state.smoothingSequence.fill(10);
  state.visibilitySequence.fill(10);
  state.geometrySequence.fill(10);
  state.orientation = "palm";
  resetArHandRenderGeometry(state);
  assert.equal(state.active, true);
  assert.equal(state.bindingId, "same-source");
  assert.equal(state.calibration.adjustments, adjustments);
  assert.equal(state.calibration.scale, 1.4);
  assert.ok(state.visibility.every(Number.isNaN));
  assert.ok(state.surfaces.every(value => value === undefined));
  assert.ok(state.smoothingSequence.every(value => value === undefined));
  assert.ok(state.visibilitySequence.every(value => value === undefined));
  assert.ok(state.geometrySequence.every(value => value === undefined));
  assert.ok(Number.isNaN(state.smooth[0].tip.x));
  assert.ok(Object.values(state.smooth[0].mcp).every(Number.isNaN));
  assert.equal(state.orientation, "none");
});

test("hidden-hand geometry resets retain orientation hysteresis", () => {
  const state = createArHandRenderState<object, object>("hand");
  state.orientation = "palm";
  state.orientationCandidate = { orientation: "palm", frames: 5 };
  state.palmDepth = 0.1;
  resetArHandRenderGeometry(state, true);
  assert.equal(state.orientation, "palm");
  assert.equal(state.orientationCandidate.frames, 5);
  assert.equal(state.palmDepth, 0.1);
});

test("each single-finger calibration field invalidates only that finger", () => {
  const defaults = { lengthScale: 1, widthScale: 1, rootOffset: 0, sideOffset: 0, rotationOffset: 0 };
  for (const field of Object.keys(defaults) as (keyof typeof defaults)[]) {
    for (let finger = 0; finger < 5; finger++) {
      const state = createArHandRenderState<never, typeof defaults>("hand");
      const other = createArHandRenderState<never, typeof defaults>("other");
      state.calibration.adjustments = Array.from({ length: 5 }, () => ({ ...defaults }));
      const adjustments = state.calibration.adjustments.map((fit, index) => ({
        ...fit, ...(index === finger ? { [field]: fit[field] + 0.1 } : {}),
      }));
      updateArHandCalibration(state, { scale: 1, offset: 0, adjustments });
      assert.equal(state.calibrationVersion, 0);
      for (let index = 0; index < 5; index++) {
        assert.equal(getArHandFingerCalibrationVersion(state, index), index === finger ? 1 : 0);
        assert.equal(getArHandFingerCalibrationVersion(other, index), 0);
      }
      assert.equal(state.calibration.adjustments, adjustments);
    }
  }
});

test("equivalent fit objects preserve material versions and global edits invalidate all fingers", () => {
  const state = createArHandRenderState<never, { widthScale: number }>("hand");
  state.calibration.adjustments = Array.from({ length: 5 }, () => ({ widthScale: 1 }));
  const versions = () => Array.from({ length: 5 }, (_, finger) => getArHandFingerCalibrationVersion(state, finger));
  updateArHandCalibration(state, { scale: 1, offset: 0, adjustments: state.calibration.adjustments.map(fit => ({ ...fit })) });
  assert.deepEqual(versions(), [0, 0, 0, 0, 0]);
  updateArHandCalibration(state, { ...state.calibration, adjustments: state.calibration.adjustments!.map((fit, finger) => ({ widthScale: fit.widthScale + (finger === 2 ? 0.2 : 0) })) });
  assert.deepEqual(versions(), [0, 0, 1, 0, 0]);
  updateArHandCalibration(state, { ...state.calibration, scale: 1.2 });
  assert.deepEqual(versions(), [1, 1, 2, 1, 1]);
  updateArHandCalibration(state, { ...state.calibration, offset: 0.1 });
  assert.deepEqual(versions(), [2, 2, 3, 2, 2]);
  resetArHandRenderGeometry(state);
  assert.deepEqual(versions(), [2, 2, 3, 2, 2]);
  updateArHandCalibration(state, { scale: 1.2, offset: 0.1 });
  assert.deepEqual(versions(), [3, 3, 4, 3, 3]);
  retireArHandRenderState(state, () => {});
  const retiredVersions = versions();
  updateArHandCalibration(state, { scale: 2, offset: 1 });
  assert.deepEqual(versions(), retiredVersions);
  assert.deepEqual(state.calibration, { scale: 1, offset: 0 });
});
