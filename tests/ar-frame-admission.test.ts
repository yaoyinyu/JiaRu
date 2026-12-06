import assert from "node:assert/strict";
import test from "node:test";
import { createArActualFrameCapture } from "../src/lib/ar-frame-admission.ts";

type Source = { stamp?: number; fail?: boolean; failRead?: boolean };
function withFrames(run: (stats: { opened: number; closed: number }) => void) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "VideoFrame");
  const stats = { opened: 0, closed: 0 };
  Object.defineProperty(globalThis, "VideoFrame", { configurable: true, value: class {
    private readonly stamp: number | undefined;
    private readonly failRead: boolean | undefined;
    private closed = false;
    constructor(source: Source) {
      if (source.fail) throw Error("construct");
      this.stamp = source.stamp;
      this.failRead = source.failRead;
      stats.opened++;
    }
    get timestamp() { if (this.failRead) throw Error("read"); return this.stamp; }
    close() { assert.equal(this.closed, false, "each owned snapshot closes once"); this.closed = true; stats.closed++; }
  } });
  try { run(stats); assert.equal(stats.opened, stats.closed); }
  finally { if (original) Object.defineProperty(globalThis, "VideoFrame", original); else Reflect.deleteProperty(globalThis, "VideoFrame"); }
}
const video = (source: Source) => source as unknown as HTMLVideoElement;

test("a returned immutable source frame remains owned until input consumption ends", () => withFrames(stats => {
  const source = { stamp: 1200 }, capture = createArActualFrameCapture();
  const first = capture(video(source)); assert(first); assert.equal(stats.closed, 0);
  source.stamp = 1233;
  assert.equal(first.timestamp, 1200);
  const second = capture(video(source)); assert(second); assert.equal(second.timestamp, 1233);
  assert.equal(capture(video(source)), null);
  first.close(); second.close(); assert.equal(stats.closed, 3);
}));
test("the source used for admission is the same object retained for actual input", () => withFrames(() => {
  const source = { stamp: 7 }, capture = createArActualFrameCapture();
  const input = capture(video(source)); assert(input);
  source.stamp = 8;
  const submittedTimestamp = input.timestamp;
  const next = capture(video(source)); assert(next);
  assert.notEqual(submittedTimestamp, next.timestamp);
  input.close(); next.close();
}));
test("a changed video source resets identity at the same timestamp", () => withFrames(() => {
  const capture = createArActualFrameCapture();
  const first = capture(video({ stamp: 7 })), second = capture(video({ stamp: 7 }));
  assert(first && second); first.close(); second.close();
}));
test("a new camera loop has independent identity", () => withFrames(() => {
  const source = video({ stamp: 7 }), capture = createArActualFrameCapture();
  const first = capture(source); assert(first); first.close(); assert.equal(capture(source), null);
  const next = createArActualFrameCapture()(source); assert(next); next.close();
}));
test("zero is a valid deduplicated timestamp", () => withFrames(() => {
  const source = video({ stamp: 0 }), capture = createArActualFrameCapture();
  const first = capture(source); assert(first); first.close(); assert.equal(capture(source), null);
}));
test("construction failure preserves the capability fallback without consuming identity", () => withFrames(() => {
  const source = { stamp: 10, fail: true }, capture = createArActualFrameCapture();
  assert.equal(capture(video(source)), undefined); source.fail = false;
  const recovered = capture(video(source)); assert(recovered); recovered.close(); assert.equal(capture(video(source)), null);
}));
test("timestamp read failure releases its snapshot and preserves fallback", () => withFrames(() => {
  const source = { stamp: 10, failRead: true }, capture = createArActualFrameCapture();
  assert.equal(capture(video(source)), undefined); source.failRead = false;
  const recovered = capture(video(source)); assert(recovered); recovered.close();
}));
test("nonfinite timestamps release snapshots without replacing the last valid identity", () => withFrames(() => {
  const source = { stamp: 1 }, capture = createArActualFrameCapture();
  const first = capture(video(source)); assert(first); first.close();
  source.stamp = NaN; assert.equal(capture(video(source)), undefined);
  source.stamp = Infinity; assert.equal(capture(video(source)), undefined);
  source.stamp = 1; assert.equal(capture(video(source)), null);
}));
test("a missing native API retains the original video fallback", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "VideoFrame");
  Object.defineProperty(globalThis, "VideoFrame", { configurable: true, value: undefined });
  try { assert.equal(createArActualFrameCapture()(video({ stamp: 0 })), undefined); }
  finally { if (original) Object.defineProperty(globalThis, "VideoFrame", original); else Reflect.deleteProperty(globalThis, "VideoFrame"); }
});
