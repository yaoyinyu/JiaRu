import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { copyArSegFrameIdentity, isArSegFrameIdentityValid } from "../src/lib/ar-seg-mask.ts";
import { isArSegSourceCropValid, mapArSegCropInstancesToSource } from "../src/lib/ar-seg-crop.ts";
import type {
  ArSegKeyframeRequest,
  ArSegWorkerRequest,
  ArSegWorkerReady,
  ArSegWorkerBooted,
  ArSegWorkerRaw,
  ArSegKeyframeResponse,
  StageACoarseResult,
} from "../src/lib/nail-texture-recognition/stage-a-coarse.ts";
import type { ArSegSourceCrop } from "../src/lib/ar-seg-crop.ts";

const workerSource = ts.transpileModule(
  readFileSync(new URL("../src/workers/ar-nail-seg.worker.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } },
).outputText;

function harness(options: {
  inferenceError?: boolean; canvasError?: boolean; warmupError?: boolean; unavailable?: boolean;
  contour?: boolean; sourceCrop?: ArSegSourceCrop;
  threadsEnabled?: boolean; isolated?: boolean; hardwareConcurrency?: number;
  webgpuEnabled?: boolean;
} = {}) {
  const responses: ArSegKeyframeResponse[] = [];
  const ready: ArSegWorkerReady[] = [];
  const raw: ArSegWorkerRaw[] = [];
  const outputData = new Float32Array([0.25, -0.75]);
  let inferenceCalls = 0;
  let closeCalls = 0;
  let canvasCreations = 0;
  let contextCreations = 0;
  let pixelReadFailure = false;
  const inputFrames: { width: number; height: number; data: Uint8ClampedArray }[] = [];
  const ort = { env: { wasm: { numThreads: 1 } } };
  const initializationThreads: number[] = [];
  const backendPreferences: ((readonly ("webgpu" | "wasm")[]) | undefined)[] = [];
  const contourOptions: (boolean | undefined)[] = [];
  const result: StageACoarseResult = {
    available: true, elapsedMs: 12, warnings: [],
    instances: [{
      cx: 0.5, cy: 0.5, w: 0.2, h: 0.2, angle: 0, score: 0.9,
      mask: {
        width: 2, height: 1, data: new Uint8Array([1, 0]), originX: 0, originY: 0,
        scaleX: 2, scaleY: 2, sourceWidth: 4, sourceHeight: 2,
      },
    }],
  };
  const selfMock = {
    crossOriginIsolated: options.isolated ?? false,
    navigator: { hardwareConcurrency: options.hardwareConcurrency ?? 32 },
    onmessage: undefined as unknown as (event: { data: ArSegWorkerRequest }) => Promise<void>,
    postMessage(response: ArSegKeyframeResponse | ArSegWorkerReady | ArSegWorkerBooted | ArSegWorkerRaw) {
      if ("type" in response) {
        if (response.type === "ready") ready.push(response);
        if (response.type === "raw") raw.push(response);
      }
      else responses.push(response);
    },
  };
  class SyntheticCanvas {
    readonly width: number;
    readonly height: number;
    private pixels: Uint8ClampedArray;
    constructor(width: number, height: number) {
      this.width = width; this.height = height;
      this.pixels = new Uint8ClampedArray(width * height * 4);
      canvasCreations += 1;
    }
    getContext() {
      contextCreations += 1;
      if (options.canvasError) return null;
      return {
        clearRect: () => this.pixels.fill(0),
        drawImage: (bitmap: ImageBitmap & { pixels?: Uint8ClampedArray }) => {
          if (!bitmap.pixels) return;
          for (let i = 0; i < bitmap.pixels.length; i += 4) {
            // 透明源像素不会擦掉旧目标，须由生产转换器先清空。
            if (bitmap.pixels[i + 3]) this.pixels.set(bitmap.pixels.subarray(i, i + 4), i);
          }
        },
        getImageData: () => {
          if (pixelReadFailure) { pixelReadFailure = false; throw new Error("synthetic_pixel_read_failure"); }
          return { width: this.width, height: this.height, data: this.pixels.slice() };
        },
      };
    }
  }
  runInNewContext(workerSource, {
    exports: {}, self: selfMock, OffscreenCanvas: SyntheticCanvas,
    process: { env: { NEXT_PUBLIC_AR_SEG_CONTOUR: options.contour ? "1" : undefined,
      NEXT_PUBLIC_AR_SEG_THREADS: options.threadsEnabled ? "1" : undefined,
      NEXT_PUBLIC_AR_SEG_WEBGPU: options.webgpuEnabled ? "1" : undefined } },
    require(specifier: string) {
      if (specifier === "onnxruntime-web/wasm") return ort;
      if (specifier === "@/lib/ar-seg-mask") return { copyArSegFrameIdentity, isArSegFrameIdentityValid };
      if (specifier === "@/lib/ar-seg-crop") return { isArSegSourceCropValid, mapArSegCropInstancesToSource };
      if (specifier === "@/lib/nail-texture-recognition/model-runtime") return {
        async getNailTextureModelRuntime(_manifestUrl?: string,
          runtimeOptions?: { backendPreferences?: readonly ("webgpu" | "wasm")[] }) {
          initializationThreads.push(ort.env.wasm.numThreads);
          backendPreferences.push(runtimeOptions?.backendPreferences);
          if (options.warmupError) throw Error("synthetic_warmup_failure");
          return { available: !options.unavailable, backend: options.webgpuEnabled ? "webgpu" : "wasm" };
        },
      };
      if (specifier === "@/lib/nail-texture-recognition/stage-a-coarse") return {
        async runStageACoarse(source: { width: number; height: number; data: Uint8ClampedArray }, capture?: { includeContour?: boolean; onOutputs?(outputs: unknown, input: unknown): void }) {
          inferenceCalls += 1;
          inputFrames.push(source);
          contourOptions.push(capture?.includeContour);
          if (options.inferenceError) throw new Error("synthetic_failure");
          capture?.onOutputs?.({ det: { dims: [1, 2], data: outputData } }, { dims: [1, 2], data: outputData });
          return result;
        },
      };
      throw new Error(`Unexpected worker dependency ${specifier}`);
    },
  });
  const request: ArSegKeyframeRequest = {
    id: "seg-8", sessionEpoch: 3, sequence: 8, mediaTime: 2.3, capturedAt: 1234,
    sourceWidth: 4, sourceHeight: 2, layoutKey: "synthetic-front",
    ...(options.sourceCrop ? { sourceCrop: options.sourceCrop } : {}),
    imageBitmap: {
      width: options.sourceCrop?.width ?? 4,
      height: options.sourceCrop?.height ?? 2,
      close() { closeCalls += 1; },
    } as unknown as ImageBitmap,
  };
  return {
    request, responses, ready, raw, outputData, result, contourOptions, initializationThreads, backendPreferences, inputFrames,
    warmup: () => selfMock.onmessage({ data: { type: "warmup" } }),
    send: () => selfMock.onmessage({ data: request }),
    sendFrame: (width: number, height: number, pixels: Uint8ClampedArray) => selfMock.onmessage({ data: {
      ...request, sourceCrop: undefined, sourceWidth: width, sourceHeight: height,
      imageBitmap: { width, height, pixels, close() { closeCalls += 1; } } as unknown as ImageBitmap,
    } }),
    failNextPixelRead() { pixelReadFailure = true; },
    get inferenceCalls() { return inferenceCalls; },
    get closeCalls() { return closeCalls; },
    get canvasCreations() { return canvasCreations; },
    get contextCreations() { return contextCreations; },
  };
}

test("contour is opt-in and composes with RAW capture without altering the source identity", async () => {
  for (const enabled of [false, true]) {
    const worker = harness({ contour: enabled });
    worker.request.captureRaw = true;
    await worker.send();
    assert.deepEqual(worker.contourOptions, [enabled]);
    assert.equal(worker.raw.length, 1);
    assert.deepEqual(copyArSegFrameIdentity(worker.responses[0]), copyArSegFrameIdentity(worker.request));
  }
});

test("model warmup loads without consuming a source frame or running inference", async () => {
  const worker = harness();
  await worker.warmup();
  assert.deepEqual(worker.ready.map(item => ({ ...item })), [{
    type: "ready", available: true, threads: 1, backend: "wasm",
  }]);
  assert.equal(worker.responses.length, 0);
  assert.equal(worker.inferenceCalls, 0);
  assert.equal(worker.closeCalls, 0);
  await worker.send();
  assert.equal(worker.inferenceCalls, 1);
  assert.equal(worker.responses[0].capturedAt, worker.request.capturedAt);
});

test("isolated segmentation opts into two threads before model creation and preserves single-thread fallback", async () => {
  for (const [enabled, isolated, hardware, expected] of [
    [true, true, 32, 2], [true, true, 3, 2], [true, true, 2, 1],
    [true, true, 1, 1], [true, true, 0, 1], [true, false, 32, 1], [false, true, 32, 1],
  ] as const) {
    const worker = harness({ threadsEnabled: enabled, isolated, hardwareConcurrency: hardware });
    await worker.warmup();
    assert.deepEqual(worker.initializationThreads, [expected]);
    assert.equal(worker.ready[0].threads, expected);
    assert.equal(worker.inferenceCalls, 0);
    await worker.send();
    assert.equal(worker.inferenceCalls, 1);
    assert.equal(worker.closeCalls, 1);
    assert.deepEqual(copyArSegFrameIdentity(worker.responses[0]), copyArSegFrameIdentity(worker.request));
  }
});

test("WebGPU segmentation is opt-in and keeps WASM as a fallback", async () => {
  for (const enabled of [false, true]) {
    const worker = harness({ webgpuEnabled: enabled, threadsEnabled: true, isolated: true });
    await worker.warmup();
    assert.deepEqual(worker.backendPreferences.map(value => value ? [...value] : value), [
      enabled ? ["webgpu", "wasm"] : undefined,
    ]);
    assert.equal(worker.ready[0].backend, enabled ? "webgpu" : "wasm");
    assert.equal(worker.inferenceCalls, 0);
  }
});

test("opt-in raw capture copies the input and outputs while preserving model data and source response", async () => {
  const worker = harness();
  worker.request.captureRaw = true;
  await worker.send();
  assert.equal(worker.raw.length, 1);
  assert.deepEqual(Array.from(worker.raw[0].outputs[0].data), [0.25, -0.75]);
  assert.deepEqual(Array.from(worker.raw[0].outputs[1].data), [0.25, -0.75]);
  worker.raw[0].outputs[1].data[0] = 99;
  assert.equal(worker.outputData[0], 0.25);
  assert.equal(worker.responses[0].instances[0].mask?.data, worker.result.instances[0].mask?.data);
  assert.equal(worker.responses[0].capturedAt, worker.request.capturedAt);
});

test("unavailable and failed warmup report failure with no source evidence", async () => {
  for (const options of [{ unavailable: true }, { warmupError: true }]) {
    const worker = harness(options);
    await worker.warmup();
    assert.equal(worker.ready[0].available, false);
    assert.equal(worker.responses.length, 0);
    assert.equal(worker.inferenceCalls, 0);
  }
});

test("segmentation Worker echoes the exact source identity and actual mask", async () => {
  const worker = harness();
  await worker.send();
  assert.equal(worker.responses.length, 1);
  assert.equal(worker.inferenceCalls, 1);
  assert.equal(worker.closeCalls, 1);
  assert.deepEqual(copyArSegFrameIdentity(worker.responses[0]), copyArSegFrameIdentity(worker.request));
  assert.equal(worker.responses[0].id, worker.request.id);
  assert.equal(worker.responses[0].instances[0].mask?.data, worker.result.instances[0].mask?.data);
  assert.equal(worker.responses[0].available, true);
});

test("cropped worker input maps its detections and mask back to the full source frame", async () => {
  const sourceCrop = { x: 1, y: 0, width: 2, height: 2 };
  const worker = harness({ sourceCrop });
  await worker.send();
  const response = worker.responses[0];
  const instance = response.instances[0];
  assert.deepEqual(response.sourceCrop, sourceCrop);
  assert.equal(instance.cx, 0.5);
  assert.equal(instance.cy, 0.5);
  assert.equal(instance.w, 0.1);
  assert.equal(instance.h, 0.2);
  assert.equal(instance.mask?.originX, 1);
  assert.equal(instance.mask?.originY, 0);
  assert.equal(instance.mask?.sourceWidth, 4);
  assert.equal(instance.mask?.sourceHeight, 2);
  assert.equal(worker.inferenceCalls, 1);
  assert.equal(worker.closeCalls, 1);
});

test("bitmap and frame dimensions disagree: no model call, bitmap closes, empty identity-bound failure", async () => {
  const worker = harness();
  worker.request.sourceWidth = 5;
  await worker.send();
  assert.equal(worker.inferenceCalls, 0);
  assert.equal(worker.closeCalls, 1);
  assert.deepEqual(copyArSegFrameIdentity(worker.responses[0]), copyArSegFrameIdentity(worker.request));
  assert.equal(worker.responses[0].instances.length, 0);
  assert.equal(worker.responses[0].available, false);
});

test("synthetic pixel-read failure releases bitmap and preserves the source identity", async () => {
  const worker = harness({ canvasError: true });
  await worker.send();
  assert.equal(worker.inferenceCalls, 0);
  assert.equal(worker.closeCalls, 1);
  assert.deepEqual(copyArSegFrameIdentity(worker.responses[0]), copyArSegFrameIdentity(worker.request));
  assert.equal(worker.responses[0].available, false);
});

test("synthetic inference failure reports no positive mask and keeps capture time unchanged", async () => {
  const worker = harness({ inferenceError: true });
  await worker.send();
  assert.equal(worker.closeCalls, 1);
  assert.equal(worker.responses[0].instances.length, 0);
  assert.equal(worker.responses[0].capturedAt, 1234);
  assert.equal(worker.responses[0].available, false);
});

test("reused same-size canvas clears prior opaque pixels and keeps earlier input bytes independent", async () => {
  const worker = harness();
  const opaque = new Uint8ClampedArray(32).fill(255);
  const transparent = new Uint8ClampedArray(32);
  await worker.sendFrame(4, 2, opaque);
  await worker.sendFrame(4, 2, transparent);
  assert.equal(worker.canvasCreations, 1);
  assert.equal(worker.contextCreations, 1);
  assert.deepEqual(worker.inputFrames[0].data, opaque);
  assert.deepEqual(worker.inputFrames[1].data, transparent);
  assert.equal(worker.closeCalls, 2);
});

test("canvas cache changes dimensions without stretching or retaining a prior input size", async () => {
  const worker = harness();
  for (const [width, height] of [[4, 2], [2, 3], [2, 3], [4, 2]]) {
    await worker.sendFrame(width, height, new Uint8ClampedArray(width * height * 4).fill(255));
  }
  assert.equal(worker.canvasCreations, 3);
  assert.equal(worker.contextCreations, 3);
  assert.deepEqual(worker.inputFrames.map(frame => [frame.width, frame.height, frame.data.length]),
    [[4, 2, 32], [2, 3, 24], [2, 3, 24], [4, 2, 32]]);
  assert.equal(worker.closeCalls, 4);
});

test("pixel-read failure closes the input, reports failure, and recreates the cache for recovery", async () => {
  const worker = harness();
  await worker.sendFrame(4, 2, new Uint8ClampedArray(32).fill(255));
  worker.failNextPixelRead();
  await worker.sendFrame(4, 2, new Uint8ClampedArray(32));
  await worker.sendFrame(4, 2, new Uint8ClampedArray(32));
  assert.equal(worker.responses[0].available, true);
  assert.equal(worker.responses[1].available, false);
  assert.equal(worker.responses[1].instances.length, 0);
  assert.equal(worker.responses[2].available, true);
  assert.equal(worker.canvasCreations, 2);
  assert.equal(worker.inferenceCalls, 2);
  assert.equal(worker.closeCalls, 3);
  assert.deepEqual(worker.inputFrames[1].data, new Uint8ClampedArray(32));
});
