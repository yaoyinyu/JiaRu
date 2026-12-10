import assert from "node:assert/strict";
import test from "node:test";
import { createArPreviewActivity } from "../src/lib/ar-preview-activity.ts";

function harness(supported = true) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");
  let observerCallback: IntersectionObserverCallback;
  let frameCallback: VideoFrameRequestCallback;
  const calls = { suspended: 0, resumed: 0, idleFrames: 0, observed: 0, disconnected: 0, cancelled: 0, requested: 0 };
  class Observer {
    constructor(callback: IntersectionObserverCallback) { observerCallback = callback; }
    observe() { calls.observed++; }
    disconnect() { calls.disconnected++; }
  }
  Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, value: supported ? Observer : undefined });
  const video = {
    currentTime: 1, readyState: 2, videoWidth: 1920, videoHeight: 1080,
    requestVideoFrameCallback(callback: VideoFrameRequestCallback) { frameCallback = callback; return ++calls.requested; },
    cancelVideoFrameCallback() { calls.cancelled++; },
  } as unknown as HTMLVideoElement;
  const activity = createArPreviewActivity(video, {
    onSuspend() { calls.suspended++; }, onResume() { calls.resumed++; }, onIdleFrame() { calls.idleFrames++; },
  });
  return {
    video, activity, calls,
    visibility(visible: boolean) { this.visibilityBatch([visible]); },
    visibilityBatch(states: boolean[]) {
      observerCallback!(states.map((visible, index) => ({
        target: video, isIntersecting: visible, intersectionRatio: visible ? 1 : 0,
        boundingClientRect: {} as DOMRectReadOnly, intersectionRect: {} as DOMRectReadOnly,
        rootBounds: null, time: index,
      })), {} as IntersectionObserver);
    },
    frame(mediaTime: number) { frameCallback!(mediaTime * 1000, { mediaTime } as VideoFrameCallbackMetadata); },
    restore() { activity.close(); if (original) Object.defineProperty(globalThis, "IntersectionObserver", original); else Reflect.deleteProperty(globalThis, "IntersectionObserver"); },
  };
}

test("离屏及快速恢复均拒绝旧识别票据，等待恢复后的新视频画面", () => {
  const h = harness();
  try {
    const old = h.activity.begin(); assert.ok(h.activity.isCurrent(old));
    h.visibility(false); assert.equal(h.activity.begin(), undefined); assert.equal(h.activity.isCurrent(old), false);
    h.visibility(true); assert.equal(h.activity.isCurrent(old), false); assert.equal(h.activity.begin(), undefined);
    h.video.currentTime = 2; const fresh = h.activity.begin(); assert.ok(h.activity.isCurrent(fresh));
    h.visibility(false); h.visibility(true); assert.equal(h.activity.isCurrent(fresh), false);
    assert.equal(h.calls.suspended, 2); assert.equal(h.calls.resumed, 2);
  } finally { h.restore(); }
});

test("同批离屏再恢复使用最终可见状态，拒绝旧结果并等待新源像素", () => {
  const h = harness();
  try {
    const old = h.activity.begin(100);
    h.visibilityBatch([false, true]);
    assert.equal(h.activity.isCurrent(old), false);
    assert.equal(h.activity.canBegin(), false);
    h.video.currentTime = 2;
    assert.equal(h.activity.begin(200), undefined);
    assert.ok(h.activity.isCurrent(h.activity.begin(201)));
    assert.equal(h.calls.suspended, 1);
    assert.equal(h.calls.resumed, 1);
    assert.equal(h.calls.cancelled, 1);
  } finally { h.restore(); }
});

test("同批恢复再离屏保持暂停，后续恢复及关闭清理正常", () => {
  const h = harness();
  try {
    h.visibility(false);
    h.visibilityBatch([true, false]);
    h.video.currentTime = 2;
    assert.equal(h.activity.canBegin(), false);
    assert.equal(h.calls.suspended, 2);
    assert.equal(h.calls.resumed, 1);
    h.visibility(true);
    h.video.currentTime = 3;
    assert.equal(h.activity.begin(300), undefined);
    assert.ok(h.activity.isCurrent(h.activity.begin(301)));
    h.activity.close();
    h.visibilityBatch([false, true]);
    assert.equal(h.calls.suspended, 2);
    assert.equal(h.calls.resumed, 2);
    assert.equal(h.calls.disconnected, 1);
  } finally { h.restore(); }
});

test("离屏心跳只消费真实新帧，重复帧和停止后回调均无效", async () => {
  const h = harness();
  try {
    h.visibility(false); assert.equal(h.calls.idleFrames, 0);
    h.frame(1); await Promise.resolve(); assert.equal(h.calls.idleFrames, 1);
    h.frame(1); await Promise.resolve(); assert.equal(h.calls.idleFrames, 1);
    h.frame(2); await Promise.resolve(); assert.equal(h.calls.idleFrames, 2);
    h.activity.close(); h.frame(3); await Promise.resolve(); assert.equal(h.calls.idleFrames, 2);
    assert.equal(h.calls.cancelled, 1); assert.equal(h.calls.disconnected, 1);
  } finally { h.restore(); }
});

test("可见画面停帧后不重复识别，下一源帧恢复准入", () => {
  const h = harness();
  try {
    const first = h.activity.begin(); assert.ok(h.activity.isCurrent(first));
    for (let i = 0; i < 10; i++) assert.equal(h.activity.begin(), undefined);
    assert.ok(h.activity.isCurrent(first));
    h.video.currentTime = 1.05;
    const next = h.activity.begin(); assert.ok(h.activity.isCurrent(next));
    assert.equal(h.activity.begin(), undefined);
    assert.equal(h.calls.requested, 0);
  } finally { h.restore(); }
});

test("捕获前查询不消费票据，离屏恢复仍等待新画面", () => {
  const h = harness();
  try {
    assert.equal(h.activity.canBegin(), true);
    assert.equal(h.activity.canBegin(), true);
    const old = h.activity.begin(); assert.ok(h.activity.isCurrent(old));
    assert.equal(h.activity.canBegin(), false);
    h.visibility(false); h.video.currentTime = 2;
    assert.equal(h.activity.canBegin(), false);
    h.visibility(true); assert.equal(h.activity.canBegin(), false);
    h.video.currentTime = 3; assert.equal(h.activity.canBegin(), true);
    const fresh = h.activity.begin(); assert.ok(h.activity.isCurrent(fresh));
    assert.equal(h.activity.isCurrent(old), false);
    h.activity.close(); h.video.currentTime = 4;
    assert.equal(h.activity.canBegin(), false);
  } finally { h.restore(); }
});

test("可见时保留原识别节奏，不新增视频帧观察器", () => {
  const h = harness();
  try {
    h.visibility(true); h.visibility(true);
    assert.ok(h.activity.isCurrent(h.activity.begin()));
    assert.equal(h.calls.requested, 0); assert.equal(h.calls.suspended, 0); assert.equal(h.calls.resumed, 0);
    h.visibility(false); const requested = h.calls.requested;
    h.visibility(false); assert.equal(h.calls.requested, requested); assert.equal(h.calls.suspended, 1);
    h.visibility(true); assert.equal(h.calls.cancelled, 1);
  } finally { h.restore(); }
});

test("恢复时播放时钟先走、源像素未换帧，等待实际新像素后才识别", () => {
  const h = harness();
  try {
    const old = h.activity.begin(1_000_000); assert.ok(h.activity.isCurrent(old));
    h.visibility(false); h.video.currentTime = 2;
    h.visibility(true); h.video.currentTime = 2.01;
    assert.equal(h.activity.begin(2_000_000), undefined);
    h.video.currentTime = 2.02;
    assert.equal(h.activity.begin(2_000_000), undefined);
    assert.equal(h.activity.begin(1_999_999), undefined);
    assert.equal(h.activity.begin(NaN), undefined);
    const fresh = h.activity.begin(2_033_333);
    assert.ok(h.activity.isCurrent(fresh));
    assert.equal(h.activity.isCurrent(old), false);
    h.video.currentTime = 2.05;
    assert.ok(h.activity.isCurrent(h.activity.begin(2_066_666)));
  } finally { h.restore(); }
});

test("每次离屏恢复分别建立源像素边界，关闭后的迟到帧无效", () => {
  const h = harness();
  try {
    assert.ok(h.activity.begin(100));
    for (const stamp of [200, 400]) {
      h.visibility(false); h.video.currentTime++;
      h.visibility(true); h.video.currentTime += 0.01;
      assert.equal(h.activity.begin(stamp), undefined);
      assert.ok(h.activity.isCurrent(h.activity.begin(stamp + 1)));
    }
    h.activity.close(); h.video.currentTime++;
    assert.equal(h.activity.begin(1000), undefined);
  } finally { h.restore(); }
});

test("关闭幂等，迟到可见性事件不恢复已释放会话", () => {
  const h = harness();
  try {
    const ticket = h.activity.begin(); h.visibility(false); h.activity.close(); h.activity.close();
    h.visibility(true); assert.equal(h.activity.isCurrent(ticket), false); assert.equal(h.activity.begin(), undefined);
    assert.equal(h.calls.resumed, 0); assert.equal(h.calls.disconnected, 1); assert.equal(h.calls.cancelled, 1);
  } finally { h.restore(); }
});

test("缺少可见性观察能力时沿用原识别流程", () => {
  const h = harness(false);
  try {
    const ticket = h.activity.begin(); assert.ok(h.activity.isCurrent(ticket));
    assert.equal(h.calls.observed, 0); assert.equal(h.calls.requested, 0);
    h.activity.close(); assert.equal(h.activity.isCurrent(ticket), false);
  } finally { h.restore(); }
});
