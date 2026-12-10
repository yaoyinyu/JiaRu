import assert from "node:assert/strict";
import { test } from "node:test";
import {
  copyArSegFrameIdentity,
  createArSegMask,
  getArSegEvidenceRejectionReason,
  hasUsableArSegMask,
  isArSegEvidenceCurrent,
  type ArSegEvidenceLike,
  type ArSegFrameIdentity,
  type ArSegMask,
} from "../src/lib/ar-seg-mask.ts";
import { arSegMasksOverlap } from "../src/lib/ar-seg-mask-overlap.ts";
import { getArSegMaskRunRectangles } from "../src/lib/ar-seg-projection.ts";

function mask(): ArSegMask {
  return {
    width: 2, height: 2, data: new Uint8Array([0, 1, 1, 0]),
    originX: 490, originY: 240, scaleX: 10, scaleY: 10,
    sourceWidth: 1000, sourceHeight: 500,
  };
}

function frame(overrides: Partial<ArSegFrameIdentity> = {}): ArSegFrameIdentity {
  return {
    sessionEpoch: 1, sequence: 10, mediaTime: 1, capturedAt: 1000,
    sourceWidth: 1000, sourceHeight: 500, layoutKey: "1000x500:cover:front",
    ...overrides,
  };
}

function evidence(overrides: Partial<ArSegEvidenceLike> = {}): ArSegEvidenceLike {
  return { ...frame(), instances: [{ mask: mask() }], available: true, ...overrides };
}

const current = frame({ sequence: 12, mediaTime: 1.1, capturedAt: 1100 });

test("preserves decoded Stage-A pixels and maps square prototype pixels to source pixels", () => {
  const decoded = { width: 128, height: 64, data: new Uint8Array(128 * 64) };
  decoded.data[40] = 1;
  const mapped = createArSegMask(decoded, {
    originalWidth: 1000, originalHeight: 500, inputSize: 512,
    resizedWidth: 512, resizedHeight: 256, padLeft: 0, padTop: 128,
    prototypeWidth: 128, prototypeHeight: 128,
  });
  assert.ok(mapped);
  assert.equal(mapped.data, decoded.data);
  assert.equal(mapped.originX, 0);
  assert.equal(mapped.originY, 0);
  assert.equal(mapped.scaleX, 1000 / 128);
  assert.equal(mapped.scaleY, 500 / 64);
  assert.equal(mapped.sourceWidth, 1000);
  assert.equal(hasUsableArSegMask(mapped), true);
});

test("keeps fractional content-crop origin and independent scales for nondivisible letterbox sizes", () => {
  const decoded = { width: 128, height: 44, data: new Uint8Array(128 * 44).fill(1) };
  const mapped = createArSegMask(decoded, {
    originalWidth: 1000, originalHeight: 333, inputSize: 512,
    resizedWidth: 512, resizedHeight: 170, padLeft: 0, padTop: 171,
    prototypeWidth: 128, prototypeHeight: 128,
  });
  assert.ok(mapped);
  assert.equal(mapped.originY, -3 * 333 / 170);
  assert.equal(mapped.scaleX, 4 * 1000 / 512);
  assert.equal(mapped.scaleY, 4 * 333 / 170);
  assert.notEqual(mapped.scaleX, mapped.scaleY);
  assert.ok(Math.abs(mapped.originY + 3 * mapped.scaleY - 9 * 333 / 170) < 1e-10);
});

test("rejects missing or differently shaped decoded masks instead of making rectangle pixels", () => {
  const mapping = {
    originalWidth: 1000, originalHeight: 500, inputSize: 512,
    resizedWidth: 512, resizedHeight: 256, padLeft: 0, padTop: 128,
    prototypeWidth: 128, prototypeHeight: 128,
  };
  assert.equal(createArSegMask(undefined, mapping), undefined);
  assert.equal(createArSegMask({ width: 5, height: 5, data: new Uint8Array(25) }, mapping), undefined);
  assert.equal(createArSegMask({ width: 128, height: 64, data: new Uint8Array(8192) }, {
    ...mapping, padTop: NaN,
  }), undefined);
});

test("empty, malformed, outside-source and wrong-source masks provide no positive evidence", () => {
  assert.equal(hasUsableArSegMask(undefined), false);
  for (const invalid of [
    { ...mask(), data: new Uint8Array(4) },
    { ...mask(), data: new Uint8Array(3) },
    { ...mask(), width: 2.5 },
    { ...mask(), scaleX: 0 },
    { ...mask(), originY: NaN },
    { ...mask(), originX: 2000 },
  ]) assert.equal(hasUsableArSegMask(invalid), false);
  assert.equal(hasUsableArSegMask(mask(), 999, 500), false);
  assert.equal(hasUsableArSegMask(mask(), 1000, 499), false);
});

test("letterbox首行格中心在画外时保留源图内的正面积证据", () => {
  const data = new Uint8Array(128 * 44);
  data[64] = 1;
  const edge = createArSegMask({ width: 128, height: 44, data }, {
    originalWidth: 1000, originalHeight: 333, inputSize: 512,
    resizedWidth: 512, resizedHeight: 170, padLeft: 0, padTop: 171,
    prototypeWidth: 128, prototypeHeight: 128,
  });
  assert.ok(edge);
  assert.ok(edge.originY + edge.scaleY / 2 < 0);
  assert.equal(hasUsableArSegMask(edge), true);
  assert.equal(arSegMasksOverlap(edge, edge), true);
  const rectangles = getArSegMaskRunRectangles(edge);
  assert.equal(rectangles.length, 1);
  assert.equal(rectangles[0].y, 0);
  assert.ok(Math.abs(rectangles[0].height - 333 / 170) < 1e-12);
});

test("四侧屏边格按实际相交面积准入，纯画外和仅触边继续拒绝", () => {
  const base: ArSegMask = {
    width: 1, height: 1, data: new Uint8Array([1]),
    originX: 50, originY: 50, scaleX: 8, scaleY: 8,
    sourceWidth: 100, sourceHeight: 100,
  };
  for (const edge of [
    { originX: -7 }, { originX: 99 }, { originY: -7 }, { originY: 99 },
    { originX: -7, originY: -7 }, { originX: 99, originY: 99 },
  ]) {
    const clipped = { ...base, ...edge };
    assert.equal(hasUsableArSegMask(clipped), true);
    assert.equal(arSegMasksOverlap(clipped, clipped), true);
    assert.equal(getArSegMaskRunRectangles(clipped).length, 1);
  }
  for (const edge of [
    { originX: -8 }, { originX: 100 }, { originY: -8 }, { originY: 100 },
    { originX: -9 }, { originY: 101 }, { originX: NaN }, { scaleY: Infinity },
  ]) {
    const outside = { ...base, ...edge };
    assert.equal(hasUsableArSegMask(outside), false);
    assert.equal(arSegMasksOverlap(outside, outside), false);
    assert.deepEqual(getArSegMaskRunRectangles(outside), []);
  }
});

test("copies every source identity field without inventing completion timestamps", () => {
  const original = frame();
  const copied = copyArSegFrameIdentity(original);
  assert.deepEqual(copied, original);
  original.capturedAt = 5000;
  assert.equal(copied.capturedAt, 1000);
});

test("admits a matching fresh response and retains its original source time", () => {
  const response = evidence();
  assert.equal(isArSegEvidenceCurrent(response, current, { nowMs: 1120 }), true);
  assert.equal(isArSegEvidenceCurrent(response, current, { nowMs: 1140 }), true);
  assert.equal(response.capturedAt, 1000);
  assert.equal(response.mediaTime, 1);
  assert.equal(response.sequence, 10);
});

test("expired evidence stays expired on repeated admission attempts", () => {
  const response = evidence();
  assert.equal(getArSegEvidenceRejectionReason(response, current, { nowMs: 1151 }), "expired");
  assert.equal(getArSegEvidenceRejectionReason(response, current, { nowMs: 1160 }), "expired");
  assert.equal(response.capturedAt, 1000);
  assert.equal(getArSegEvidenceRejectionReason(response, frame({
    sequence: 13, mediaTime: 1.151, capturedAt: 1100,
  }), { nowMs: 1120 }), "expired");
});

test("rejects source-session, layout and dimensions from earlier configurations", () => {
  assert.equal(getArSegEvidenceRejectionReason(evidence({ sessionEpoch: 0 }), current, { nowMs: 1120 }), "session");
  assert.equal(getArSegEvidenceRejectionReason(evidence({ layoutKey: "old" }), current, { nowMs: 1120 }), "layout");
  assert.equal(getArSegEvidenceRejectionReason(evidence({ sourceWidth: 800 }), current, { nowMs: 1120 }), "source_size");
});

test("rejects duplicate, out-of-order and future responses", () => {
  for (const sequence of [10, 11]) assert.equal(getArSegEvidenceRejectionReason(
    evidence(), current, { nowMs: 1120, lastAcceptedSequence: sequence },
  ), "sequence");
  assert.equal(getArSegEvidenceRejectionReason(evidence({ sequence: 13 }), current, { nowMs: 1120 }), "sequence");
  assert.equal(getArSegEvidenceRejectionReason(evidence({ mediaTime: 1.2 }), current, { nowMs: 1120 }), "future");
  assert.equal(getArSegEvidenceRejectionReason(evidence({ capturedAt: 1101 }), current, { nowMs: 1120 }), "future");
  assert.equal(getArSegEvidenceRejectionReason(evidence(), current, { nowMs: 1050 }), "future");
});

test("unavailable, maskless and all-background responses are rejected", () => {
  assert.equal(getArSegEvidenceRejectionReason(evidence({ available: false }), current, { nowMs: 1120 }), "unavailable");
  for (const instances of [[], [{}], [{ mask: { ...mask(), data: new Uint8Array(4) } }]]) {
    assert.equal(getArSegEvidenceRejectionReason(evidence({ instances }), current, { nowMs: 1120 }), "empty_mask");
  }
});

test("invalid timestamps and identity fields fail closed", () => {
  for (const invalid of [
    { capturedAt: NaN }, { mediaTime: Infinity }, { sequence: 1.5 },
    { sessionEpoch: -1 }, { layoutKey: "" }, { sourceWidth: 0 },
  ]) assert.equal(getArSegEvidenceRejectionReason(evidence(invalid), current, { nowMs: 1120 }), "invalid_identity");
  for (const options of [{ nowMs: NaN }, { nowMs: 1120, maxAgeMs: 151 }, { nowMs: 1120, lastAcceptedSequence: NaN }]) {
    assert.equal(getArSegEvidenceRejectionReason(evidence(), current, options), "invalid_identity");
  }
});
