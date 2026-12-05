import assert from "node:assert/strict";
import { test } from "node:test";
import { canRedrawArSegEvidence } from "../src/lib/ar-seg-redraw.ts";
import type { ArSegFrameIdentity } from "../src/lib/ar-seg-mask.ts";

function frame(): ArSegFrameIdentity {
  return { sessionEpoch: 2, sequence: 8, mediaTime: 1.08, capturedAt: 1080,
    sourceWidth: 100, sourceHeight: 100, layoutKey: "layout" };
}
function evidence() {
  return { ...frame(), sequence: 6, mediaTime: 1, capturedAt: 1000, available: true,
    instances: [{ mask: { width: 1, height: 1, data: new Uint8Array([1]), originX: 20, originY: 20,
      scaleX: 10, scaleY: 10, sourceWidth: 100, sourceHeight: 100 } }] };
}

test("late pixels can repaint the latest tracked frame without renewing either clock", () => {
  const pixels = evidence(), tracking = frame(), current = frame();
  assert.equal(canRedrawArSegEvidence(pixels, tracking, current, 1100), true);
  assert.equal(canRedrawArSegEvidence(pixels, tracking, current, 1151), false);
  assert.equal(pixels.capturedAt, 1000);
  assert.equal(tracking.capturedAt, 1080);
});

test("changed frame, source, layout, session or unavailable pixels reject asynchronous redraw", () => {
  for (const change of [{ sequence: 9 }, { sessionEpoch: 3 }, { mediaTime: 1.1 }, { capturedAt: 1081 },
    { sourceWidth: 101 }, { sourceHeight: 101 }, { layoutKey: "new-layout" }]) {
    assert.equal(canRedrawArSegEvidence(evidence(), frame(), { ...frame(), ...change }, 1100), false);
  }
  assert.equal(canRedrawArSegEvidence(undefined, frame(), frame(), 1100), false);
  assert.equal(canRedrawArSegEvidence(evidence(), undefined, frame(), 1100), false);
  assert.equal(canRedrawArSegEvidence({ ...evidence(), available: false }, frame(), frame(), 1100), false);
  assert.equal(canRedrawArSegEvidence(evidence(), frame(), frame(), NaN), false);
});

test("expired tracking rejects even when the pixel result is younger", () => {
  const pixels = { ...evidence(), sequence: 8, mediaTime: 1.08, capturedAt: 1080 };
  assert.equal(canRedrawArSegEvidence(pixels, frame(), frame(), 1230), false);
});
