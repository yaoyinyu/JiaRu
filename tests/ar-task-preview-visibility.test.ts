import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

// 执行组件实际传给浏览器的回调，覆盖独立 Tasks 路径的闭包状态。
const source = ts.createSourceFile("ArView.tsx", readFileSync(new URL("../src/components/ArView.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const callbacks: ts.Expression[] = [];
function visit(node: ts.Node) {
  if (ts.isNewExpression(node) && node.expression.getText(source) === "IntersectionObserver" &&
      ts.isBinaryExpression(node.parent) && node.parent.left.getText(source) === "previewObserver") {
    assert.ok(node.arguments?.[0]);
    callbacks.push(node.arguments[0]);
  }
  ts.forEachChild(node, visit);
}
visit(source);
assert.equal(callbacks.length, 1);
const callbackJs = ts.transpileModule("const callback = " + callbacks[0].getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;

function harness() {
  const video = {}, signal = { aborted: false }, calls = { cleared: 0, expired: 0, reset: 0 };
  const run = new Function("video", "signal", "calls", `
    let workerActive = true, previewVisible = true, previewEpoch = 0, overlayTimer = 1;
    let hadFrameActivity = true, previewResumedAt = 0, lastFrameActivity = 0;
    const performance = { now: () => 123 };
    const clearTimeout = () => calls.cleared++;
    const expireOverlay = () => calls.expired++;
    const resetTrackingGeometry = () => calls.reset++;
    ${callbackJs}
    return { callback, snapshot: () => ({ previewVisible, previewEpoch, hadFrameActivity, previewResumedAt, lastFrameActivity }), stop: () => { workerActive = false; } };
  `)(video, signal, calls) as {
    callback(entries: { target: object; isIntersecting: boolean }[]): void;
    snapshot(): { previewVisible: boolean; previewEpoch: number; hadFrameActivity: boolean; previewResumedAt: number; lastFrameActivity: number };
    stop(): void;
  };
  return { ...run, signal, calls, change(...states: boolean[]) { run.callback(states.map(isIntersecting => ({ target: video, isIntersecting }))); } };
}

test("Tasks预览同批离屏再恢复会恢复跟踪并拒绝离屏前结果", () => {
  const h = harness();
  h.change(false, true);
  assert.deepEqual(h.snapshot(), { previewVisible: true, previewEpoch: 2, hadFrameActivity: false, previewResumedAt: 123, lastFrameActivity: 123 });
  assert.deepEqual(h.calls, { cleared: 1, expired: 1, reset: 1 });
  h.callback([{ target: {}, isIntersecting: false }]);
  h.change(true);
  assert.equal(h.snapshot().previewEpoch, 2);
});

test("Tasks预览同批恢复再离屏保持暂停，停用和取消后忽略迟到通知", () => {
  const h = harness();
  h.change(false);
  h.change(true, false);
  assert.equal(h.snapshot().previewVisible, false);
  assert.equal(h.snapshot().previewEpoch, 3);
  assert.equal(h.calls.reset, 2);
  h.stop(); h.change(true);
  assert.equal(h.snapshot().previewEpoch, 3);
  const aborted = harness(); aborted.signal.aborted = true; aborted.change(false, true);
  assert.equal(aborted.snapshot().previewEpoch, 0);
});
