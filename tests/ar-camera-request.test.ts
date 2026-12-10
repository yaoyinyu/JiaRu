import assert from "node:assert/strict";
import test from "node:test";
import { getArCameraErrorMessage, requestArCameraStream } from "../src/lib/ar-camera-request.ts";

for (const name of ["NotAllowedError", "PermissionDeniedError", "SecurityError", "NotFoundError", "DevicesNotFoundError", "NotReadableError", "TrackStartError"]) {
  test(`${name} stops after the first camera request`, async () => {
    const failure = new DOMException("Camera unavailable", name);
    let requests = 0;
    await assert.rejects(requestArCameraStream(async () => { requests++; throw failure; }, new AbortController().signal,
      () => assert.fail("terminal error retried")), error => error === failure);
    assert.equal(requests, 1);
  });
}

test("constraint failures keep the original HD, 720p and unconstrained fallback order", async () => {
  const requests: MediaStreamConstraints[] = [];
  const retries: number[] = [];
  const stream = {} as MediaStream;
  assert.equal(await requestArCameraStream(async constraints => {
    requests.push(constraints);
    if (requests.length < 3) throw new DOMException("Resolution unsupported", "OverconstrainedError");
    return stream;
  }, new AbortController().signal, attempt => { retries.push(attempt); }), stream);
  assert.deepEqual(requests, [
    { video: { facingMode: { ideal: "user" }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } }, audio: false },
    { video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } }, audio: false },
    { video: true, audio: false },
  ]);
  assert.deepEqual(retries, [2, 3]);
});

test("a terminal error in the second attempt prevents the final request", async () => {
  let requests = 0;
  await assert.rejects(requestArCameraStream(async () => {
    requests++;
    throw new DOMException("Unavailable", requests === 1 ? "OverconstrainedError" : "NotAllowedError");
  }, new AbortController().signal, () => {}), { name: "NotAllowedError" });
  assert.equal(requests, 2);
});

test("an unsupported camera configuration keeps a bounded three-attempt failure", async () => {
  let requests = 0;
  const failure = new DOMException("Unsupported", "OverconstrainedError");
  await assert.rejects(requestArCameraStream(async () => { requests++; throw failure; }, new AbortController().signal,
    () => {}), error => error === failure);
  assert.equal(requests, 3);
});

test("cancellation before requesting does not touch the camera", async () => {
  const controller = new AbortController();controller.abort();
  await assert.rejects(requestArCameraStream(async () => { assert.fail("camera requested"); }, controller.signal,
    () => assert.fail("retried")), { name: "AbortError" });
});

test("cancellation while a camera request fails prevents a fallback request", async () => {
  const controller = new AbortController();let requests = 0;
  await assert.rejects(requestArCameraStream(async () => {
    requests++;controller.abort();throw new DOMException("Unsupported", "OverconstrainedError");
  }, controller.signal, () => assert.fail("retried")), { name: "AbortError" });
  assert.equal(requests, 1);
});

test("camera errors use their standard name even when the message is localized", () => {
  assert.match(getArCameraErrorMessage(new DOMException("使用被拒", "NotAllowedError")), /权限被拒绝/);
  assert.equal(getArCameraErrorMessage(new DOMException("找不到输入", "NotFoundError")), "未找到摄像头设备");
  assert.equal(getArCameraErrorMessage(new DOMException("输入启动失败", "NotReadableError")), "摄像头被占用，请关闭后重试");
  assert.equal(getArCameraErrorMessage(new DOMException("Device in use", "NotReadableError")), "摄像头被占用，请关闭后重试");
  assert.equal(getArCameraErrorMessage(new Error("手部识别初始化失败")), "手部识别初始化失败");
  assert.match(getArCameraErrorMessage(new DOMException("constraints unavailable", "OverconstrainedError")), /重新选择/);
});

test("a selected camera remains exact through all resolution fallbacks", async () => {
  const requests: MediaStreamConstraints[] = [];
  const stream = {} as MediaStream;
  assert.equal(await requestArCameraStream(async constraints => {
    requests.push(constraints);
    if (requests.length < 3) throw new DOMException("Unsupported size", "OverconstrainedError");
    return stream;
  }, new AbortController().signal, () => {}, "rear-camera"), stream);
  assert.equal(requests.length, 3);
  for (const request of requests) {
    assert.equal(request.audio, false);
    assert.equal(typeof request.video, "object");
    const video = request.video as MediaTrackConstraints;
    assert.deepEqual(video.deviceId, { exact: "rear-camera" });
    assert.equal(video.facingMode, undefined);
  }
  assert.deepEqual((requests[0].video as MediaTrackConstraints).width, { ideal: 1920 });
  assert.deepEqual((requests[1].video as MediaTrackConstraints).width, { ideal: 1280 });
  assert.equal((requests[2].video as MediaTrackConstraints).width, undefined);
});

test("a missing selected camera reports failure without opening the default camera", async () => {
  let requests = 0;
  await assert.rejects(requestArCameraStream(async constraints => {
    requests++;
    assert.deepEqual((constraints.video as MediaTrackConstraints).deviceId, { exact: "removed-camera" });
    throw new DOMException("Camera removed", "NotFoundError");
  }, new AbortController().signal, () => assert.fail("retried"), "removed-camera"), { name: "NotFoundError" });
  assert.equal(requests, 1);
});
