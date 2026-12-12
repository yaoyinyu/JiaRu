import type { ImagePixels } from "../nail-image-detection.ts";
import { getNailTextureModelRuntime } from "./model-runtime.ts";
import { preprocessNailTextureImage } from "./preprocess.ts";
import {
  decodePrototypeShape,
  postprocessNailTextureDetections,
  selectDetectionTensor,
  selectPrototypeTensor,
  type ModelTensorLike,
} from "./postprocess.ts";
import { createArSegMask, type ArSegFrameIdentity, type ArSegMask } from "../ar-seg-mask.ts";
import { getArSegMaskContourPolygons, type ArSegContourPolygon } from "../ar-seg-contour.ts";
import type { ArSegSourceCrop } from "../ar-seg-crop.ts";

export type { ArSegFrameIdentity, ArSegMask } from "../ar-seg-mask.ts";

/** Stage A 粗分割实例（归一化到源图 0–1）。仅粗遮罩几何，不含 Stage B 精修。 */
export interface NailCoarseInstance {
  cx: number;
  cy: number;
  w: number;
  h: number;
  angle: number;
  score: number;
  /** Real decoded Stage-A pixels. Missing pixels provide no automatic positive evidence. */
  mask?: ArSegMask;
  /** Isolated display contour; association and texture bounds retain the binary mask. */
  contour?: ArSegContourPolygon[];
}

export interface StageACoarseResult {
  instances: NailCoarseInstance[];
  elapsedMs: number;
  warnings: string[];
  available: boolean;
  timings?: { runtimeMs: number; preprocessMs: number; inferenceMs: number; decodeMs: number };
}

export interface ArSegKeyframeRequest extends ArSegFrameIdentity {
  id: string;
  imageBitmap: ImageBitmap;
  /** Optional source-pixel crop; output masks are mapped back to the full source frame. */
  sourceCrop?: ArSegSourceCrop;
  /** Local regression capture; copies outputs without changing inference or decoding. */
  captureRaw?: boolean;
}

export type ArSegWorkerRequest = ArSegKeyframeRequest | { type: "warmup" };
export interface ArSegWorkerReady {
  type: "ready";
  available: boolean;
  threads?: number;
  backend?: "webgpu" | "wasm" | "fallback";
}
export interface ArSegWorkerBooted { type: "booted" }
export interface ArSegWorkerRaw {
  type: "raw";
  id: string;
  outputs: { name: string; dims: readonly number[]; data: Float32Array }[];
}

export interface ArSegKeyframeResponse extends ArSegFrameIdentity {
  id: string;
  instances: NailCoarseInstance[];
  sourceCrop?: ArSegSourceCrop;
  elapsedMs: number;
  warnings: string[];
  available: boolean;
  timings?: StageACoarseResult["timings"];
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/**
 * M3 关键帧粗分割：只跑已发布浏览器模型的 Stage A（512 letterbox、WASM 单后端），
 * 不跑 Stage B 逐 ROI 精修（完整提取链 P95 4.87s 不可实时）。返回粗实例供
 * `ar-seg-keyframe.ts` 做实例→手指关联与滞回，融合进实时可见性（覆盖分布外召回）。
 * 模型不可用/推理失败返回空实例，实时链路回退几何先验，不阻塞主跟踪。
 */
export async function runStageACoarse(
  source: ImagePixels,
  options: { manifestUrl?: string; maxCandidates?: number;
    includeContour?: boolean;
    onOutputs?: (outputs: Record<string, ModelTensorLike>, input: { data: Float32Array; dims: readonly number[] }) => void } = {},
): Promise<StageACoarseResult> {
  const startedAt = nowMs();
  let runtime: Awaited<ReturnType<typeof getNailTextureModelRuntime>>;
  try {
    runtime = await getNailTextureModelRuntime(options.manifestUrl);
  } catch {
    return { instances: [], elapsedMs: 0, warnings: ["stage_a_manifest_error"], available: false };
  }
  if (!runtime.available || !runtime.session || !runtime.ort?.Tensor || !runtime.info) {
    return { instances: [], elapsedMs: 0, warnings: [...runtime.warnings], available: false };
  }
  try {
    const readyAt = nowMs();
    const preprocess = preprocessNailTextureImage(source, runtime.info.inputSize);
    const tensor = new runtime.ort.Tensor("float32", preprocess.tensorData, preprocess.tensorShape);
    const session = runtime.session as {
      inputNames?: string[];
      run: (feeds: Record<string, unknown>) => Promise<Record<string, unknown>>;
    };
    const preparedAt = nowMs();
    const outputs = await session.run({ [session.inputNames?.[0] ?? "images"]: tensor });
    const inferredAt = nowMs();
    const modelOutputs = outputs as Record<string, ModelTensorLike>;
    options.onOutputs?.(modelOutputs, { data: preprocess.tensorData, dims: preprocess.tensorShape });
    const prototype = selectPrototypeTensor(modelOutputs, selectDetectionTensor(modelOutputs));
    const prototypeShape = prototype ? decodePrototypeShape(prototype) : null;
    const candidates = postprocessNailTextureDetections(
      modelOutputs,
      preprocess,
      {
        maxCandidates: options.maxCandidates ?? 10,
        scoreThreshold: runtime.info.scoreThreshold,
        includeMaskProbabilities: options.includeContour,
      },
    );
    const instances: NailCoarseInstance[] = candidates.map(c => {
      const mask = prototypeShape ? createArSegMask(c.mask, {
        originalWidth: source.width,
        originalHeight: source.height,
        inputSize: preprocess.inputSize,
        resizedWidth: preprocess.resizedWidth ?? preprocess.inputSize,
        resizedHeight: preprocess.resizedHeight ?? preprocess.inputSize,
        padLeft: preprocess.padLeft ?? 0,
        padTop: preprocess.padTop ?? 0,
        prototypeWidth: prototypeShape.width,
        prototypeHeight: prototypeShape.height,
      }) : undefined;
      const contour = options.includeContour ? getArSegMaskContourPolygons(mask, c.mask?.probabilities) : undefined;
      return {
        cx: c.cx / source.width,
        cy: c.cy / source.height,
        w: c.width / source.width,
        h: c.length / source.height,
        angle: c.angle,
        score: c.score,
        mask,
        ...(contour?.length ? { contour } : {}),
      };
    });
    return {
      instances,
      elapsedMs: nowMs() - startedAt,
      warnings: [...runtime.warnings],
      available: true,
      timings: { runtimeMs: readyAt - startedAt, preprocessMs: preparedAt - readyAt,
        inferenceMs: inferredAt - preparedAt, decodeMs: nowMs() - inferredAt },
    };
  } catch {
    return { instances: [], elapsedMs: 0, warnings: ["stage_a_inference_error"], available: false };
  }
}
