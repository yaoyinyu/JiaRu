import assert from "node:assert/strict";
import test from "node:test";
import { createArCameraSession } from "../src/lib/ar-camera-session.ts";

class TestVideo extends EventTarget {
  readyState = 0;
  srcObject: MediaStream | null = null;
}

function testStream(stop: () => void): MediaStream {
  return { getTracks: () => [{ stop }] } as MediaStream;
}

test("closing aborts readiness, then releases the loop, tracker and stream once", async () => {
  const video = new TestVideo();
  const session = createArCameraSession(video as unknown as HTMLVideoElement);
  const released: string[] = [];
  session.attachStream(testStream(() => released.push("stream")));
  session.own(() => {
    released.push("tracker");
    throw new Error("tracker failed to close");
  });
  session.own(() => { released.push("loop"); });
  const waiting = session.waitForVideo("loadedmetadata", 1, 10_000);

  session.close();
  session.close();

  await assert.rejects(waiting, { name: "AbortError" });
  assert.equal(video.srcObject, null);
  assert.deepEqual(released, ["loop", "tracker", "stream"]);
});

test("a camera granted after cancellation is stopped without replacing the active stream", () => {
  const video = new TestVideo();
  const previous = createArCameraSession(video as unknown as HTMLVideoElement);
  const current = createArCameraSession(video as unknown as HTMLVideoElement);
  const stream = testStream(() => {});
  let lateStops = 0;

  previous.close();
  current.attachStream(stream);
  assert.throws(() => previous.attachStream(testStream(() => { lateStops++; })), {
    name: "AbortError",
  });

  assert.equal(lateStops, 1);
  assert.equal(video.srcObject, stream);
  current.close();
});

test("readiness accepts existing metadata and rejects video errors during playback startup", async () => {
  const video = new TestVideo();
  const session = createArCameraSession(video as unknown as HTMLVideoElement);
  video.readyState = 1;
  await session.waitForVideo("loadedmetadata", 1, 10_000);

  const waiting = session.waitForVideo("canplay", 3, 10_000, true);
  video.dispatchEvent(new Event("error"));

  await assert.rejects(waiting, /视频加载失败/);
  session.close();
});

test("releasing an old stream leaves the currently attached stream intact", () => {
  const video = new TestVideo();
  const previous = createArCameraSession(video as unknown as HTMLVideoElement);
  const current = createArCameraSession(video as unknown as HTMLVideoElement);
  let oldStops = 0;
  const stream = testStream(() => {});
  previous.attachStream(testStream(() => { oldStops++; }));
  current.attachStream(stream);

  previous.close();

  assert.equal(oldStops, 1);
  assert.equal(video.srcObject, stream);
  current.close();
});

test("initialization completion keeps the active camera session open", async () => {
  const video = new TestVideo();
  const session = createArCameraSession(video as unknown as HTMLVideoElement);
  let stops = 0;
  const stream = testStream(() => { stops++; });
  session.attachStream(stream);
  assert.equal(await session.waitForTask(Promise.resolve("ready"), 1000, "timeout"), "ready");
  assert.equal(session.signal.aborted, false);
  assert.equal(video.srcObject, stream);
  assert.equal(stops, 0);
  session.close();
});

test("cancelling initialization rejects immediately and ignores late completion", async () => {
  const video = new TestVideo();
  const session = createArCameraSession(video as unknown as HTMLVideoElement);
  let finish!: (value: string) => void;
  let stops = 0;
  session.attachStream(testStream(() => { stops++; }));
  const pending = session.waitForTask(new Promise<string>(resolve => { finish = resolve; }), 1000, "timeout");
  session.close();
  await assert.rejects(pending, { name: "AbortError" });
  finish("late");
  await Promise.resolve();
  assert.equal(video.srcObject, null);
  assert.equal(stops, 1);
});

test("initialization timeout remains bounded and observes a later rejection", async () => {
  const video = new TestVideo();
  const session = createArCameraSession(video as unknown as HTMLVideoElement);
  let fail!: (reason: Error) => void;
  const task = new Promise<void>((_resolve, reject) => { fail = reject; });
  await assert.rejects(session.waitForTask(task, 1, "initialization timeout"), /initialization timeout/);
  session.close();
  fail(new Error("late initialization failure"));
  await Promise.resolve();
  assert.equal(session.signal.aborted, true);
});

test("an already closed session also observes a rejected initialization task", async () => {
  const session = createArCameraSession(new TestVideo() as unknown as HTMLVideoElement);
  session.close();
  await assert.rejects(session.waitForTask(Promise.reject(new Error("late task")), 1000, "timeout"), { name: "AbortError" });
});

class TestCameraTrack extends EventTarget {
  kind = "video";
  readyState = "live";
  stops = 0;
  stop() { this.stops++; this.readyState = "ended"; }
  end() { this.readyState = "ended"; this.dispatchEvent(new Event("ended")); }
}

function cameraStream(track: TestCameraTrack): MediaStream {
  return { getTracks: () => [track] } as unknown as MediaStream;
}

test("native track ending cancels initialization and releases all owned work once", async () => {
  const video = new TestVideo(), track = new TestCameraTrack();
  const session = createArCameraSession(video as unknown as HTMLVideoElement);
  let released = 0, ended = 0;
  session.attachStream(cameraStream(track), () => { ended++; });
  session.own(() => { released++; });
  const waiting = session.waitForVideo("loadedmetadata", 1, 10_000);
  track.end();
  track.end();
  session.close();
  await assert.rejects(waiting, { name: "AbortError" });
  assert.equal(session.signal.aborted, true);
  assert.equal(video.srcObject, null);
  assert.equal(released, 1);
  assert.equal(ended, 1);
  assert.equal(track.stops, 1);
});

test("an old track ending releases its session without resetting the new camera", () => {
  const video = new TestVideo(), oldTrack = new TestCameraTrack(), newTrack = new TestCameraTrack();
  const previous = createArCameraSession(video as unknown as HTMLVideoElement);
  const current = createArCameraSession(video as unknown as HTMLVideoElement);
  let oldEnded = 0, newEnded = 0;
  previous.attachStream(cameraStream(oldTrack), () => { oldEnded++; });
  const stream = cameraStream(newTrack);
  current.attachStream(stream, () => { newEnded++; });
  oldTrack.end();
  assert.equal(previous.signal.aborted, true);
  assert.equal(current.signal.aborted, false);
  assert.equal(video.srcObject, stream);
  assert.equal(oldEnded, 0);
  assert.equal(newEnded, 0);
  current.close();
});

test("an already ended camera aborts attachment and skips further initialization", () => {
  const video = new TestVideo(), track = new TestCameraTrack();
  const session = createArCameraSession(video as unknown as HTMLVideoElement);
  let ended = 0;
  track.end();
  assert.throws(() => session.attachStream(cameraStream(track), () => { ended++; }), { name: "AbortError" });
  assert.equal(session.signal.aborted, true);
  assert.equal(video.srcObject, null);
  assert.equal(ended, 1);
});

test("explicit shutdown removes the ended listener before a later camera event", () => {
  const session = createArCameraSession(new TestVideo() as unknown as HTMLVideoElement);
  const track = new TestCameraTrack();
  let ended = 0;
  session.attachStream(cameraStream(track), () => { ended++; });
  session.close();
  track.end();
  assert.equal(ended, 0);
  assert.equal(track.stops, 1);
});
