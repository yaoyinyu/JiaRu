import { runStageACoarse } from "@/lib/nail-texture-recognition/stage-a-coarse";
import type {
  ArSegWorkerRequest,
  ArSegKeyframeResponse,
} from "@/lib/nail-texture-recognition/stage-a-coarse";
import { getNailTextureModelRuntime } from "@/lib/nail-texture-recognition/model-runtime";
import { copyArSegFrameIdentity, isArSegFrameIdentityValid } from "@/lib/ar-seg-mask";
import { isArSegSourceCropValid, mapArSegCropInstancesToSource } from "@/lib/ar-seg-crop";

let inputCanvas: OffscreenCanvas | null = null;
let inputContext: OffscreenCanvasRenderingContext2D | null = null;

async function imageBitmapToImageData(imageBitmap: ImageBitmap): Promise<ImageData> {
  try {
    if (!inputCanvas || !inputContext ||
        inputCanvas.width !== imageBitmap.width || inputCanvas.height !== imageBitmap.height) {
      const canvas = new OffscreenCanvas(imageBitmap.width, imageBitmap.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("worker_2d_context_unavailable");
      inputCanvas = canvas;
      inputContext = context;
    }
    // 透明输入必须覆盖上一帧，保持与每次新建的空画布相同的像素。
    inputContext.clearRect(0, 0, imageBitmap.width, imageBitmap.height);
    inputContext.drawImage(imageBitmap, 0, 0);
    return inputContext.getImageData(0, 0, imageBitmap.width, imageBitmap.height);
  } catch (error) {
    // 读回失败或上下文异常后换新，避免污染后续有效帧。
    inputCanvas = null;
    inputContext = null;
    throw error;
  }
}

// 常驻粗分割 Worker：只跑 Stage A，与主跟踪 Hands 实例隔离，由调用方串行送帧。
self.onmessage = async (event: MessageEvent<ArSegWorkerRequest>) => {
  const request = event.data;
  if ("type" in request && request.type === "warmup") {
    let available = false;
    let threads = 1;
    let backend: "webgpu" | "wasm" | "fallback" = "fallback";
    const runtimeOptions = process.env.NEXT_PUBLIC_AR_SEG_WEBGPU === "1"
      ? { backendPreferences: ["webgpu", "wasm"] as const }
      : {};
    try {
      if (process.env.NEXT_PUBLIC_AR_SEG_THREADS === "1" && self.crossOriginIsolated) {
        const ort = await import("onnxruntime-web/wasm");
        ort.env.wasm.numThreads = Math.min(2, Math.max(1, (self.navigator.hardwareConcurrency || 2) - 1));
        const runtime = await getNailTextureModelRuntime(undefined, runtimeOptions);
        available = runtime.available;
        backend = runtime.backend;
        threads = ort.env.wasm.numThreads;
      } else {
        const runtime = await getNailTextureModelRuntime(undefined, runtimeOptions);
        available = runtime.available;
        backend = runtime.backend;
      }
    } catch { /* ready reports failure */ }
    self.postMessage({ type: "ready", available, threads, backend });
    return;
  }
  if (!("imageBitmap" in request)) return;
  const sourceCrop = request.sourceCrop ?? {
    x: 0, y: 0, width: request.sourceWidth, height: request.sourceHeight,
  };
  try {
    let imageData: ImageData;
    try {
      if (!isArSegFrameIdentityValid(request) ||
          !isArSegSourceCropValid(sourceCrop, request.sourceWidth, request.sourceHeight) ||
          request.imageBitmap.width !== sourceCrop.width || request.imageBitmap.height !== sourceCrop.height) {
        throw new Error("ar_seg_source_identity_mismatch");
      }
      imageData = await imageBitmapToImageData(request.imageBitmap);
    } finally {
      request.imageBitmap.close();
    }
    const result = await runStageACoarse({
      width: imageData.width,
      height: imageData.height,
      data: imageData.data,
    }, {
      includeContour: process.env.NEXT_PUBLIC_AR_SEG_CONTOUR === "1",
      ...(request.captureRaw ? { onOutputs(outputs, input) {
      const copied = Object.entries(outputs).map(([name, tensor]) => ({
        name, dims: tensor.dims ?? [], data: Float32Array.from(tensor.data),
      }));
      copied.unshift({ name: "input", dims: input.dims, data: input.data.slice() });
      self.postMessage({ type: "raw", id: request.id, outputs: copied }, { transfer: copied.map(output => output.data.buffer) });
    } } : {}),
    });
    const response: ArSegKeyframeResponse = {
      id: request.id,
      ...copyArSegFrameIdentity(request),
      sourceCrop,
      instances: mapArSegCropInstancesToSource(
        result.instances, sourceCrop, request.sourceWidth, request.sourceHeight,
      ),
      elapsedMs: result.elapsedMs,
      warnings: result.warnings,
      available: result.available,
      timings: result.timings,
    };
    self.postMessage(response);
  } catch (error) {
    const response: ArSegKeyframeResponse = {
      id: request.id,
      ...copyArSegFrameIdentity(request),
      sourceCrop,
      instances: [],
      elapsedMs: 0,
      warnings: [error instanceof Error ? `ar_seg_worker_error:${error.message}` : "ar_seg_worker_error"],
      available: false,
    };
    self.postMessage(response);
  }
};

// 异步模块加载完成后再接收预热，避免首条消息早于监听器安装。
self.postMessage({ type: "booted" });
