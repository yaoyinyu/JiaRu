import assert from "node:assert/strict";
import test from "node:test";
import {
  rgbaLuminance,
  prepareImageMotionSourceFrame,
  prepareImageMotionTarget,
  estimatePreparedImageTranslation,
} from "../src/lib/ar-image-motion.ts";
import { createArImageMotionEngine } from "../src/lib/ar-image-motion-worker.ts";

const WIDTH = 128, HEIGHT = 128;
const bounds = { x: 22, y: 22, width: 84, height: 84 };

/** 稳定的小型纹理夹具，不依赖本地照片或机器报告。 */
function fixture() {
  let seed = 319;
  const raw = new Float32Array(WIDTH * HEIGHT);
  for (let i = 0; i < raw.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; raw[i] = seed >>> 24; }
  const rgba = new Uint8ClampedArray(raw.length * 4);
  const kernel = [1, 4, 6, 4, 1];
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
    let value = 0;
    for (let yy = -2; yy <= 2; yy++) for (let xx = -2; xx <= 2; xx++) {
      value += raw[Math.max(0, Math.min(HEIGHT - 1, y + yy)) * WIDTH + Math.max(0, Math.min(WIDTH - 1, x + xx))] * kernel[xx + 2] * kernel[yy + 2] / 256;
    }
    const i = (y * WIDTH + x) * 4;
    rgba[i] = rgba[i + 1] = rgba[i + 2] = Math.round(value); rgba[i + 3] = 255;
  }
  return rgba;
}

function shifted(source: Float32Array, dx: number, dy: number) {
  const output = new Float32Array(source.length);
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
    const sx = x - dx, sy = y - dy;
    if (sx < 0 || sy < 0 || sx >= WIDTH - 1 || sy >= HEIGHT - 1) continue;
    const xx = Math.floor(sx), yy = Math.floor(sy), fx = sx - xx, fy = sy - yy;
    output[y * WIDTH + x] = (source[yy * WIDTH + xx] * (1 - fx) + source[yy * WIDTH + xx + 1] * fx) * (1 - fy) +
      (source[(yy + 1) * WIDTH + xx] * (1 - fx) + source[(yy + 1) * WIDTH + xx + 1] * fx) * fy;
  }
  return output;
}

test("图像运动在独立纹理夹具上恢复整数与亚像素位移", () => {
  const pixels = rgbaLuminance(fixture(), WIDTH, HEIGHT);
  const frame = prepareImageMotionSourceFrame(pixels, WIDTH, HEIGHT);
  const target = prepareImageMotionTarget(frame, bounds);
  for (const [dx, dy] of [[0, 0], [3, -2], [-4, 1], [.5, -.5], [-1.25, 2.5]]) {
    const result = estimatePreparedImageTranslation(target, shifted(pixels, dx, dy));
    assert.ok(result.accepted, JSON.stringify(result));
    assert.ok(Math.hypot(result.e - dx, result.f - dy) <= .5);
  }
});

test("平坦、周期纹理和冲突运动不产生确定平移", () => {
  for (const periodic of [false, true]) {
    const pixels = new Float32Array(WIDTH * HEIGHT);
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) pixels[y * WIDTH + x] = periodic ? 30 + 180 * ((Math.floor(x / 3) + Math.floor(y / 3)) % 2) : 127;
    const target = prepareImageMotionTarget(prepareImageMotionSourceFrame(pixels, WIDTH, HEIGHT), bounds);
    assert.equal(estimatePreparedImageTranslation(target, pixels).accepted, false);
  }
  const source = rgbaLuminance(fixture(), WIDTH, HEIGHT), left = shifted(source, 3, -2), right = shifted(source, -3, 2);
  for (let y = 0; y < HEIGHT; y++) for (let x = WIDTH / 2; x < WIDTH; x++) left[y * WIDTH + x] = right[y * WIDTH + x];
  const target = prepareImageMotionTarget(prepareImageMotionSourceFrame(source, WIDTH, HEIGHT), bounds);
  assert.equal(estimatePreparedImageTranslation(target, left).accepted, false);
});

test("源像素与窗口由准备结果独立持有，调用方改写不污染缓存", () => {
  const source = rgbaLuminance(fixture(), WIDTH, HEIGHT), current = shifted(source, 3, -2), box = { ...bounds };
  const target = prepareImageMotionTarget(prepareImageMotionSourceFrame(source, WIDTH, HEIGHT), box);
  const before = estimatePreparedImageTranslation(target, current);
  assert.ok(before.accepted);
  source.fill(0); box.width = 1; box.x = 0;
  assert.deepEqual(estimatePreparedImageTranslation(target, current), before);
  assert.throws(() => prepareImageMotionSourceFrame(new Float32Array(WIDTH * HEIGHT).fill(NaN), WIDTH, HEIGHT), RangeError);
  assert.throws(() => estimatePreparedImageTranslation(target, new Float32Array(1)), RangeError);
  assert.equal(estimatePreparedImageTranslation(target, new Float32Array(WIDTH * HEIGHT).fill(NaN)).accepted, false);
});

test("运动线程缓存最多两个源，身份错配和超过150毫秒的源被拒绝", () => {
  const engine = createArImageMotionEngine(), rgba = fixture();
  const identity = (sequence: number) => ({ sessionEpoch: 1, sequence, mediaTime: 1 + sequence / 1000, capturedAt: 1000 + sequence,
    sourceWidth: WIDTH, sourceHeight: HEIGHT, layoutKey: "128:128" });
  for (let sequence = 1; sequence <= 3; sequence++) {
    const response = engine.handle({ type: "prepare", id: sequence, generation: 1, source: identity(sequence), rgba, regions: [{ key: "index", bounds }] });
    assert.equal(response.type, "prepared");
    if (response.type === "prepared") assert.equal(response.retained.length, Math.min(sequence, 2));
  }
  const missing = engine.handle({ type: "estimate", id: 4, generation: 1, source: identity(1), current: identity(4), rgba, keys: ["index"] });
  assert.equal(missing.type, "rejected"); if (missing.type === "rejected") assert.equal(missing.reason, "missing_source");
  const stale = engine.handle({ type: "estimate", id: 5, generation: 1, source: identity(3), current: identity(154), rgba, keys: ["index"] });
  assert.equal(stale.type, "rejected");
  const mismatch = engine.handle({ type: "estimate", id: 6, generation: 1, source: { ...identity(3), capturedAt: 1002 }, current: identity(4), rgba, keys: ["index"] });
  assert.equal(mismatch.type, "rejected");
  engine.prune({ type: "prune", generation: 0, sources: [identity(3)] });
  assert.equal(engine.handle({ type: "estimate", id: 7, generation: 1, source: identity(3), current: identity(4), rgba, keys: ["index"] }).type, "estimated");
  engine.prune({ type: "prune", generation: 1, sources: [{ ...identity(3), capturedAt: 1002 }] });
  assert.equal(engine.handle({ type: "estimate", id: 8, generation: 1, source: identity(3), current: identity(4), rgba, keys: ["index"] }).type, "estimated");
  engine.prune({ type: "prune", generation: 1, sources: [identity(3)] });
  assert.equal(engine.handle({ type: "estimate", id: 9, generation: 1, source: identity(3), current: identity(4), rgba, keys: ["index"] }).type, "rejected");
});
