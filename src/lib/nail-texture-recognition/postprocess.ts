import type {
  NailMask,
  NailTextureCandidate,
  NailTextureCandidateConfidence,
} from "./types.ts";
import type { NailTexturePreprocessResult } from "./preprocess.ts";
import { estimateMaskPrincipalAngle, normalizeHalfTurnAngle } from "./mask-orientation.ts";
import { inferSuggestedFingers } from "./finger-assignment.ts";
import { rankNailTextureCandidates } from "./quality.ts";

export { estimateMaskPrincipalAngle, normalizeHalfTurnAngle } from "./mask-orientation.ts";

export interface ModelTensorLike {
  data: ArrayLike<number>;
  dims?: readonly number[];
}

export interface PostprocessModelOutputsOptions {
  maxCandidates?: number;
  scoreThreshold?: number;
  maskThreshold?: number;
  nmsThreshold?: number;
  preNmsTopK?: number;
  includeLowConfidenceCandidates?: boolean;
  /** Retain continuous samples for the isolated AR display contour. */
  includeMaskProbabilities?: boolean;
  /**
   * 直接提供已解析的检测行，跳过张量布局推断。
   * 两阶段路径必须走这个入口：重建的入选张量形状为 [1, 属性数, 入选数]，
   * 当入选数不超过 256 时 flattenDetectionRows 的布局启发式会误判为行主序。
   */
  detectionRows?: NailTextureDetectionRow[];
}

interface CandidateAngleEvidence {
  reliable: boolean;
}

interface RawDetectionCandidate {
  id: string;
  cx: number;
  cy: number;
  width: number;
  length: number;
  score: number;
  coefficients: number[];
}

export function scoreToConfidence(score: number): NailTextureCandidateConfidence {
  if (score >= 0.75) return "high";
  if (score >= 0.5) return "medium";
  return "low";
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function flattenDetectionRows(tensor: ModelTensorLike): number[][] {
  const values = Array.from(tensor.data, (value) => Number(value) || 0);
  const dims = tensor.dims ? Array.from(tensor.dims) : [];

  if (dims.length === 3 && dims[0] === 1) {
    const [, first, second] = dims;
    const output: number[][] = [];
    const looksLikeAttributeCount = (value: number) => value >= 5 && value <= 256;
    const channelMajor =
      looksLikeAttributeCount(first) &&
      (!looksLikeAttributeCount(second) || second > first);

    if (channelMajor) {
      for (let prediction = 0; prediction < second; prediction++) {
        const row: number[] = [];
        for (let attribute = 0; attribute < first; attribute++) {
          row.push(values[attribute * second + prediction] ?? 0);
        }
        output.push(row);
      }
      return output;
    }

    for (let row = 0; row < first; row++) {
      output.push(values.slice(row * second, (row + 1) * second));
    }
    return output;
  }

  if (dims.length === 2) {
    const [rows, cols] = dims;
    const output: number[][] = [];
    for (let row = 0; row < rows; row++) {
      output.push(values.slice(row * cols, (row + 1) * cols));
    }
    return output;
  }

  const fallbackCols = values.length % 6 === 0 ? 6 : values.length % 5 === 0 ? 5 : 0;
  if (fallbackCols > 0) {
    const output: number[][] = [];
    for (let offset = 0; offset < values.length; offset += fallbackCols) {
      output.push(values.slice(offset, offset + fallbackCols));
    }
    return output;
  }

  return [];
}

/** Read dense channel-major outputs without allocating rejected prediction rows. */
function readDenseRawCandidates(tensor: ModelTensorLike, scoreThreshold: number): RawDetectionCandidate[] | null {
  const dims = tensor.dims;
  if (!(tensor.data instanceof Float32Array) || dims?.length !== 3 || dims[0] !== 1) return null;
  const [, attributes, predictions] = dims;
  if (!Number.isSafeInteger(attributes) || !Number.isSafeInteger(predictions) ||
      attributes < 5 || attributes > 256 || predictions <= attributes ||
      tensor.data.length !== attributes * predictions) return null;
  const values = tensor.data;
  const result: RawDetectionCandidate[] = [];
  for (let index = 0; index < predictions; index++) {
    // Preserve flattenDetectionRows' Number(value) || 0 semantics and row order.
    const score = Number(values[4 * predictions + index]) || 0;
    if (!Number.isFinite(score) || !(score >= scoreThreshold)) continue;
    const cx = Number(values[index]) || 0;
    const cy = Number(values[predictions + index]) || 0;
    const width = Number(values[2 * predictions + index]) || 0;
    const length = Number(values[3 * predictions + index]) || 0;
    if (![cx, cy, width, length].every(Number.isFinite) || width <= 0 || length <= 0) continue;
    const coefficients: number[] = [];
    for (let attribute = 5; attribute < attributes; attribute++) {
      coefficients.push(Number(values[attribute * predictions + index]) || 0);
    }
    result.push({ id: `model-raw-${index + 1}`, cx, cy, width, length, score, coefficients });
  }
  return result;
}

function sigmoid(value: number): number {
  return 1 / (1 + Math.exp(-value));
}

function tensorVolume(dims: readonly number[] | undefined): number {
  return dims?.reduce((product, dim) => product * dim, 1) ?? 0;
}

function isPrototypeTensor(tensor: ModelTensorLike): boolean {
  const dims = tensor.dims ? Array.from(tensor.dims) : [];
  return dims.length === 4 || (dims.length === 3 && dims[0] > 1);
}

export function selectDetectionTensor(outputs: Record<string, ModelTensorLike>): ModelTensorLike | null {
  const tensors = Object.values(outputs);
  if (tensors.length === 0) return null;
  return (
    tensors.find((tensor) => {
      const dims = tensor.dims ? Array.from(tensor.dims) : [];
      return dims.length === 2 || (dims.length === 3 && dims[0] === 1);
    }) ?? tensors[0]
  );
}

export function selectPrototypeTensor(
  outputs: Record<string, ModelTensorLike>,
  detectionTensor: ModelTensorLike | null
): ModelTensorLike | null {
  const tensors = Object.values(outputs)
    .filter((tensor) => tensor !== detectionTensor)
    .filter((tensor) => isPrototypeTensor(tensor))
    .sort((a, b) => tensorVolume(b.dims) - tensorVolume(a.dims));
  return tensors[0] ?? null;
}

export function decodePrototypeShape(
  tensor: ModelTensorLike
): { channels: number; height: number; width: number } | null {
  const dims = tensor.dims ? Array.from(tensor.dims) : [];
  if (dims.length === 4 && dims[0] === 1) {
    const [, channels, height, width] = dims;
    return { channels, height, width };
  }
  if (dims.length === 3) {
    const [channels, height, width] = dims;
    return { channels, height, width };
  }
  return null;
}

function decodeCandidateMask(
  prototypeTensor: ModelTensorLike,
  coefficients: number[],
  preprocess: NailTexturePreprocessResult,
  maskThreshold: number,
  modelBox: Pick<RawDetectionCandidate, "cx" | "cy" | "width" | "length">,
  includeProbabilities = false,
): NailMask | undefined {
  const shape = decodePrototypeShape(prototypeTensor);
  if (!shape || coefficients.length === 0) return undefined;

  const { channels, height, width } = shape;
  const source = prototypeTensor.data;
  const padLeft = preprocess.padLeft ?? 0;
  const padTop = preprocess.padTop ?? 0;
  const resizedWidth = preprocess.resizedWidth ?? preprocess.inputSize;
  const resizedHeight = preprocess.resizedHeight ?? preprocess.inputSize;
  const contentMinX = clamp(Math.floor((padLeft / preprocess.inputSize) * width), 0, width - 1);
  const contentMinY = clamp(Math.floor((padTop / preprocess.inputSize) * height), 0, height - 1);
  const contentMaxX = clamp(
    Math.ceil(((padLeft + resizedWidth) / preprocess.inputSize) * width),
    contentMinX + 1,
    width
  );
  const contentMaxY = clamp(
    Math.ceil(((padTop + resizedHeight) / preprocess.inputSize) * height),
    contentMinY + 1,
    height
  );
  const outputWidth = contentMaxX - contentMinX;
  const outputHeight = contentMaxY - contentMinY;
  const binary = new Uint8Array(outputWidth * outputHeight);
  const probabilities = includeProbabilities ? new Float32Array(binary.length) : undefined;
  const probabilityBits = probabilities ? new Uint32Array(probabilities.buffer) : undefined;
  const mask: NailMask = {
    width: outputWidth,
    height: outputHeight,
    data: binary,
    ...(probabilities ? { probabilities } : {}),
    ...(probabilities && maskThreshold !== 0.5 ? { probabilityThreshold: maskThreshold } : {}),
    originX: 0,
    originY: 0,
    scale: Math.max(
      preprocess.originalWidth / outputWidth,
      preprocess.originalHeight / outputHeight
    ),
  };
  // Floor/ceil below preserve partially visible cells. Check the continuous box
  // first so a box wholly in padding cannot be clamped into a source-edge cell.
  if (modelBox.cx + modelBox.width / 2 <= padLeft ||
      modelBox.cx - modelBox.width / 2 >= padLeft + resizedWidth ||
      modelBox.cy + modelBox.length / 2 <= padTop ||
      modelBox.cy - modelBox.length / 2 >= padTop + resizedHeight) return mask;

  const boxMinX = clamp(
    Math.floor(((modelBox.cx - modelBox.width / 2) / preprocess.inputSize) * width),
    contentMinX,
    contentMaxX - 1
  );
  const boxMaxX = clamp(
    Math.ceil(((modelBox.cx + modelBox.width / 2) / preprocess.inputSize) * width),
    boxMinX + 1,
    contentMaxX
  );
  const boxMinY = clamp(
    Math.floor(((modelBox.cy - modelBox.length / 2) / preprocess.inputSize) * height),
    contentMinY,
    contentMaxY - 1
  );
  const boxMaxY = clamp(
    Math.ceil(((modelBox.cy + modelBox.length / 2) / preprocess.inputSize) * height),
    boxMinY + 1,
    contentMaxY
  );

  for (let y = boxMinY; y < boxMaxY; y++) {
    for (let x = boxMinX; x < boxMaxX; x++) {
      let activation = 0;
      for (let channel = 0; channel < channels; channel++) {
        const coefficient = coefficients[channel] ?? 0;
        if (coefficient === 0) continue;
        const offset = channel * width * height + y * width + x;
        activation += coefficient * (Number(source[offset]) || 0);
      }
      const outputX = x - contentMinX;
      const outputY = y - contentMinY;
      const index = outputY * outputWidth + outputX;
      const probability = sigmoid(activation);
      const included = probability >= maskThreshold;
      binary[index] = included ? 1 : 0;
      if (probabilities && probabilityBits) {
        probabilities[index] = probability;
        // Keep the original binary cutoff when nearest-float32 rounding crosses
        // it. For nonnegative probabilities the adjacent IEEE bits move one ULP.
        if ((probabilities[index] >= maskThreshold) !== included) {
          probabilityBits[index] += included ? 1 : -1;
        }
      }
    }
  }

  return mask;
}

function rawCandidateIou(left: RawDetectionCandidate, right: RawDetectionCandidate): number {
  const leftMinX = left.cx - left.width / 2;
  const leftMaxX = left.cx + left.width / 2;
  const leftMinY = left.cy - left.length / 2;
  const leftMaxY = left.cy + left.length / 2;
  const rightMinX = right.cx - right.width / 2;
  const rightMaxX = right.cx + right.width / 2;
  const rightMinY = right.cy - right.length / 2;
  const rightMaxY = right.cy + right.length / 2;
  const intersectionWidth = Math.max(0, Math.min(leftMaxX, rightMaxX) - Math.max(leftMinX, rightMinX));
  const intersectionHeight = Math.max(0, Math.min(leftMaxY, rightMaxY) - Math.max(leftMinY, rightMinY));
  const intersection = intersectionWidth * intersectionHeight;
  if (intersection <= 0) return 0;
  const leftArea = Math.max(1, left.width * left.length);
  const rightArea = Math.max(1, right.width * right.length);
  return intersection / (leftArea + rightArea - intersection);
}

export function suppressRawCandidates(
  candidates: RawDetectionCandidate[],
  overlapThreshold: number,
  limit: number
): RawDetectionCandidate[] {
  const kept: RawDetectionCandidate[] = [];
  for (const candidate of candidates) {
    if (kept.some((selected) => rawCandidateIou(candidate, selected) >= overlapThreshold)) {
      continue;
    }
    kept.push(candidate);
    if (kept.length >= limit) break;
  }
  return kept;
}

function modelCoordinateToOriginal(
  value: number,
  padding: number,
  preprocess: NailTexturePreprocessResult,
  legacyInverseScale: number,
  max: number
): number {
  const resizeScale = preprocess.resizeScale ?? 1 / legacyInverseScale;
  return clamp((value - padding) / resizeScale, 0, max);
}

function modelLengthToOriginal(
  value: number,
  preprocess: NailTexturePreprocessResult,
  legacyInverseScale: number,
  max: number
): number {
  const resizeScale = preprocess.resizeScale ?? 1 / legacyInverseScale;
  return clamp(value / resizeScale, 1, max);
}


function candidateAspectRatio(candidate: Pick<NailTextureCandidate, "width" | "length">): number {
  const shorter = Math.min(candidate.width, candidate.length);
  const longer = Math.max(candidate.width, candidate.length);
  return shorter <= 0 ? Number.POSITIVE_INFINITY : longer / shorter;
}

function isReliableOrientationCandidate(
  candidate: Pick<NailTextureCandidate, "width" | "length">,
  angleWasEstimatedFromMask: boolean
): boolean {
  return angleWasEstimatedFromMask && candidateAspectRatio(candidate) >= 1.2;
}

function averageHalfTurnAngle(angles: number[]): number | null {
  if (angles.length === 0) return null;

  let x = 0;
  let y = 0;
  for (const angle of angles) {
    x += Math.cos(angle * 2);
    y += Math.sin(angle * 2);
  }

  if (Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6) return null;
  return normalizeHalfTurnAngle(0.5 * Math.atan2(y, x));
}

export function stabilizeNailTextureCandidateAngles(
  candidates: NailTextureCandidate[],
  evidences?: CandidateAngleEvidence[]
): NailTextureCandidate[] {
  if (candidates.length === 0) return [];

  const reliableAngles = candidates
    .map((candidate, index) => ({
      candidate,
      evidence: evidences?.[index],
    }))
    .filter((item) => item.evidence?.reliable)
    .map((item) => item.candidate.angle);

  const sharedAngle = averageHalfTurnAngle(reliableAngles);

  return candidates.map((candidate, index) => {
    const evidence = evidences?.[index];
    if (evidence?.reliable) return candidate;

    const stabilizedAngle = sharedAngle ?? 0;
    const warning = sharedAngle == null ? "angle_defaulted_vertical" : "angle_stabilized_from_group";
    const warnings = candidate.warnings?.includes(warning)
      ? candidate.warnings
      : [...(candidate.warnings ?? []), warning];

    return {
      ...candidate,
      angle: stabilizedAngle,
      warnings,
    };
  });
}

export interface NailTextureDetectionRow {
  cx: number;
  cy: number;
  width: number;
  length: number;
  score: number;
  coefficients: number[];
}

/**
 * 读取模型原始检测行（模型输入坐标系），供两阶段 stage2 取存在性分数复用。
 * 分数语义与既有单模型路径一致：直接取自检测张量第 5 列。
 */
export function readDetectionRows(
  outputs: Record<string, ModelTensorLike>
): NailTextureDetectionRow[] {
  const detectionTensor = selectDetectionTensor(outputs);
  if (!detectionTensor) return [];

  return flattenDetectionRows(detectionTensor)
    .filter((row) => row.length >= 5)
    .map((row) => {
      const [cx, cy, width, length, score] = row;
      return {
        cx: Number(cx) || 0,
        cy: Number(cy) || 0,
        width: Number(width) || 0,
        length: Number(length) || 0,
        score: Number(score) || 0,
        coefficients: row.slice(5),
      };
    })
    .filter(
      (row) =>
        Number.isFinite(row.cx) &&
        Number.isFinite(row.cy) &&
        Number.isFinite(row.score) &&
        row.width > 0 &&
        row.length > 0
    );
}

export function postprocessNailTextureDetections(
  outputs: Record<string, ModelTensorLike>,
  preprocess: NailTexturePreprocessResult,
  options: PostprocessModelOutputsOptions = {}
): NailTextureCandidate[] {
  const providedRows = options.detectionRows;
  const detectionTensor = providedRows ? null : selectDetectionTensor(outputs);
  if (!providedRows && !detectionTensor) return [];
  const prototypeTensor = selectPrototypeTensor(outputs, detectionTensor);

  const scoreThreshold = options.includeLowConfidenceCandidates
    ? 0
    : options.scoreThreshold ?? 0.35;
  const maxCandidates = options.maxCandidates ?? 10;
  const maskThreshold = options.maskThreshold ?? 0.5;
  const nmsThreshold = options.nmsThreshold ?? 0.55;
  const preNmsTopK = Math.max(maxCandidates, options.preNmsTopK ?? 100);
  const denseCandidates = !providedRows && detectionTensor ? readDenseRawCandidates(detectionTensor, scoreThreshold) : null;
  const rows = denseCandidates !== null ? [] : providedRows
    ? providedRows.map((row) => [
        row.cx,
        row.cy,
        row.width,
        row.length,
        row.score,
        ...row.coefficients,
      ])
    : detectionTensor
      ? flattenDetectionRows(detectionTensor)
      : [];

  const rawCandidates = (denseCandidates ?? rows
    .filter((row) => row.length >= 5)
    .map((row, index) => {
      const [cx, cy, width, length, score] = row;
      return {
        id: `model-raw-${index + 1}`,
        cx,
        cy,
        width,
        length,
        score,
        coefficients: row.slice(5),
      } satisfies RawDetectionCandidate;
    })
    .filter((candidate) =>
      Number.isFinite(candidate.cx) &&
      Number.isFinite(candidate.cy) &&
      Number.isFinite(candidate.width) &&
      Number.isFinite(candidate.length) &&
      Number.isFinite(candidate.score) &&
      candidate.width > 0 &&
      candidate.length > 0 &&
      candidate.score >= scoreThreshold
    ))
    .sort((left, right) => right.score - left.score)
    .slice(0, preNmsTopK);

  const selectedRawCandidates = suppressRawCandidates(
    rawCandidates,
    nmsThreshold,
    Math.max(maxCandidates, maxCandidates * 2)
  );

  const angleEvidenceById = new Map<string, CandidateAngleEvidence>();
  const candidates = selectedRawCandidates.map((raw, index) => {
      const mask =
        prototypeTensor && raw.coefficients.length > 0
          ? decodeCandidateMask(
              prototypeTensor,
              raw.coefficients,
              preprocess,
              maskThreshold,
              raw,
              options.includeMaskProbabilities,
            )
          : undefined;
      const estimatedAngle = mask ? estimateMaskPrincipalAngle(mask) : null;
      const candidate = {
        id: `model-${index + 1}`,
        cx: modelCoordinateToOriginal(
          raw.cx,
          preprocess.padLeft ?? 0,
          preprocess,
          preprocess.scaleX,
          preprocess.originalWidth
        ),
        cy: modelCoordinateToOriginal(
          raw.cy,
          preprocess.padTop ?? 0,
          preprocess,
          preprocess.scaleY,
          preprocess.originalHeight
        ),
        width: modelLengthToOriginal(
          raw.width,
          preprocess,
          preprocess.scaleX,
          preprocess.originalWidth
        ),
        length: modelLengthToOriginal(
          raw.length,
          preprocess,
          preprocess.scaleY,
          preprocess.originalHeight
        ),
        score: raw.score,
        mask,
        angle: estimatedAngle ?? 0,
      };
      angleEvidenceById.set(candidate.id, {
        reliable: isReliableOrientationCandidate(candidate, estimatedAngle != null),
      });
      return candidate;
    });

  const ranked = rankNailTextureCandidates(
    candidates.map((candidate) => ({
      id: candidate.id,
      cx: candidate.cx,
      cy: candidate.cy,
      length: candidate.length,
      width: candidate.width,
      angle: candidate.angle,
      score: candidate.score,
      confidence: scoreToConfidence(candidate.score),
      source: "model" as const,
      mask: candidate.mask,
      suggestedFinger: null,
    })),
    {
      imageWidth: preprocess.originalWidth,
      imageHeight: preprocess.originalHeight,
      maxCandidates,
      includeLowConfidenceCandidates: options.includeLowConfidenceCandidates,
      scoreThreshold,
    }
  );
  const stabilized = stabilizeNailTextureCandidateAngles(
    ranked,
    ranked.map((candidate) => angleEvidenceById.get(candidate.id) ?? { reliable: false })
  );

  const suggestedFingers = inferSuggestedFingers(stabilized.length);
  return stabilized.map((candidate, index) => ({
    ...candidate,
    id: `model-${index + 1}`,
    suggestedFinger: suggestedFingers[index] ?? null,
  }));
}
