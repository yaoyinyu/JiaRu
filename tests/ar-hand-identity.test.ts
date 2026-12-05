import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createArHandIdentityTracker,
  type ArHandIdentityDetection,
} from "../src/lib/ar-hand-identity.ts";

function hand(x = 0.5, y = 0.5, handedness: string | null = "Right", scale = 1): ArHandIdentityDetection {
  const anchors: Record<number, [number, number]> = {
    0: [0, 0.08], 5: [-0.04, 0], 9: [-0.015, -0.01], 13: [0.015, -0.005], 17: [0.04, 0.01],
  };
  return {
    handedness,
    landmarks: Array.from({ length: 21 }, (_, index) => {
      const [dx, dy] = anchors[index] ?? [(index % 4) * 0.012, -0.04];
      return { x: x + dx * scale, y: y + dy * scale, z: -index * 0.001 };
    }),
  };
}

test("keeps one moving hand and its binding stable", () => {
  const tracker = createArHandIdentityTracker();
  const first = tracker.update({ mediaTime: 0, hands: [hand(0.4)] }).assignments[0];
  const next = tracker.update({ mediaTime: 0.033, hands: [hand(0.415)] });
  assert.equal(next.assignments[0].handId, first.handId);
  assert.equal(next.assignments[0].bindingId, first.bindingId);
  assert.equal(next.assignments[0].continuity, "continuous");
  assert.equal(next.assignments[0].resetState, false);
  assert.deepEqual(next.retiredBindingIds, []);
});

test("matches two hands one-to-one when the detector reverses their order", () => {
  const tracker = createArHandIdentityTracker();
  const initial = tracker.update({ mediaTime: 0, hands: [hand(0.25), hand(0.75, 0.5, "Left")] });
  const result = tracker.update({ mediaTime: 0.033, hands: [hand(0.74, 0.5, "Left"), hand(0.26)] });
  assert.equal(result.assignments[0].handId, initial.assignments[1].handId);
  assert.equal(result.assignments[1].bindingId, initial.assignments[0].bindingId);
  assert.deepEqual(result.assignments.map(item => item.detectionIndex), [0, 1]);
  assert.equal(new Set(result.assignments.map(item => item.handId)).size, 2);
  assert.equal(new Set(result.assignments.map(item => item.bindingId)).size, 2);
});

test("tolerates handedness label jitter without switching per-hand state", () => {
  const tracker = createArHandIdentityTracker();
  const initial = tracker.update({ mediaTime: 0, hands: [hand(0.25), hand(0.75, 0.5, "Left")] });
  const result = tracker.update({ mediaTime: 0.033, hands: [hand(0.25, 0.5, "Left"), hand(0.75)] });
  assert.deepEqual(result.assignments.map(item => item.bindingId), initial.assignments.map(item => item.bindingId));
});

test("tracks two people with the same handedness label independently", () => {
  const tracker = createArHandIdentityTracker();
  const initial = tracker.update({ mediaTime: 0, hands: [hand(0.25), hand(0.75)] });
  const result = tracker.update({ mediaTime: 0.033, hands: [hand(0.76), hand(0.24)] });
  assert.equal(result.assignments[0].bindingId, initial.assignments[1].bindingId);
  assert.equal(result.assignments[1].bindingId, initial.assignments[0].bindingId);
});

test("retires both bindings when overlapping observations have ambiguous ownership", () => {
  const tracker = createArHandIdentityTracker();
  const initial = tracker.update({ mediaTime: 0, hands: [hand(0.43), hand(0.57, 0.5, "Left")] });
  const result = tracker.update({ mediaTime: 0.033, hands: [hand(0.5), hand(0.5, 0.5, "Left")] });
  assert.deepEqual(new Set(result.retiredBindingIds), new Set(initial.assignments.map(item => item.bindingId)));
  for (const assignment of result.assignments) {
    assert.equal(assignment.ambiguous, true);
    assert.equal(assignment.resetState, true);
    assert.ok(initial.assignments.every(previous => previous.handId !== assignment.handId));
  }
});

test("retires only the missing hand and preserves the other hand", () => {
  const tracker = createArHandIdentityTracker();
  const initial = tracker.update({ mediaTime: 0, hands: [hand(0.25), hand(0.75)] });
  const result = tracker.update({ mediaTime: 0.033, hands: [hand(0.75)] });
  assert.deepEqual(result.retiredBindingIds, [initial.assignments[0].bindingId]);
  assert.equal(result.assignments[0].bindingId, initial.assignments[1].bindingId);
});

test("reacquires a short trajectory with a fresh binding after explicit disappearance", () => {
  const tracker = createArHandIdentityTracker();
  const initial = tracker.update({ mediaTime: 0, hands: [hand()] }).assignments[0];
  assert.deepEqual(tracker.update({ mediaTime: 0.033, hands: [] }).retiredBindingIds, [initial.bindingId]);
  assert.deepEqual(tracker.update({ mediaTime: 0.066, hands: [] }).retiredBindingIds, []);
  const result = tracker.update({ mediaTime: 0.1, hands: [hand()] }).assignments[0];
  assert.equal(result.handId, initial.handId);
  assert.notEqual(result.bindingId, initial.bindingId);
  assert.equal(result.continuity, "reacquired");
  assert.equal(result.resetState, true);
});

test("creates a new identity when a missing trajectory expires", () => {
  const tracker = createArHandIdentityTracker();
  const initial = tracker.update({ mediaTime: 0, hands: [hand()] }).assignments[0];
  const result = tracker.update({ mediaTime: 0.8, hands: [hand()] });
  assert.notEqual(result.assignments[0].handId, initial.handId);
  assert.notEqual(result.assignments[0].bindingId, initial.bindingId);
  assert.deepEqual(result.retiredBindingIds, [initial.bindingId]);
});

test("a large source-frame gap retires the binding before matching", () => {
  const tracker = createArHandIdentityTracker();
  const initial = tracker.update({ mediaTime: 0, hands: [hand()] }).assignments[0];
  const result = tracker.update({ mediaTime: 0.2, hands: [hand()] });
  assert.equal(result.assignments[0].handId, initial.handId);
  assert.notEqual(result.assignments[0].bindingId, initial.bindingId);
  assert.equal(result.assignments[0].continuity, "reacquired");
  assert.deepEqual(result.retiredBindingIds, [initial.bindingId]);
});

test("a geometric jump starts a fresh identity even without an empty frame", () => {
  const tracker = createArHandIdentityTracker();
  const initial = tracker.update({ mediaTime: 0, hands: [hand(0.2)] }).assignments[0];
  const result = tracker.update({ mediaTime: 0.033, hands: [hand(0.8)] });
  assert.notEqual(result.assignments[0].handId, initial.handId);
  assert.deepEqual(result.retiredBindingIds, [initial.bindingId]);
});

test("reentry near two missing trajectories resets ambiguous ownership", () => {
  const tracker = createArHandIdentityTracker();
  const initial = tracker.update({ mediaTime: 0, hands: [hand(0.46), hand(0.54)] });
  tracker.update({ mediaTime: 0.033, hands: [] });
  const result = tracker.update({ mediaTime: 0.066, hands: [hand(0.5)] }).assignments[0];
  assert.equal(result.ambiguous, true);
  assert.ok(initial.assignments.every(previous => previous.handId !== result.handId));
});

test("does not retain mutable input landmark arrays", () => {
  const tracker = createArHandIdentityTracker();
  const original = hand();
  const first = tracker.update({ mediaTime: 0, hands: [original] }).assignments[0];
  original.landmarks.forEach(point => { point.x += 0.4; });
  const result = tracker.update({ mediaTime: 0.033, hands: [hand()] }).assignments[0];
  assert.equal(result.bindingId, first.bindingId);
});

test("ignores finger articulation for palm ownership matching", () => {
  const tracker = createArHandIdentityTracker();
  const first = tracker.update({ mediaTime: 0, hands: [hand()] }).assignments[0];
  const bent = hand();
  bent.landmarks.forEach((point, index) => {
    if (![0, 5, 9, 13, 17].includes(index)) { point.x = 0.55; point.y = 0.6; }
  });
  assert.equal(tracker.update({ mediaTime: 0.033, hands: [bent] }).assignments[0].bindingId, first.bindingId);
});

test("uses rotation-invariant palm shape evidence", () => {
  const tracker = createArHandIdentityTracker();
  const original = hand();
  const first = tracker.update({ mediaTime: 0, hands: [original] }).assignments[0];
  const center = [0, 5, 9, 13, 17].reduce((sum, index) => ({
    x: sum.x + original.landmarks[index].x / 5, y: sum.y + original.landmarks[index].y / 5,
  }), { x: 0, y: 0 });
  const rotated = hand();
  rotated.landmarks.forEach(point => {
    const x = point.x - center.x;
    point.x = center.x - (point.y - center.y);
    point.y = center.y + x;
  });
  assert.equal(tracker.update({ mediaTime: 0.033, hands: [rotated] }).assignments[0].bindingId, first.bindingId);
});

test("invalid or nonmonotonic frames leave all existing state unchanged", () => {
  const tracker = createArHandIdentityTracker();
  const first = tracker.update({ mediaTime: 1, hands: [hand()] }).assignments[0];
  for (const mediaTime of [1, 0.9, -1, NaN, Infinity, Number.MAX_VALUE]) {
    assert.throws(() => tracker.update({ mediaTime, hands: [] }), RangeError);
  }
  const invalid = hand();
  invalid.landmarks[20].x = NaN;
  assert.throws(() => tracker.update({ mediaTime: 1.05, hands: [hand(0.8), invalid] }), TypeError);
  assert.throws(() => tracker.update({ mediaTime: 1.05, hands: [{ landmarks: [] }] }), TypeError);
  assert.throws(() => tracker.update({ mediaTime: 1.05, hands: [hand(), hand(), hand()] }), RangeError);
  assert.equal(tracker.update({ mediaTime: 1.05, hands: [hand()] }).assignments[0].bindingId, first.bindingId);
});

test("rejects nonfinite optional z and degenerate palm geometry", () => {
  const tracker = createArHandIdentityTracker();
  const invalid = hand();
  invalid.landmarks[1].z = Infinity;
  assert.throws(() => tracker.update({ mediaTime: 0, hands: [invalid] }), TypeError);
  assert.throws(() => tracker.update({ mediaTime: 0, hands: [{
    landmarks: Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5 })),
  }] }), TypeError);
  assert.equal(tracker.retainedTrackCount, 0);
  assert.equal(tracker.update({ mediaTime: 0, hands: [hand()] }).assignments[0].handId, "hand-1");
});

test("reset releases state and never reuses identifiers or the previous media clock", () => {
  const tracker = createArHandIdentityTracker();
  const first = tracker.update({ mediaTime: 10, hands: [hand()] }).assignments[0];
  assert.deepEqual(tracker.reset().retiredBindingIds, [first.bindingId]);
  assert.deepEqual(tracker.reset().retiredBindingIds, []);
  const next = tracker.update({ mediaTime: 0, hands: [hand()] }).assignments[0];
  assert.notEqual(next.handId, first.handId);
  assert.notEqual(next.bindingId, first.bindingId);
  assert.equal(next.resetState, true);
});

test("bounds retained trajectories and cleans all expired observations", () => {
  const tracker = createArHandIdentityTracker();
  for (let index = 0; index < 30; index += 1) {
    tracker.update({ mediaTime: index * 0.01, hands: [hand(index % 2 ? 0.1 : 0.9)] });
    assert.ok(tracker.retainedTrackCount <= 4);
  }
  tracker.update({ mediaTime: 2, hands: [] });
  assert.equal(tracker.retainedTrackCount, 0);
});

test("accepts absent or unknown labels and optional z coordinates", () => {
  const tracker = createArHandIdentityTracker();
  const detection = hand(0.5, 0.5, null);
  detection.landmarks.forEach(point => { delete point.z; });
  const first = tracker.update({ mediaTime: 0, hands: [detection] }).assignments[0];
  assert.equal(tracker.update({ mediaTime: 0.033, hands: [hand(0.5, 0.5, "Unknown")] }).assignments[0].bindingId, first.bindingId);
});

test("single-hand capacity and invalid configuration fail explicitly", () => {
  const tracker = createArHandIdentityTracker({ maxHands: 1 });
  assert.throws(() => tracker.update({ mediaTime: 0, hands: [hand(), hand()] }), RangeError);
  for (const options of [
    { maxContinuousGapSeconds: NaN }, { retentionSeconds: 0 },
    { maxContinuousGapSeconds: 1, retentionSeconds: 0.5 },
    { maxMatchCost: Infinity }, { ambiguityMargin: 2 },
  ]) assert.throws(() => createArHandIdentityTracker(options), RangeError);
});

test("identical input sequences produce deterministic assignments and retirements", () => {
  function run() {
    const tracker = createArHandIdentityTracker();
    return [
      tracker.update({ mediaTime: 0, hands: [hand(0.43), hand(0.57)] }),
      tracker.update({ mediaTime: 0.033, hands: [hand(0.5), hand(0.5)] }),
      tracker.update({ mediaTime: 0.066, hands: [] }),
      tracker.update({ mediaTime: 1, hands: [hand(0.4)] }),
    ];
  }
  assert.deepEqual(run(), run());
});
