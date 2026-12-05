import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { createArHandRenderState, getArHandFingerCalibrationVersion, updateArHandCalibration } from "../src/lib/ar-hand-render-state.ts";

interface Fit {
  lengthScale: number;
  widthScale: number;
  rootOffset: number;
  sideOffset?: number;
  rotationOffset?: number;
}
type State = ReturnType<typeof createArHandRenderState<never, Fit>>;
type Calibration = { scale: number; offset: number; adjustments: Fit[] };

function initialize(state: State, notify = true): Calibration | undefined {
  const source = ts.createSourceFile("ArView.tsx", readFileSync("src/components/ArView.tsx", "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const statements: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isIfStatement(node) && node.expression.getText(source) === "!calibrationBindingRef.current") statements.push(node.getText(source));
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(statements.length, 1);
  let calibration: Calibration | undefined;
  const callback = (value: Calibration) => { calibration = value; };
  const globals = { state, calibrationBindingRef: { current: null as string | null }, calibrationChangeRef: { current: notify ? callback : undefined } };
  const code = ts.transpileModule(statements[0], { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  runInNewContext(code, globals);
  assert.equal(globals.calibrationBindingRef.current, state.bindingId);
  return calibration;
}
const versions = (state: State) => Array.from({ length: 5 }, (_, finger) => getArHandFingerCalibrationVersion(state, finger));

test("a reacquired hand has explicit effective defaults before the first material signature", () => {
  const state = createArHandRenderState<never, Fit>("reacquired");
  const echo = initialize(state)!;
  assert.equal(state.calibration.adjustments!.length, 5);
  for (const fit of state.calibration.adjustments!) assert.deepEqual({ ...fit }, { lengthScale: 1, widthScale: 1, rootOffset: 0, sideOffset: 0, rotationOffset: 0 });
  const signature = `texture|0|${getArHandFingerCalibrationVersion(state, 0)}`;
  updateArHandCalibration(state, echo);
  assert.equal(`texture|0|${getArHandFingerCalibrationVersion(state, 0)}`, signature);
  assert.deepEqual(versions(state), [0, 0, 0, 0, 0]);
});

test("publishing and echoing custom calibration preserves every effective value", () => {
  const state = createArHandRenderState<never, Fit>("custom");
  state.calibration = { scale: 1.2, offset: 0.1, adjustments: [{ lengthScale: 1.4, widthScale: 0.8, rootOffset: 0.2, sideOffset: 0.05, rotationOffset: 0.15 }] };
  const echo = initialize(state)!;
  assert.deepEqual({ ...echo.adjustments[0] }, { lengthScale: 1.4, widthScale: 0.8, rootOffset: 0.2, sideOffset: 0.05, rotationOffset: 0.15 });
  assert.deepEqual({ ...echo.adjustments[4] }, { lengthScale: 1.2, widthScale: 1.2, rootOffset: 0.1, sideOffset: 0, rotationOffset: 0 });
  updateArHandCalibration(state, { ...echo, adjustments: echo.adjustments.map(fit => ({ ...fit })) });
  assert.deepEqual(versions(state), [0, 0, 0, 0, 0]);
});

test("real per-finger and global edits remain invalidating after UI initialization", () => {
  for (let finger = 0; finger < 5; finger++) {
    const state = createArHandRenderState<never, Fit>("editable");
    const echo = initialize(state)!;
    updateArHandCalibration(state, { ...echo, adjustments: echo.adjustments.map((fit, index) => ({ ...fit, widthScale: fit.widthScale + (index === finger ? 0.1 : 0) })) });
    assert.deepEqual(versions(state), Array.from({ length: 5 }, (_, index) => index === finger ? 1 : 0));
    updateArHandCalibration(state, { ...state.calibration, scale: 1.3 });
    assert.deepEqual(versions(state), Array.from({ length: 5 }, (_, index) => index === finger ? 2 : 1));
  }
});

test("a new hand retains its own defaults without inheriting the previous hand", () => {
  const old = createArHandRenderState<never, Fit>("old");
  old.calibration = { scale: 1.7, offset: 0.3 };
  initialize(old);
  const current = createArHandRenderState<never, Fit>("new");
  const echo = initialize(current)!;
  assert.equal(echo.adjustments[0].widthScale, 1);
  assert.equal(echo.adjustments[0].rootOffset, 0);
  assert.equal(old.calibration.adjustments![0].widthScale, 1.7);
});

test("default normalization also preserves values without a UI callback", () => {
  const state = createArHandRenderState<never, Fit>("no-callback");
  state.calibration = { scale: 1.2, offset: 0.15 };
  assert.equal(initialize(state, false), undefined);
  assert.equal(state.calibration.adjustments![0].lengthScale, 1.2);
  assert.equal(state.calibration.adjustments![0].rootOffset, 0.15);
  assert.deepEqual(versions(state), [0, 0, 0, 0, 0]);
});
