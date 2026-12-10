import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = ts.createSourceFile("ArView.tsx", readFileSync(new URL("../src/components/ArView.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const callbacks = new Map<string, string>();
function visit(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && ["handleCameraChange", "resetCameraStart"].includes(node.name.getText(source)) && node.initializer) {
    callbacks.set(node.name.getText(source), ts.transpileModule(`const callback = ${node.initializer.getText(source)}`, {
      compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText);
  }
  ts.forEachChild(node, visit);
}
visit(source);

function changeHarness(selected: string | undefined, active: string) {
  const calls: string[] = [];
  const run = new Function("cameraDeviceId", "activeCameraDeviceId", "calls", `
    const teardownRef = { current: () => calls.push('close') };
    const setCameraDeviceId = value => calls.push('select:' + value);
    const handleStartCamera = () => calls.push('start');
    ${callbacks.get("handleCameraChange")}
    return callback;
  `)(selected, active, calls) as (id: string) => void;
  return { run, calls };
}

test("switching cameras closes the old session before selecting and starting the new one", () => {
  const harness = changeHarness(undefined, "front");
  harness.run("rear");
  assert.deepEqual(harness.calls, ["close", "select:rear", "start"]);
});

test("empty and unchanged camera selections preserve the active session", () => {
  for (const [selected, active] of [[undefined, "front"], ["rear", "front"]] as const) {
    const harness = changeHarness(selected, active);
    harness.run(""); harness.run(selected ?? active);
    assert.deepEqual(harness.calls, []);
  }
});

test("an unavailable selected camera can be replaced by the last working camera", () => {
  const harness = changeHarness("removed", "front");
  harness.run("front");
  assert.deepEqual(harness.calls, ["close", "select:front", "start"]);
});

test("cancelling startup closes resources synchronously before resetting the UI", () => {
  const calls: string[] = [];
  new Function("calls", `
    const teardownRef = { current: () => calls.push('close') };
    const setStatus = () => calls.push('status'), setStatusMsg = () => {}, setHandCnt = () => {};
    const setDiag = () => {}, setRecognitionFailed = () => {}, setUserStarted = () => calls.push('stopped');
    ${callbacks.get("resetCameraStart")}
    callback();
  `)(calls);
  assert.deepEqual(calls, ["close", "status", "stopped"]);
});
