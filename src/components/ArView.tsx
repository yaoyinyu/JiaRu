"use client";
import { useRef, useEffect, useState } from "react";
import { dragNailFit, fitHandlePoints, mirroredCanvasPoint, type FitHandle } from "@/lib/ar-fit-drag";
import {
  adjustNailGeometry,
  computeNailGeometry,
  createNailAffineTransform,
  NAIL_DIPS,
  NAIL_PIPS,
  NAIL_TIPS,
  smoothNailGeometry,
  type NailGeometry,
} from "@/lib/nail-geometry";
import { resolveMediaPipeHandsAsset } from "@/lib/mediapipe-hands-assets";
import { bindMediaPipeHandsResults, initializeMediaPipeHands } from "@/lib/mediapipe-hands-lifecycle";
import { createArHandsWorkerTracker } from "@/lib/ar-hands-worker";
import { createArCameraSession } from "@/lib/ar-camera-session";
import { getArCameraErrorMessage, requestArCameraStream } from "@/lib/ar-camera-request";
import { createBackgroundWatchdog, AR_BACKGROUND_STALL_MS } from "@/lib/ar-background-watchdog";
import { createArWorkerTracker, type ArHandLandmark as Landmark } from "@/lib/ar-hand-tracker";
import { createArHandIdentityTracker } from "@/lib/ar-hand-identity";
import { createArHandRecoverySelector, mergeArHandRecovery } from "@/lib/ar-hand-recovery";
import {
  arHandFingerKey,
  createArHandRenderState,
  getArHandFingerCalibrationVersion,
  resetArHandRenderGeometry,
  retireArHandRenderState,
  updateArHandCalibration,
  type ArHandRenderState,
} from "@/lib/ar-hand-render-state";
import { getCoherentPalmTranslation } from "@/lib/ar-palm-translation";
import { createArLightSampler, getArLightCrop, LIGHT_FRAME_HEIGHT, LIGHT_FRAME_TTL_MS, LIGHT_FRAME_WIDTH } from "@/lib/ar-light-sampler";
import {
  startArTrackFrameLoop,
  startArVideoFrameLoop,
  startCapturedArVideoFrameLoop,
  type ArCapturedFrame,
  type ArVideoFrame,
  type ArFrameTimelineSample,
} from "@/lib/ar-video-frame-loop";
import { createArHandsFrameInput } from "@/lib/ar-frame-admission";
import { startArHandsTrackLoop } from "@/lib/ar-hands-track-loop";
import { startArHandsVideoLoop } from "@/lib/ar-hands-video-loop";
import { createArPreviewActivity, type ArPreviewTicket } from "@/lib/ar-preview-activity";
import { createArMaterialPainter, getTextureFrame, type ArMaterialParams, type Nail2DContext } from "@/lib/ar-material-painter";
import { createArMaterialJobs } from "@/lib/ar-material-jobs";
import {
  composeArAnonymousNailTransform,
  paintArAnonymousNailPaths,
} from "@/lib/ar-anonymous-nail";
import { advanceArAnonymousNails, getArAnonymousNailRenders, type ArAnonymousNailsState } from "@/lib/ar-anonymous-nails";
import { textureDrawRect, textureLayerSize } from "@/lib/ar-texture-fit";
import { Icon } from "@/components/Icon";
import {
  calculateCoverVideoLayout,
  calculateViewportAspectRatio,
} from "@/lib/ar-video-layout";
import {
  classifyHandOrientation,
  getHandOrientationPresentation,
  isPalmCenterOutOfFrame,
  type HandOrientationDecision,
  type HandOrientation,
} from "@/lib/ar-hand-orientation";
import {
  computeFingerNailOrientation,
  NAIL_MCPS,
  computeHandDorsumNormal,
  fingerJointPoints,
  CURL_GEOMETRY_THRESHOLD,
  type FingerNailOrientation,
  type Vec3,
} from "@/lib/ar-nail-orientation";
import {
  prepareArFingerPoseFrame, isArFingerPoseFrameCurrent, isArFingerPoseBackFacing,
  type ArFingerPoseFrame,
} from "@/lib/ar-finger-pose";
import {
  bboxFromLandmarks,
  createRoiRequestSnapshot,
  expandRoi,
  isRoiRequestCurrent,
  remapLandmarks,
  roiSanity,
  segBootstrapBox,
  type RoiBox,
  type RoiRequestSnapshot,
} from "@/lib/ar-roi-tracking";
import {
  assignArSegInstancesToFingers,
  buildArSegFingerTargets,
  buildArSegForeshortenedHint,
  getArSegEvidenceRejectionReason,
  isArSegEvidenceCurrent,
  shouldScheduleKeyframe,
  type ArSegFingerAssignment,
  type ArSegFingerTarget,
  type ArSegFrameIdentity,
} from "@/lib/ar-seg-keyframe";
import { getArSegHandCrop, type ArSegSourceCrop } from "@/lib/ar-seg-crop";
import { getArSegMaskProjection, getArSegMaskRunRectangles } from "@/lib/ar-seg-projection";
import { createArImageMotionFrameBridge } from "@/lib/ar-image-motion-frame-bridge";
import type { ArImageMotionRegion } from "@/lib/ar-image-motion-worker";
import { getArSegProjectionConflicts } from "@/lib/ar-seg-projection-conflicts";
import { traceArSegContour } from "@/lib/ar-seg-contour";
import { canRedrawArSegEvidence } from "@/lib/ar-seg-redraw";
import { paintArSegColor, type ArSegRenderClip } from "@/lib/ar-seg-color";
import { fitArNailSurface } from "@/lib/ar-nail-surface";
import type {
  ArSegKeyframeRequest,
  ArSegKeyframeResponse,
  ArSegWorkerReady,
  ArSegWorkerBooted,
  ArSegWorkerRaw,
} from "@/lib/nail-texture-recognition/stage-a-coarse";
import {
  computeTextureRenderPlan,
  getNailShapeProfile,
  glossToRenderFactor,
  type NailRenderStyle,
} from "@/lib/ar-nail-shape";

// MediaPipe 手部关键点索引
const TIPS = NAIL_TIPS;
const DIPS = NAIL_DIPS;
const PIPS = NAIL_PIPS;

// 指数移动平均平滑因子
const EMA_ALPHA = 0.66;
const EMA_ALPHA_PALM = 0.3; // 朝向深度差平滑（更保守）

const ORIENTATION_STABLE_FRAMES = 3;

// 逐指指甲可见性阈值
// 手心侧：TIP.z - DIP.z > 此值 = 指甲被遮挡 → 不渲染
const NAIL_PALM_Z_THRESHOLD = 0.002;
// 信号 B 阈值：TIP.z - PIP.z > 此值 → 手心侧（更宽松，用于印证）
const NAIL_PALM_Z_THRESHOLD_B = 0.004;
// 透视缩短比阈值：len2D/len3D < 此值 → 手指指向镜头 → 手心侧
const FORESHORTEN_THRESHOLD = 0.55;
// 可见性状态帧间平滑因子
const VISIBILITY_EMA_ALPHA = 0.3;
// 可见性平滑阈值（< 此值视为不可见）
const VISIBILITY_SMOOTH_THRESHOLD = 0.5;
// 手指伸展角阈值（弧度）：PIP→DIP 与 DIP→TIP 夹角 > 此值 = 弯折 = 指甲不可见
const EXTENSION_ANGLE_THRESHOLD = 0.6; // ≈ 35°

// 手势贴合先验 rollout 开关：默认 off，验收通过后开启（M1）
const GESTURE_PRIOR_ENABLED = process.env.NEXT_PUBLIC_AR_GESTURE_PRIOR === "1";
// ROI 丢手兜底 rollout 开关（M2）
const ROI_TRACKING_ENABLED = process.env.NEXT_PUBLIC_AR_ROI_TRACKING === "1";
// 双手按钮 rollout 开关（M2）：默认单手，用户按钮开启双手
const TWO_HAND_ENABLED = process.env.NEXT_PUBLIC_AR_TWO_HAND === "1";
const SEG_FUSION_ENABLED = process.env.NEXT_PUBLIC_AR_SEG_FUSION === "1";
// 实验几何只用于已有分割融合候选；默认关闭，仍须当前甲面像素证据。
const THUMB_FLEXION_ENABLED = SEG_FUSION_ENABLED && process.env.NEXT_PUBLIC_AR_THUMB_FLEXION === "1";
const SEG_PHYSICAL_WIDTH_ENABLED = SEG_FUSION_ENABLED && process.env.NEXT_PUBLIC_AR_SEG_PHYSICAL_WIDTH === "1";
const SEG_HAND_CROP_ENABLED = process.env.NEXT_PUBLIC_AR_SEG_HAND_CROP === "1";
const SEG_CONTOUR_ENABLED = process.env.NEXT_PUBLIC_AR_SEG_CONTOUR === "1";
// 源帧图像运动仅作隔离候选；默认关闭，未通过完整真值与150ms链路前不改变绘制。
const IMAGE_MOTION_ENABLED = SEG_FUSION_ENABLED && process.env.NEXT_PUBLIC_AR_IMAGE_MOTION === "1";
// 单请求在途；回包后取下一实际新帧，避免固定等待耗尽遮罩剩余寿命。
const SEG_KEYFRAME_INTERVAL_MS = 0;

// 4 指投票索引（排除拇指，拇指结构特殊 z 不稳定）
const VOTE_FINGERS = [1, 2, 3, 4];

const HANDS_LIGHT_WORKER_ENABLED = process.env.NEXT_PUBLIC_AR_HANDS_LIGHT_WORKER === "1";
const HANDS_MATERIAL_WORKER_ENABLED = process.env.NEXT_PUBLIC_AR_HANDS_MATERIAL_WORKER === "1";
const HANDS_NATIVE_TRACK_ENABLED = process.env.NEXT_PUBLIC_AR_HANDS_NATIVE_TRACK === "1";
const HANDS_FRESH_VIDEO_ENABLED = process.env.NEXT_PUBLIC_AR_HANDS_FRESH_VIDEO === "1";
const HANDS_SAME_SDK_WORKER_ENABLED = process.env.NEXT_PUBLIC_AR_HANDS_SAME_SDK_WORKER === "1";
const INFERENCE_INTERVAL_MS = 1000 / (HANDS_NATIVE_TRACK_ENABLED ? 30 : 24);
const WORKER_OVERLAY_MAX_AGE_MS = 150;

// 环境光采样：整帧缩略一次读取，供五指共享（逐指 getImageData 会触发 GL 同步回读）
const LIGHT_FRAME_PATCH_RADIUS = 2;
const NEUTRAL_ENV_LIGHT = { brightness: 1, r: 1, g: 1, b: 1 };
type LightFrame = { data: Uint8ClampedArray; width: number; height: number };

// 纹理合成层缓存：尺寸容差内的关键点抖动不重建离屏层
// （上屏按当前几何等比缩放，容差只影响纹理重采样锐度，不改变甲面大小）
const NAIL_LAYER_QUANTUM = 2;
const NAIL_LAYER_SIZE_TOLERANCE = 0.15;
const NAIL_LAYER_MIN_REBUILD_MS = 100;
// 主线程回退路径对尺寸和光照变化限频；纹理签名变化单独走最小间隔。
// 回退响应和持续吞吐均须在同一真机窗口复核。
const NAIL_LAYER_FALLBACK_REBUILD_MS = 2_000;
// 环境光亮度差超过该阈值才重建（层内亮度是烘焙结果，读数抖动不触发重绘）
const NAIL_LAYER_LIGHT_TOLERANCE = 0.12;
// 单帧最多重建的合成层数量，避免五指同帧重建造成整帧卡顿
const NAIL_LAYER_REBUILDS_PER_FRAME = 1;

// MediaPipe 全局类型声明（CDN 注入）
interface Handedness {
  label: "Left" | "Right" | null;
  score: number;
}

interface HandResults {
  multiHandLandmarks?: Landmark[][];
  multiHandedness?: Handedness[];
}

interface HandsInstance {
  initialize: () => Promise<void>;
  setOptions: (opts: {
    maxNumHands: number;
    modelComplexity: number;
    minDetectionConfidence: number;
    minTrackingConfidence: number;
  }) => void;
  onResults: (cb: (res: HandResults) => void) => void;
  close: () => void;
  send: (data: { image: HTMLVideoElement }) => Promise<void>;
}

interface HandsConstructor {
  new (config: { locateFile: (f: string) => string }): HandsInstance;
}

// MediaPipe Camera Utils 已弃用，改用原生 getUserMedia + RAF 驱动

declare global {
  interface Window {
    Hands?: HandsConstructor;
  }
}

/** 逐指纹理合成层缓存：签名不变时复用离屏合成结果。 */
interface NailLayerSlot {
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
  bitmap?: ImageBitmap;
  /** 扩容后暂存上一份已完成的画布，直到新材质提交。 */
  sourceCanvas?: OffscreenCanvas;
  preferReadback: boolean;
  signature: string;
  /** 构建时使用的甲面渲染尺寸；上屏按当前尺寸等比缩放，甲面大小始终跟随几何。 */
  drawnWidth: number;
  drawnLength: number;
  /** 构建时烘焙进去的环境光亮度。 */
  drawnBrightness: number;
  /** 上次构建时间（ms），用于限制重建频率。 */
  builtAt: number;
  /** 当前正在材质 Worker 中构建的请求，避免同一签名重复提交。 */
  pendingSignature?: string;
  pendingToken?: number;
}

interface DeferredCpuMaterialPipeline {
  backend?: "hands";
  epoch: number;
  visible: Set<string>;
  jobs: Map<string, {
    isCurrent: () => boolean;
    run: (executionSequence?: number) => void;
  }>;
}

type HandRenderState = ArHandRenderState<NailLayerSlot, NailFitAdjustment>;
type SegRenderClip = ArSegRenderClip;
const EMPTY_SEG_CLIPS: ReadonlyMap<number, SegRenderClip> = new Map();

interface Props {
  nailColors: string[];
  /** 每指独立纹理（null = 该指使用纯色） */
  nailTextures?: (ImageBitmap | null)[];
  /** 渲染模式：color | texture */
  mode?: "color" | "texture";
  /** 甲面整体缩放，1为校准后的默认尺寸。 */
  nailScale?: number;
  /** 沿甲面长轴移动；正值向指根，单位为默认甲面长度。 */
  nailOffset?: number;
  /** 可选的逐指校准；存在时覆盖对应的全局缩放与偏移。 */
  nailAdjustments?: readonly NailFitAdjustment[];
  /** 可选的逐指甲渲染样式（甲型模板 + 光泽系数）；null/缺省 = 维持 round 历史默认。 */
  nailStyles?: readonly (NailRenderStyle | null)[];
  /** 当前校准中的手指索引（0—4）；开启辅助线时显示该指的甲根位置。 */
  activeFinger?: number | null;
  /** 校准时显示甲根标尺；常规试戴保持关闭。 */
  showFitGuides?: boolean;
  onFitChange?: (finger: number, fit: NailFitAdjustment) => void;
  /** Synchronize controls when the editable hand binding changes. */
  onCalibrationChange?: (calibration: { scale: number; offset: number; adjustments: NailFitAdjustment[] }) => void;
  /** 用户在连续失败覆盖层选择「改用上传照片试色」时回调（摄像头由组件自行停止）。 */
  onSuggestUpload?: () => void;
  /** 摄像头会话就绪/停止时回调（true=会话运行中，false=已停止），用于页面顶部步骤状态。 */
  onCameraActiveChange?: (active: boolean) => void;
  /** 来源选择信号：数值递增时在未启动状态下触发一次摄像头启动流程（§7.1 Step 1「开启实时摄像头」）。 */
  startSignal?: number;
}

export interface NailFitAdjustment {
  lengthScale: number;
  widthScale: number;
  rootOffset: number;
  sideOffset?: number;
  /** 弧度；围绕甲根旋转。 */
  rotationOffset?: number;
}

export function ArView({
  nailColors,
  nailTextures,
  mode = "color",
  nailScale = 1,
  nailOffset = 0,
  nailAdjustments,
  nailStyles,
  activeFinger = null,
  showFitGuides = false,
  onFitChange,
  onCalibrationChange,
  onSuggestUpload,
  onCameraActiveChange,
  startSignal = 0,
}: Props) {
  const vref = useRef<HTMLVideoElement>(null);
  const cref = useRef<HTMLCanvasElement>(null);
  const colRef = useRef(nailColors);
  const texRef = useRef(nailTextures);
  const modeRef = useRef(mode);
  const nailScaleRef = useRef(nailScale);
  const nailOffsetRef = useRef(nailOffset);
  const nailAdjustmentsRef = useRef(nailAdjustments);
  const nailStylesRef = useRef<readonly (NailRenderStyle | null)[]>([]);
  const activeFingerRef = useRef<number | null>(activeFinger);
  const showFitGuidesRef = useRef(showFitGuides);
  const fitGuideRef = useRef<{ finger: number; raw: NailGeometry; rendered: NailGeometry;
    fit: NailFitAdjustment; time: number } | null>(null);
  const fitDragRef = useRef<{ pointer: number; x: number; y: number; handle: FitHandle;
    guide: NonNullable<typeof fitGuideRef.current> } | null>(null);
  // 「关闭摄像头」按钮桥：teardownToInit 定义在主 effect 闭包内，
  // 通过 ref 暴露给渲染层的按钮与覆盖层调用。
  const teardownRef = useRef<(() => void) | null>(null);
  // 摄像头会话状态回调桥（保持 ref，避免主 effect 因回调身份重建）。
  const cameraActiveChangeRef = useRef(onCameraActiveChange);
  // 来源选择信号去重：同一信号值只消费一次。
  const lastStartSignalRef = useRef(0);
  const [recognitionFailed, setRecognitionFailed] = useState(false);
  const [status, setStatus] = useState("init"); // init|loading|ready|error
  const [statusMsg, setStatusMsg] = useState("初始化…");
  const [handCnt, setHandCnt] = useState(-1); // -1=未检测, 0=无手, N=有手
  const [diag, setDiag] = useState<string[]>([]);
  const [frameAspectRatio, setFrameAspectRatio] = useState(16 / 9);
  const [cameraDeviceId, setCameraDeviceId] = useState<string>();
  const [activeCameraDeviceId, setActiveCameraDeviceId] = useState("");
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([]);

  const handStatesRef = useRef(new Map<string, HandRenderState>());
  const calibrationBindingRef = useRef<string | null>(null);
  const initialCalibrationBoundRef = useRef(false);
  const calibrationChangeRef = useRef(onCalibrationChange);
  const configureHandCountRef = useRef<((maxHands: 1 | 2) => Promise<void>) | null>(null);
  // 朝向状态（用于 UI 显示）
  const [orientation, setOrientation] = useState<HandOrientation>("none");
  const orientationRef = useRef<HandOrientation>("none");
  // 左右标识（用于 UI 显示）
  const [handLabel, setHandLabel] = useState<"左手" | "右手" | null>(null);
  // UI 状态去抖：逐帧推理结果只在真正变化时写入 React 状态。
  const handCntUiRef = useRef(-1);
  const handLabelUiRef = useRef<"左手" | "右手" | null>(null);
  // 左右手反转开关（用于前置摄像头镜像补偿）
  // 用 useRef 确保 onResults 闭包始终读取最新值
  const [handFlip, setHandFlip] = useState(false);
  const handFlipRef = useRef(false);
  // M2 双手开关（默认单手；flag 开启时显示按钮）
  const [twoHand, setTwoHand] = useState(false);
  const twoHandRef = useRef(false);
  const trackerRef = useRef<HandsInstance | null>(null);
  // M2 ROI 丢手兜底
  const lastHandBboxRef = useRef<RoiBox | null>(null);
  const lastHandBboxAtRef = useRef(Number.NEGATIVE_INFINITY);
  const emptyStreakRef = useRef(0);
  const roiTrackerRef = useRef<HandsInstance | null>(null);
  const roiCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // M3 关键帧 Stage-A 分割融合
  const segWorkerRef = useRef<Worker | null>(null);
  const segInstancesRef = useRef<readonly { cx: number; cy: number; w: number; h: number; angle: number; score: number }[]>([]);
  // 逐指可见性 UI 状态（true=可见，false=隐藏）
  const [fingerVisible, setFingerVisible] = useState<boolean[]>([true, true, true, true, true]);
  const fingerVisibleUiRef = useRef<boolean[]>([true, true, true, true, true]);
  const [materialPainter] = useState(() => createArMaterialPainter());
  const { drawNailShape, drawPhotoTexture, drawMaterialDetails, drawSpecularHighlight } = materialPainter;
  // 环境光共享缩略帧（每帧至多一次 GL 回读，五指复用同一份像素）
  const lightFrameCanvasRef = useRef<OffscreenCanvas | null>(null);
  const lightFrameCtxRef = useRef<OffscreenCanvasRenderingContext2D | null>(null);
  const lightFrameStateRef = useRef<(LightFrame & {
    viewWidth: number;
    viewHeight: number;
    at: number;
  }) | null>(null);
  // 纹理合成层（纹理 + 材质先在离屏合成，source-atop 限制在纹理 alpha 内，再整体上屏）
  // 按指独立缓存：层内容只取决于纹理、甲面尺寸、光照与光泽，几何位移由画布变换承担，
  // 因此签名不变时可直接复用上一帧的合成结果，省去重绘与逐指像素回读。
  const materialPipelineRef = useRef<{
    jobs: ReturnType<typeof createArMaterialJobs>;
    backend?: "hands";
    epoch: number;
    visible: Set<string>;
  } | null>(null);
  const deferredCpuMaterialRef = useRef<DeferredCpuMaterialPipeline | null>(null);
  const materialFallbackRef = useRef(false);
  const materialRequestSeqRef = useRef(0);
  const nailLayerTextureIdRef = useRef(new WeakMap<ImageBitmap, number>());
  const nailLayerTextureSeqRef = useRef(0);
  // 单帧合成层重建预算（每次 paintNails 重置）
  const layerRebuildBudgetRef = useRef(0);
  const cpuMaterialBuiltFramesRef = useRef(new WeakSet<ArVideoFrame>());
  // V7 甲根颜色保护的工作层：绘制 1px/2px 内缩源并读取其 alpha。
  // V7 运行时回退只提示一次，避免逐帧告警刷屏。

  const log = (m: string) => {
    console.log("[AR]", m);
    setDiag((p) => [...p.slice(-8), m]);
  };

  function updateStableOrientation(state: HandRenderState, next: Exclude<HandOrientation, "none">): HandOrientation {
    const candidate = state.orientationCandidate;
    if (candidate.orientation === next) {
      candidate.frames += 1;
    } else {
      candidate.orientation = next;
      candidate.frames = 1;
    }

    const requiredFrames = next === "ambiguous" ? ORIENTATION_STABLE_FRAMES + 2 : ORIENTATION_STABLE_FRAMES;
    if (candidate.frames >= requiredFrames && state.orientation !== next) {
      state.orientation = next;
    }
    if (state.bindingId === calibrationBindingRef.current && orientationRef.current !== state.orientation) {
      orientationRef.current = state.orientation;
      setOrientation(state.orientation);
    }
    return state.orientation;
  }

  /** 指数移动平均平滑（NaN 安全：首次值直接采用） */
  function ema(prev: number, curr: number, alpha: number = EMA_ALPHA): number {
    if (isNaN(prev)) return curr;
    return prev + alpha * (curr - prev);
  }

  /** 纹理实例 id：WeakMap 递增编号，用于合成层签名比较。 */
  function textureLayerId(tex: ImageBitmap): number {
    const ids = nailLayerTextureIdRef.current;
    const existing = ids.get(tex);
    if (existing !== undefined) return existing;
    nailLayerTextureSeqRef.current += 1;
    ids.set(tex, nailLayerTextureSeqRef.current);
    return nailLayerTextureSeqRef.current;
  }

  /** 取逐指合成层（尺寸按 2px 量化复用；返回 null 表示上下文不可用）。 */
  function acquireNailLayerCanvas(
    state: HandRenderState,
    finger: number,
    width: number,
    height: number,
    preferReadback: boolean,
  ): NailLayerSlot | null {
    const qw = Math.max(1, Math.ceil(width / NAIL_LAYER_QUANTUM) * NAIL_LAYER_QUANTUM);
    const qh = Math.max(1, Math.ceil(height / NAIL_LAYER_QUANTUM) * NAIL_LAYER_QUANTUM);
    const slots = state.layers;
    let slot = slots[finger] ?? null;
    if (!slot || slot.preferReadback !== preferReadback || slot.canvas.width < qw || slot.canvas.height < qh) {
      const canvas = new OffscreenCanvas(qw, qh);
      const ctx = canvas.getContext("2d", preferReadback ? { willReadFrequently: true } : undefined);
      if (!ctx) return null;
      const previous = slot;
      slot = { canvas, ctx, preferReadback, signature: "", drawnWidth: 0, drawnLength: 0, drawnBrightness: 0, builtAt: 0 };
      if (previous?.preferReadback === preferReadback && previous.drawnWidth > 0 && previous.drawnLength > 0) {
        // 容量变化不使已提交材质失效。旧图源随当前几何缩放，新槽独立构建；
        // 槽身份变化会拒绝旧在途回包，位图所有权只保留在当前槽。
        slot.bitmap = previous.bitmap;
        slot.sourceCanvas = previous.bitmap ? undefined : previous.sourceCanvas ?? previous.canvas;
        slot.signature = previous.signature;
        slot.drawnWidth = previous.drawnWidth;
        slot.drawnLength = previous.drawnLength;
        slot.drawnBrightness = previous.drawnBrightness;
        slot.builtAt = previous.builtAt;
        previous.bitmap = undefined;
        previous.sourceCanvas = undefined;
      } else {
        previous?.bitmap?.close();
      }
      slots[finger] = slot;
    }
    return slot;
  }

  /** 应用长轴与横轴独立的仿射变换，支持侧转甲面的透视剪切。 */
  function applyNailGeometryTransform(
    ctx: Nail2DContext,
    geometry: NailGeometry,
  ) {
    const matrix = createNailAffineTransform(geometry);
    ctx.transform(
      matrix.a,
      matrix.b,
      matrix.c,
      matrix.d,
      matrix.e,
      matrix.f,
    );
  }

  /**
   * 读取环境光共享缩略帧。
   *
   * 逐指调用 getImageData 会让每次采样都等待一次 GL→CPU 同步回读（真机单次约 4ms），
   * 五指叠加即吃掉整帧预算。这里改为把摄影画面按 cover 布局缩略绘制一次，
   * 在时间窗内复用同一份像素，五指只做数组邻域平均。
   */
  function readEnvLightFrame(
    video: HTMLVideoElement,
    w: number,
    h: number,
  ): LightFrame | null {
    const now = performance.now();
    const cached = lightFrameStateRef.current;
    if (
      cached &&
      cached.viewWidth === w &&
      cached.viewHeight === h &&
      now - cached.at < LIGHT_FRAME_TTL_MS
    ) {
      return cached;
    }
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (vw <= 0 || vh <= 0 || w <= 0 || h <= 0) return cached;

    let canvas = lightFrameCanvasRef.current;
    if (!canvas) {
      canvas = new OffscreenCanvas(LIGHT_FRAME_WIDTH, LIGHT_FRAME_HEIGHT);
      lightFrameCanvasRef.current = canvas;
      lightFrameCtxRef.current = null;
    }
    let ctx = lightFrameCtxRef.current;
    if (!ctx) {
      ctx = canvas.getContext("2d", { willReadFrequently: true });
      lightFrameCtxRef.current = ctx;
    }
    if (!ctx) return cached;

    // 与展示层一致的 object-cover 取景，保证缩略像素与画面几何对位。
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(video, ...getArLightCrop(vw, vh, w, h), 0, 0, LIGHT_FRAME_WIDTH, LIGHT_FRAME_HEIGHT);
    const pixels = ctx.getImageData(0, 0, LIGHT_FRAME_WIDTH, LIGHT_FRAME_HEIGHT).data;
    const next = {
      data: pixels,
      width: LIGHT_FRAME_WIDTH,
      height: LIGHT_FRAME_HEIGHT,
      viewWidth: w,
      viewHeight: h,
      at: now,
    };
    lightFrameStateRef.current = next;
    return next;
  }

  /** 在缩略帧上取指甲中心邻域的平均色与感知亮度。 */
  function sampleEnvLight(
    frame: LightFrame,
    cx: number,
    cy: number,
    w: number,
    h: number,
  ): { brightness: number; r: number; g: number; b: number } {
    const px = Math.round((cx / w) * frame.width);
    const py = Math.round((cy / h) * frame.height);
    let sumR = 0, sumG = 0, sumB = 0, count = 0;
    for (let y = py - LIGHT_FRAME_PATCH_RADIUS; y <= py + LIGHT_FRAME_PATCH_RADIUS; y++) {
      if (y < 0 || y >= frame.height) continue;
      for (let x = px - LIGHT_FRAME_PATCH_RADIUS; x <= px + LIGHT_FRAME_PATCH_RADIUS; x++) {
        if (x < 0 || x >= frame.width) continue;
        const i = (y * frame.width + x) * 4;
        sumR += frame.data[i];
        sumG += frame.data[i + 1];
        sumB += frame.data[i + 2];
        count++;
      }
    }
    if (count === 0) return NEUTRAL_ENV_LIGHT;

    const avgR = sumR / count / 255;
    const avgG = sumG / count / 255;
    const avgB = sumB / count / 255;
    // 感知亮度（人眼对绿色最敏感）
    const brightness = avgR * 0.299 + avgG * 0.587 + avgB * 0.114;

    return { brightness, r: avgR, g: avgG, b: avgB };
  }

  /**
   * 手心/手背朝向检测
   *
   * 方案 B（主）：手掌中心 z vs 指关节区 z 的深度差
   * 方案 C（辅）：4 指投票（排除拇指）
   *
   * 返回：是否应该渲染美甲 + 置信度 + 原因
   */
  function shouldRenderNails(
    lm: Landmark[],
    smoothDepthDiff: number,
    handedness: "Left" | "Right" | null,
  ): HandOrientationDecision {
    // 边界检查：仅掌部中心离开可见画面才判出画。
    // 近景整手在画面时手腕贴边不再硬停，逐指显隐由可见性判定自行决定。
    const outOfFrame = isPalmCenterOutOfFrame(lm[5], lm[9], lm[17]);
    if (outOfFrame) {
      return {
        orientation: "ambiguous",
        render: false,
        confidence: "none",
        reason: "手部出画面",
        palmScore: 0,
        dorsumScore: 0,
      };
    }

    const fingerDepthDiffs = VOTE_FINGERS.map(
      (finger) => lm[TIPS[finger]].z - lm[PIPS[finger]].z,
    );
    const wrist = lm[0];
    const indexMcp = lm[5];
    const pinkyMcp = lm[17];
    const palmCrossZ =
      (indexMcp.x - wrist.x) * (pinkyMcp.y - wrist.y) -
      (indexMcp.y - wrist.y) * (pinkyMcp.x - wrist.x);

    return classifyHandOrientation({
      palmDepthDiff: smoothDepthDiff,
      fingerDepthDiffs,
      palmCrossZ,
      handedness,
    });
  }

  /**
   * 计算手指伸展角（PIP→DIP 与 DIP→TIP 在画面上的夹角）
   *
   * 原理：手指伸直时 PIP→DIP 和 DIP→TIP 在同一直线，夹角 ≈ 0°
   *       手指弯折时 DIP→TIP 偏离 PIP→DIP 方向，夹角增大
   *       手指弯折 → 指甲朝下/朝侧 → 不可见
   *
   * 只用 x/y 坐标（MediaPipe 精度最高），不受 z 噪声影响
   *
   * @returns 弧度角 (0 = 完全伸直, PI/2 ≈ 90°弯折)
   */
  function computeFingerExtensionAngle(
    pip: { x: number; y: number },
    dip: { x: number; y: number },
    tip: { x: number; y: number }
  ): number {
    const v1x = dip.x - pip.x;  // 中段指骨 (PIP→DIP)
    const v1y = dip.y - pip.y;
    const v2x = tip.x - dip.x;  // 远端指骨 (DIP→TIP)
    const v2y = tip.y - dip.y;

    const dot = v1x * v2x + v1y * v2y;
    const cross = v1x * v2y - v1y * v2x;
    return Math.abs(Math.atan2(cross, dot));
  }

  /**
   * 四信号融合逐指指甲可见性判定
   *
   * 使用四个独立信号并投票决定手指指甲是否可见：
   *   信号 A — TIP.z vs DIP.z（z 深度差）
   *   信号 B — TIP.z vs PIP.z（不同关节参考，印证 A）
   *   信号 C — 透视缩短比 len2D/len3D（基于 x/y 几何）
   *   信号 D — 手指伸展角 ★（PIP→DIP vs DIP→TIP 夹角，x/y 几何）
   *
   * 信号 D 解决手势兼容问题：比耶/握拳/点赞等非全开手势下，
   *   弯折手指的指甲朝下/朝侧，不应渲染。
   */
  function computeFingerVisibility(
    lm: Landmark[],
    fingerIdx: number,
    s: {
      tip: { x: number; y: number; z: number };
      dip: { x: number; y: number; z: number };
      pip: { x: number; y: number; z: number };
    },
    fo: FingerNailOrientation | null,
    pixelEvidence: boolean,
    requirePixelEvidence: boolean,
  ): boolean {
    // 分割命中仍需遵守单甲明确背向证据，避免掌面/指腹假阳性直接放行。
    // 侧缘或法向不确定时保留像素证据，掌面回蜷且甲板朝前仍可逐指显示。
    if ((GESTURE_PRIOR_ENABLED || SEG_FUSION_ENABLED) && fo && !fo.facingCamera && !fo.edgeOn) return false;
    if (pixelEvidence) return true;
    if (requirePixelEvidence) return false;
    // ── 信号 A：TIP.z - DIP.z（使用平滑后的 z 值） ──
    // 手心侧：TIP 比 DIP 更远离镜头 → TIP.z - DIP.z > 0
    // 手背侧：TIP 比 DIP 更接近镜头 → TIP.z - DIP.z < 0 或接近 0
    const tipDipDiff = s.tip.z - s.dip.z;
    const sigA = tipDipDiff <= NAIL_PALM_Z_THRESHOLD;

    // ── 信号 B：TIP.z - PIP.z（印证信号 A，使用不同关节） ──
    // PIP 比 DIP 更靠近指根，受远端弯曲影响更小
    const tipPipDiff = s.tip.z - s.pip.z;
    const sigB = tipPipDiff <= NAIL_PALM_Z_THRESHOLD_B;

    // ── 信号 C：透视缩短比（基于 x/y 几何，精度最高） ──
    // 手背朝镜头：手指与镜头平面平行 → 2D 投影 ≈ 3D 长度 → ratio ≈ 1
    // 手心朝镜头：手指指向镜头 → 2D 投影显著缩短 → ratio < 0.65
    const dx = s.tip.x - s.pip.x;
    const dy = s.tip.y - s.pip.y;
    const dz = s.tip.z - s.pip.z;
    const len2D = Math.sqrt(dx * dx + dy * dy);
    const len3D = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const foreshortenRatio = len3D > 0.0001 ? len2D / len3D : 1;
    const sigC = foreshortenRatio > FORESHORTEN_THRESHOLD;

    // ── 信号 D：手指伸展角（基于 x/y 几何，不受 z 噪声影响）──
    // 新增：解决手势兼容问题（比耶/握拳/点赞等）
    // 弯折的手指指甲朝下或朝侧，不应渲染
    const extensionAngle = computeFingerExtensionAngle(s.pip, s.dip, s.tip);
    const sigD = extensionAngle < EXTENSION_ANGLE_THRESHOLD;

    // ── 多数投票：≥ 2 信号认可 → 可见（4 信号中 2 个通过）──
    const votes = [sigA, sigB, sigC, sigD].filter(Boolean).length;

    // ── 手势先验（M1）：甲板朝镜头即渲染，取代伸展角一票否决 ──
    // 蜷曲但甲面朝镜头（握拳/钩指/掌面回蜷）→ 渲染；
    // 侧缘（edge-on）用旧四信号佐证；甲板背向镜头 → 隐藏。
    if ((GESTURE_PRIOR_ENABLED || SEG_FUSION_ENABLED) && fo) {
      if (fo.facingCamera) return true;
      if (fo.edgeOn) {
        // M3 分割融合：侧缘且粗分割命中 → 补召回几何先验漏判的甲面。
        return votes >= 2;
      }
      return false;
    }

    // ── 强否定：四信号全部否定 → 不可见 ──
    if (!sigA && !sigB && !sigC && !sigD) return false;
    return votes >= 2;
  }

  // 指甲绘制函数
  function paintNails(
    ctx: CanvasRenderingContext2D,
    state: HandRenderState,
    lm: Landmark[],
    colors: string[],
    textures: (ImageBitmap | null)[] | undefined,
    currentMode: string,
    w: number,
    h: number,
    lightFrame: LightFrame | null,
    zScale: number,
    dorsumNormal: Vec3 | null,
    visibilityScores: number[],
    preferLayerReadback: boolean,
    translation?: { x: number; y: number },
    frameSequence?: number,
    traceMaterialBuilds = false,
    segClips: ReadonlyMap<number, SegRenderClip> = EMPTY_SEG_CLIPS,
    requirePixelEvidence = false,
    materialFrame?: ArVideoFrame,
    preparedPose?: ArFingerPoseFrame,
  ) {
    const painted = Array<boolean>(5).fill(false);
    if (preparedPose && (preparedPose.bindingId !== state.bindingId || preparedPose.identity.sequence !== frameSequence ||
        preparedPose.canvasWidth !== w || preparedPose.canvasHeight !== h || preparedPose.zScale !== zScale ||
        !materialFrame || preparedPose.identity.mediaTime !== materialFrame.mediaTime ||
        preparedPose.identity.capturedAt !== materialFrame.observedAt)) return painted;
    const paintDeadline = materialFrame ? materialFrame.observedAt + WORKER_OVERLAY_MAX_AGE_MS : Infinity;
    const materialPipeline = preferLayerReadback || materialPipelineRef.current?.backend === "hands"
      ? materialPipelineRef.current : null;
    const deferredCpuMaterial = preferLayerReadback || deferredCpuMaterialRef.current?.backend === "hands"
      ? deferredCpuMaterialRef.current : null;
    if (currentMode !== "texture") deferredCpuMaterial?.jobs.clear();
    // 可见手指共享一份当前帧副本；无可见手指时省去数组分配。
    let geometryLandmarks: Landmark[] | undefined;
    for (let f = 0; f < 5; f++) {
      // 材质重建也计入本帧时效；过期后把余下绘制时间留给新的源帧。
      if (performance.now() >= paintDeadline) break;
      const fingerKey = arHandFingerKey(state.bindingId, f);
      const rawTip = lm[TIPS[f]];
      const rawDip = lm[DIPS[f]];
      const rawPip = lm[PIPS[f]];
      const rawMcp = lm[NAIL_MCPS[f]];
      const color = colors[f] || "#E8A0BF";
      if (!rawTip || !rawDip) continue;

      // ── 时序平滑（先平滑关键点，再用平滑值做可见性判定）──
      const pose = preparedPose?.fingers[f];
      if (preparedPose && !pose) continue;
      const s = pose?.joints ?? state.smooth[f];
      const advanceSmoothing = !preparedPose && (frameSequence === undefined || state.smoothingSequence[f] !== frameSequence);
      if (advanceSmoothing) {
        if (translation) {
          for (const point of [s.tip, s.dip, s.pip, s.mcp]) {
            point.x += translation.x / w;
            point.y += translation.y / h;
          }
        }
        s.tip.x = ema(s.tip.x, rawTip.x);
        s.tip.y = ema(s.tip.y, rawTip.y);
        s.tip.z = ema(s.tip.z, rawTip.z);
        s.dip.x = ema(s.dip.x, rawDip.x);
        s.dip.y = ema(s.dip.y, rawDip.y);
        s.dip.z = ema(s.dip.z, rawDip.z);
        if (rawPip) {
          s.pip.x = ema(s.pip.x, rawPip.x);
          s.pip.y = ema(s.pip.y, rawPip.y);
          s.pip.z = ema(s.pip.z, rawPip.z);
        }
        if (rawMcp) {
          s.mcp.x = ema(s.mcp.x, rawMcp.x);
          s.mcp.y = ema(s.mcp.y, rawMcp.y);
          s.mcp.z = ema(s.mcp.z, rawMcp.z);
        }
        state.smoothingSequence[f] = frameSequence;
      }

      // ── 四信号融合可见性判定（使用平滑后的值）──
      // 手心侧的手指不贴图；逐指独立判定支持混合态
      const fo = pose ? pose.orientation : (GESTURE_PRIOR_ENABLED || SEG_FUSION_ENABLED) && dorsumNormal
        ? computeFingerNailOrientation(fingerJointPoints(lm, f, s), dorsumNormal, { x: w, y: h, z: zScale })
        : null;
      const segClip = segClips.get(f);
      const rawVis = computeFingerVisibility(lm, f, s, fo, !!segClip, requirePixelEvidence);
      const traceFinger = traceMaterialBuilds ? (reason: string, geometry?: NailGeometry) => {
        window.dispatchEvent(new CustomEvent("jiaru:ar-finger-decision", { detail: {
          frameSequence, bindingId: state.bindingId, fingerId: f, reason,
          pixelEvidence: !!segClip, requirePixelEvidence, rawVisible: rawVis,
          visibilityScore: visibilityScores[f], orientation: fo, geometry, surface: state.surfaces[f],
        } }));
      } : undefined;
      // 明确背向立即隐藏；历史平滑分数只用于不确定的朝向变化。
      if ((GESTURE_PRIOR_ENABLED || SEG_FUSION_ENABLED) && fo && !fo.facingCamera && !fo.edgeOn) {
        visibilityScores[f] = 0;
        traceFinger?.("back_facing");
        continue;
      }
      // 分割尚未回包属于证据缺失；暂停绘制，保留同一手指已确认的显隐状态。
      if (requirePixelEvidence && !segClip) { traceFinger?.("missing_pixel_evidence"); continue; }
      if (frameSequence === undefined || state.visibilitySequence[f] !== frameSequence) {
        visibilityScores[f] = ema(
          visibilityScores[f],
          rawVis ? 1 : 0,
          VISIBILITY_EMA_ALPHA
        );
        state.visibilitySequence[f] = frameSequence;
      }
      if (visibilityScores[f] < VISIBILITY_SMOOTH_THRESHOLD) {
        traceFinger?.(rawVis ? "visibility_warming" : "orientation_hidden");
        continue;
      }

      // ── 共享几何模型 + 几何级时序平滑 ──
      geometryLandmarks ??= [...lm];
      geometryLandmarks[TIPS[f]] = s.tip;
      geometryLandmarks[DIPS[f]] = s.dip;
      if (rawPip) geometryLandmarks[PIPS[f]] = s.pip;
      const rawGeometry = computeNailGeometry(
        geometryLandmarks,
        f,
        w,
        h,
        {
          zScale,
          ...(fo && fo.curl > CURL_GEOMETRY_THRESHOLD
            ? { curled: { curl: fo.curl, facingFactor: Math.abs(fo.nailNormal.z) } }
            : {}),
        },
      );
      if (!rawGeometry) { traceFinger?.("degenerate_geometry"); continue; }
      // Mask evidence corrects the complete texture surface before user calibration.
      // A smaller later visible mask only clips display; it cannot squeeze the UVs.
      const surfaceFit = currentMode === "texture" && segClip?.sourceRuns && segClip.sourceSequence !== undefined
        ? fitArNailSurface(rawGeometry, state.surfaces[f], {
          runs: segClip.sourceRuns, transform: segClip.transform, sequence: segClip.sourceSequence,
        }) : undefined;
      if (surfaceFit?.surface) state.surfaces[f] = surfaceFit.surface;
      const fitGeometry = surfaceFit?.geometry ?? rawGeometry;
      const fingerAdjustment = state.calibration.adjustments?.[f];
      const measured = adjustNailGeometry(
        fitGeometry,
        fingerAdjustment?.lengthScale ?? state.calibration.scale,
        fingerAdjustment?.rootOffset ?? state.calibration.offset,
        fingerAdjustment?.widthScale ?? state.calibration.scale,
        fingerAdjustment?.sideOffset ?? 0,
        fingerAdjustment?.rotationOffset ?? 0,
      );

      const previousGeometry = state.geometry[f];
      const previous = translation && previousGeometry ? {
        ...previousGeometry,
        cx: previousGeometry.cx + translation.x,
        cy: previousGeometry.cy + translation.y,
      } : previousGeometry;
      const movement = previous
        ? Math.hypot(measured.cx - previous.cx, measured.cy - previous.cy)
        : Number.POSITIVE_INFINITY;
      const alpha = movement > measured.width * 0.22 ? 0.82 : 0.55;
      const geometry = frameSequence !== undefined && state.geometrySequence[f] === frameSequence && previousGeometry
        ? previousGeometry : previous
        ? smoothNailGeometry(previous, measured, alpha)
        : measured;
      state.geometry[f] = geometry;
      state.geometrySequence[f] = frameSequence;

      const { cx, cy, length: nl, width: nw } = geometry;

      // ── 逐指甲渲染样式（甲型模板 + 光泽系数）──
      // 未配置 nailStyles 时为 null → round 历史参数、gloss 系数 1，渲染与旧版一致
      const style = nailStylesRef.current?.[f] ?? null;
      const shapeProfile = getNailShapeProfile(style?.shape ?? null, f);
      const glossFactor = glossToRenderFactor(style?.gloss ?? null);

      // ── 环境光照采样（共享缩略帧邻域均值）──
      const env = lightFrame
        ? sampleEnvLight(lightFrame, cx, cy, w, h)
        : NEUTRAL_ENV_LIGHT;

      // ── 纹理模式渲染计划：长宽比保真（原封不动贴回）──
      // 宽度对齐真实甲面（含宽度滑杆），渲染长度 = 宽度 × 纹理自身长宽比，
      // 甲根边缘锚定在估算甲面的甲根边缘，延长部分向甲尖自然伸出。
      const tex = currentMode === "texture" ? textures?.[f] : null;
      const frame = tex ? getTextureFrame(tex) : null;
      const alphaShaped = frame?.shaped ?? false;
      let renderGeometry = geometry;
      let renderLength = nl;
      if (tex && frame && tex.width > 0 && tex.height > 0) {
        const plan = computeTextureRenderPlan(geometry, frame.height / frame.bodyWidth, 3,
          fingerAdjustment?.lengthScale ?? state.calibration.scale,
          fingerAdjustment?.widthScale ?? state.calibration.scale);
        renderLength = plan.length;
        renderGeometry = { ...geometry, cx: plan.cx, cy: plan.cy, length: plan.length };
      }

      const layerSize = tex && frame && alphaShaped
        ? textureLayerSize(textureDrawRect(frame, tex.width, tex.height, nw, renderLength), nw, renderLength)
        : null;
      const layer = layerSize
        ? acquireNailLayerCanvas(state, f, layerSize.width, layerSize.height, preferLayerReadback)
        : null;

      ctx.save();
      try {
      if (segClip) {
        const originalTransform = ctx.getTransform();
        const m = segClip.transform;
        ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
        ctx.clip(segClip.path);
        ctx.setTransform(originalTransform);
      }
      if (tex && frame && alphaShaped && layer) {
        materialPipeline?.visible.add(fingerKey);
        deferredCpuMaterial?.visible.add(fingerKey);
        // 自带 alpha 轮廓的提取产物：纹理 + 材质在离屏合成，
        // source-atop 把材质层限制在纹理 alpha 内（不越出提取轮廓），
        // 再按延长后的渲染几何整体上屏。
        const { canvas: layerCanvas, ctx: lctx } = layer;
        // 合成层内容只依赖纹理、甲面档位尺寸、光照与光泽；位移与旋转由画布变换承担。
        // 命中缓存时复用上一帧结果，省掉重绘与逐指像素回读（真机单帧约 20ms）。
        const layerSignature = [
          textureLayerId(tex),
          f,
          getArHandFingerCalibrationVersion(state, f),
          Math.round(glossFactor * 10),
          style?.shape ?? "",
        ].join("|");

        const nowMs = performance.now();
        const layerHasContent = layer.drawnWidth > 0 && layer.drawnLength > 0;
        const layerMatchesSignature = layerHasContent && layer.signature === layerSignature;
        const layerReady = layerHasContent &&
          (!materialPipeline || layerMatchesSignature);
        // 尺寸只在相对变化超过容差时重建：上屏会按当前几何等比缩放，
        // 容差内的尺寸差不会体现为甲面大小偏差，只影响纹理重采样锐度。
        const sizeDelta = layerReady
          ? Math.max(
              Math.abs(nw - layer.drawnWidth) / Math.max(1, layer.drawnWidth),
              Math.abs(renderLength - layer.drawnLength) / Math.max(1, layer.drawnLength),
            )
          : 1;
        // 环境光只在亮度差超过阈值时重建：层内亮度是烘焙结果，读数抖动不触发重绘。
        const lightDelta = layerReady ? Math.abs(env.brightness - layer.drawnBrightness) : 1;
        const signatureChanged = layer.signature !== layerSignature;
        const sizeChanged = sizeDelta >= NAIL_LAYER_SIZE_TOLERANCE;
        const lightChanged = lightDelta >= NAIL_LAYER_LIGHT_TOLERANCE;
        const rebuildInterval = materialFallbackRef.current && !signatureChanged
          ? NAIL_LAYER_FALLBACK_REBUILD_MS
          : NAIL_LAYER_MIN_REBUILD_MS;
        const rebuildWanted =
          !layerReady ||
          ((signatureChanged || sizeChanged || lightChanged) &&
            nowMs - layer.builtAt >= rebuildInterval);
        const rebuildReasons = !layerReady
          ? ["initial"]
          : [
              ...(signatureChanged ? ["signature"] : []),
              ...(sizeChanged ? ["size"] : []),
              ...(lightChanged ? ["light"] : []),
            ];
        // 故障回退时初始空层也逐帧补齐，避免首张 Worker 失败后同帧重建五指。
        const pendingCurrent = !!materialPipeline && layer.pendingSignature === layerSignature;
        const deferCpuBuild = !!deferredCpuMaterial && materialFallbackRef.current;
        const queueWorkerBuild = !!materialPipeline?.jobs.queueEnabled && !materialPipeline.jobs.closed;
        const rebuildDue = rebuildWanted && !pendingCurrent &&
          (queueWorkerBuild || deferCpuBuild || layerRebuildBudgetRef.current > 0 || (!layerHasContent && !materialFallbackRef.current));

        if (rebuildDue) {
          const material: ArMaterialParams = {
            width: nw, length: renderLength, brightness: env.brightness, finger: f,
            gloss: glossFactor, shape: shapeProfile, geometry: renderGeometry,
            pixelRatio: window.devicePixelRatio || 1, preferReadback: preferLayerReadback,
          };
          const commit = (bitmap?: ImageBitmap) => {
            layer.bitmap?.close();
            layer.bitmap = bitmap;
            layer.sourceCanvas = undefined;
            layer.signature = layerSignature;
            layer.drawnWidth = nw;
            layer.drawnLength = renderLength;
            layer.drawnBrightness = env.brightness;
            layer.builtAt = performance.now();
          };
          if (materialPipeline && !materialPipeline.jobs.closed) {
            const epoch = materialPipeline.epoch;
            const calibrationVersion = getArHandFingerCalibrationVersion(state, f);
            const liveTextureIds = (textures ?? []).flatMap(texture => texture ? [textureLayerId(texture)] : []);
            const pendingToken = ++materialRequestSeqRef.current;
            // 已登记纹理的 postMessage 可同步失败，回调可能在 submit 返回前清理此标记。
            layer.pendingSignature = layerSignature;
            layer.pendingToken = pendingToken;
            const isCurrent = () => layer.pendingToken === pendingToken && layer.pendingSignature === layerSignature &&
              materialPipelineRef.current === materialPipeline &&
              materialPipeline.epoch === epoch && materialPipeline.visible.has(fingerKey) &&
              state.active && handStatesRef.current.get(state.bindingId) === state &&
              getArHandFingerCalibrationVersion(state, f) === calibrationVersion &&
              modeRef.current === "texture" && texRef.current?.[f] === tex &&
              (nailStylesRef.current?.[f] ?? null) === style && state.layers[f] === layer;
            const accepted = materialPipeline.jobs.submit(tex, {
              textureId: textureLayerId(tex),
              canvasWidth: layerCanvas.width,
              canvasHeight: layerCanvas.height,
              material,
            }, liveTextureIds, result => {
              if ("error" in result) {
                console.warn("[AR] 材质 Worker 回退到主线程", result.error);
                // Worker 传输或执行失败后，立即撤销整条材质 Worker 管线。
                // 仅保留 closed 的 jobs 会让 layer.signature 继续命中缓存，
                // 后续帧无法进入主线程重建，导致故障场景长期停留在旧材质。
                if (materialPipelineRef.current === materialPipeline) {
                  materialPipeline.jobs.close();
                  materialPipelineRef.current = null;
                  materialFallbackRef.current = true;
                  // 保留其他手指已就绪的缓存，只让本次失败的指甲进入
                  // 下一帧主线程重建，避免故障回落同时重建五层。
                  layer.signature = "";
                  layer.builtAt = 0;
                  layer.pendingSignature = undefined;
                  layer.pendingToken = undefined;
                }
                return;
              }
              if (!isCurrent()) {
                if (layer.pendingToken === pendingToken) {
                  layer.pendingSignature = undefined;
                  layer.pendingToken = undefined;
                }
                result.bitmap.close();
                return;
              }
              layer.pendingSignature = undefined;
              layer.pendingToken = undefined;
              commit(result.bitmap);
            }, queueWorkerBuild ? {
              key: fingerKey,
              isCurrent,
              onDiscard: () => {
                if (layer.pendingToken === pendingToken) {
                  layer.pendingSignature = undefined;
                  layer.pendingToken = undefined;
                }
              },
              getLiveTextures: () => (texRef.current ?? []).flatMap(texture => texture ? [textureLayerId(texture)] : []),
            } : undefined);
            if (accepted) {
              layerRebuildBudgetRef.current -= 1;
            } else if (layer.pendingToken === pendingToken) {
              layer.pendingSignature = undefined;
              layer.pendingToken = undefined;
            }
          } else {
            const build = (executionSequence = frameSequence) => {
              const buildStartedAt = traceMaterialBuilds ? performance.now() : 0;
              materialPainter.buildLayer(lctx, layerCanvas, tex, material);
              if (traceMaterialBuilds) {
                window.dispatchEvent(new CustomEvent("jiaru:ar-layer-build", {
                  detail: {
                    sequence: executionSequence ?? null,
                    finger: f,
                    textureId: textureLayerId(tex),
                    reasons: rebuildReasons,
                    materialFallback: materialFallbackRef.current,
                    durationMs: performance.now() - buildStartedAt,
                    width: layerCanvas.width,
                    height: layerCanvas.height,
                    brightness: env.brightness,
                    sizeDelta,
                    lightDelta,
                  },
                }));
              }
              // 完成的 CPU 材质冻结为位图，复用现有位图绘制与释放路径。
              // 缺少同步转移能力的环境继续使用原画布。
              const bitmap = deferCpuBuild && typeof layerCanvas.transferToImageBitmap === "function"
                ? layerCanvas.transferToImageBitmap()
                : undefined;
              commit(bitmap);
            };
            if (deferCpuBuild && deferredCpuMaterial && layerRebuildBudgetRef.current <= 0) {
              const epoch = deferredCpuMaterial.epoch;
              const calibrationVersion = getArHandFingerCalibrationVersion(state, f);
              // 每指只保留最新几何和光照快照，执行时再校验会话及资源归属。
              deferredCpuMaterial.jobs.set(fingerKey, {
                isCurrent: () => deferredCpuMaterialRef.current === deferredCpuMaterial &&
                  deferredCpuMaterial.epoch === epoch && deferredCpuMaterial.visible.has(fingerKey) &&
                  state.active && handStatesRef.current.get(state.bindingId) === state &&
                  getArHandFingerCalibrationVersion(state, f) === calibrationVersion &&
                  materialFallbackRef.current && modeRef.current === "texture" &&
                  texRef.current?.[f] === tex && (nailStylesRef.current?.[f] ?? null) === style &&
                  state.layers[f] === layer,
                run: build,
              });
            } else {
              layerRebuildBudgetRef.current -= 1;
              // 当前源帧尚未重建材质时，直接用剩余预算完成首指，减少一次等帧。
              if (deferCpuBuild) {
                deferredCpuMaterial?.jobs.delete(fingerKey);
                if (materialFrame) cpuMaterialBuiltFramesRef.current.add(materialFrame);
              }
              build();
            }
          }
        }

        // 同步回退重建可能已在本帧提交，绘制前读取最新缓存状态。
        if (layer.drawnWidth > 0 && layer.drawnLength > 0 && layer.signature === layerSignature) {
          // 缓存层按构建时的档位尺寸绘制；上屏时按当前尺寸等比缩放，
          // 甲面大小始终跟随几何，档位差不会变成尺寸偏差。
          const source = layer.bitmap ?? layer.sourceCanvas ?? layerCanvas;
          const drawW = source.width * nw / layer.drawnWidth;
          const drawH = source.height * renderLength / layer.drawnLength;
          if (performance.now() >= paintDeadline) break;
          ctx.save();
          try {
          applyNailGeometryTransform(ctx, renderGeometry);
          ctx.drawImage(source, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
          } finally { ctx.restore(); }
          painted[f] = true;
        }
        // 当前纹理的保护层尚未就绪时等待下一帧，避免旧纹理或未保护的直绘上屏。
      } else {
        if (performance.now() >= paintDeadline) break;
        // ── 第一层：底色/纹理（连续采样）──
        ctx.save();
        try {
        if (!tex && segClip) {
          // 纯色直接覆盖当前可见像素；骨架甲型仅用于材质方向与光照。
          paintArSegColor(ctx, segClip, color);
        } else if (tex) {
          applyNailGeometryTransform(ctx, renderGeometry);
          // 纹理模式（不透明位图或合成层不可用）：贝塞尔形状裁剪 + 连续摄影纹理采样
          drawNailShape(ctx, renderLength, nw, f, shapeProfile);
          ctx.clip();
          drawPhotoTexture(ctx, tex, renderLength, nw);
        } else {
          applyNailGeometryTransform(ctx, renderGeometry);
          // 纯色模式：填充指甲形状（使用逐指形状参数）
          drawNailShape(ctx, nl, nw, f, shapeProfile);
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.85;
          ctx.fill();
        }

        } finally { ctx.restore(); }

        // ── 第二层：材质细节（菲涅尔 + 颗粒 + 暗角）──
        if (performance.now() >= paintDeadline) break;
        ctx.save();
        try {
        applyNailGeometryTransform(ctx, renderGeometry);
        drawMaterialDetails(ctx, renderLength, nw, env.brightness, f, glossFactor * (tex ? .12 : 1), shapeProfile);
        } finally { ctx.restore(); }

        // ── 第三层：镜面高光 ──
        if (performance.now() >= paintDeadline) break;
        ctx.save();
        try {
        applyNailGeometryTransform(ctx, renderGeometry);
        drawSpecularHighlight(ctx, renderLength, nw, env.brightness, f, glossFactor * (tex ? .12 : 1), shapeProfile);
        } finally { ctx.restore(); }
        painted[f] = true;
      }
      } finally { ctx.restore(); }

      traceFinger?.(painted[f] ? "draw_submitted" : "material_pending", renderGeometry);

      // ── 当前校准指甲根标尺（仅用户开启时显示）──
      if (painted[f] && showFitGuidesRef.current && state.bindingId === calibrationBindingRef.current && f === activeFingerRef.current) {
        fitGuideRef.current = { finger: f, raw: fitGeometry, rendered: renderGeometry,
          fit: { lengthScale: fingerAdjustment?.lengthScale ?? state.calibration.scale,
            widthScale: fingerAdjustment?.widthScale ?? state.calibration.scale,
            rootOffset: fingerAdjustment?.rootOffset ?? state.calibration.offset,
            sideOffset: fingerAdjustment?.sideOffset ?? 0, rotationOffset: fingerAdjustment?.rotationOffset ?? 0 },
          time: performance.now() };
        ctx.save();
        try {
        applyNailGeometryTransform(ctx, renderGeometry);
        ctx.beginPath();
        ctx.moveTo(-nw / 2, (tex ? renderLength : nl) / 2);
        ctx.lineTo(nw / 2, (tex ? renderLength : nl) / 2);
        ctx.lineWidth = Math.max(2, nw * 0.08);
        ctx.strokeStyle = "#ff8a73";
        ctx.stroke();
        } finally { ctx.restore(); }
        const handles = fitHandlePoints(renderGeometry);
        ctx.save();
        try {
        ctx.fillStyle = "#ff8a73";
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 2;
        for (const p of Object.values(handles)) {
          ctx.beginPath(); ctx.arc(p.x, p.y, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
        } finally { ctx.restore(); }
      }
    }
    return painted;
  }

  useEffect(() => {
    // 同步 nailColors 到 ref（在 effect 内更新 ref 是安全的）
    colRef.current = nailColors;
  }, [nailColors]);

  // 自动启动改为手动启动（移动端需要用户手势触发摄像头权限）
  const [userStarted, setUserStarted] = useState(false);
  const startBtnRef = useRef<HTMLButtonElement>(null);

  const handleStartCamera = () => {
    console.log("[AR] Start button clicked");
    setStatus("loading");
    setStatusMsg("正在准备摄像头…");
    setDiag([]);
    setRecognitionFailed(false);
    setUserStarted(true);
  };

  const resetCameraStart = () => {
    teardownRef.current?.();
    setStatus("init");
    setStatusMsg("请点击按钮启动摄像头");
    setHandCnt(-1);
    setDiag([]);
    setRecognitionFailed(false);
    setUserStarted(false);
  };

  const handleCameraChange = (deviceId: string) => {
    if (!deviceId || deviceId === (cameraDeviceId ?? activeCameraDeviceId)) return;
    // 先同步取消旧会话，再由 effect 创建新会话；迟到的授权与回包沿旧 signal 释放。
    teardownRef.current?.();
    setCameraDeviceId(deviceId);
    handleStartCamera();
  };

  const cameraSelector = cameraDevices.length > 1 && (
    <label className="flex max-w-full items-center gap-2 rounded-full border border-white/20 bg-black/70 px-3 text-xs text-white">
      镜头
      <select
        aria-label="选择摄像头"
        className="min-h-11 min-w-11 max-w-40 bg-transparent text-white focus-visible:outline-2 focus-visible:outline-[var(--coral)] disabled:opacity-60"
        value={cameraDeviceId ?? activeCameraDeviceId}
        disabled={status === "loading"}
        onChange={event => handleCameraChange(event.target.value)}
      >
        {cameraDeviceId && !cameraDevices.some(device => device.deviceId === cameraDeviceId) && (
          <option value={cameraDeviceId} className="bg-black">已选摄像头（不可用）</option>
        )}
        {cameraDevices.map((device, index) => (
          <option key={device.deviceId} value={device.deviceId} className="bg-black">
            {device.label || `摄像头 ${index + 1}`}
          </option>
        ))}
      </select>
    </label>
  );

  // 用原生 DOM 事件启动，绕过 React 合成事件在移动端可能的延迟/不触发问题
  useEffect(() => {
    const btn = startBtnRef.current;
    if (!btn) return;
    const handler = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      console.log("[AR] Start button clicked via native event");
      setUserStarted(true);
    };
    btn.addEventListener("click", handler);
    btn.addEventListener("touchend", handler, { passive: false });
    return () => {
      btn.removeEventListener("click", handler);
      btn.removeEventListener("touchend", handler);
    };
  }, []);

  useEffect(() => {
    texRef.current = nailTextures;
  }, [nailTextures]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    nailScaleRef.current = nailScale;
  }, [nailScale]);

  useEffect(() => {
    nailOffsetRef.current = nailOffset;
  }, [nailOffset]);

  useEffect(() => {
    nailAdjustmentsRef.current = nailAdjustments;
  }, [nailAdjustments]);

  useEffect(() => {
    const binding = calibrationBindingRef.current;
    const state = binding ? handStatesRef.current.get(binding) : undefined;
    if (state?.active) {
      updateArHandCalibration(state, { scale: nailScale, offset: nailOffset, adjustments: nailAdjustments });
    }
  }, [nailScale, nailOffset, nailAdjustments]);

  useEffect(() => { calibrationChangeRef.current = onCalibrationChange; }, [onCalibrationChange]);

  useEffect(() => {
    nailStylesRef.current = nailStyles ?? [];
  }, [nailStyles]);

  useEffect(() => {
    showFitGuidesRef.current = showFitGuides;
  }, [showFitGuides]);

  useEffect(() => {
    activeFingerRef.current = activeFinger ?? null;
  }, [activeFinger]);

  useEffect(() => {
    cameraActiveChangeRef.current = onCameraActiveChange;
  }, [onCameraActiveChange]);

  // §7.1 Step 1「开启实时摄像头」：页面来源卡片递增 startSignal 时代为触发一次启动。
  // userStarted 刻意不进依赖：信号只在未启动状态下消费，启动中的重复信号忽略。
  // 启动经微任务触发：effect 同步路径不调用含 setState 的启动函数。
  useEffect(() => {
    if (startSignal <= 0) return;
    if (lastStartSignalRef.current === startSignal) return;
    lastStartSignalRef.current = startSignal;
    if (!userStarted) queueMicrotask(() => handleStartCamera());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startSignal]);

  useEffect(() => {
    const viewport = window.visualViewport;
    const updateFrameRatio = () => {
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      if (width <= 0 || height <= 0) return;

      const nextRatio = calculateViewportAspectRatio(width, height);
      setFrameAspectRatio((current) =>
        Math.abs(current - nextRatio) < 0.001 ? current : nextRatio,
      );
    };

    updateFrameRatio();
    window.addEventListener("resize", updateFrameRatio);
    window.addEventListener("orientationchange", updateFrameRatio);
    viewport?.addEventListener("resize", updateFrameRatio);

    return () => {
      window.removeEventListener("resize", updateFrameRatio);
      window.removeEventListener("orientationchange", updateFrameRatio);
      viewport?.removeEventListener("resize", updateFrameRatio);
    };
  }, []);

  useEffect(() => {
    if (!userStarted) return; // 等待用户点击按钮
    const videoElement = vref.current;
    if (!videoElement) return;
    const video = videoElement;
    const session = createArCameraSession(video);
    const { signal } = session;
    const imageMotionBridge = IMAGE_MOTION_ENABLED
      ? createArImageMotionFrameBridge({ enabled: true, signal })
      : undefined;
    const probeParameters = window.location.hostname === "localhost" &&
      (process.env.NODE_ENV === "development" || process.env.NEXT_PUBLIC_AR_WORKER_CANDIDATE === "1" || SEG_FUSION_ENABLED)
      ? new URLSearchParams(window.location.search)
      : undefined;
    let traceFrame = probeParameters?.get("arTrace") === "1";
    const tracedFrameKeys = new Set<string>();
    const AR_TRACE_FRAME_LIMIT = 2048;
    let traceFrameLimitReported = false;
    function allowArFrameTrace(sequence: number, mediaTime: number) {
      if (!traceFrame) return false;
      const key = `${sequence}:${mediaTime}`;
      if (tracedFrameKeys.has(key)) return true;
      if (tracedFrameKeys.size >= AR_TRACE_FRAME_LIMIT) {
        traceFrame = false;
        if (!traceFrameLimitReported) {
          traceFrameLimitReported = true;
          window.dispatchEvent(new CustomEvent("jiaru:ar-frame-timeline-limit", {
            detail: { limit: AR_TRACE_FRAME_LIMIT, recorded: tracedFrameKeys.size },
          }));
        }
        return false;
      }
      tracedFrameKeys.add(key);
      return true;
    }
    const traceArFrameTimeline = (sample: ArFrameTimelineSample) => {
      if (!allowArFrameTrace(sample.sequence, sample.mediaTime)) return;
      window.dispatchEvent(new CustomEvent("jiaru:ar-frame-timeline", { detail: sample }));
    };
    const useWorkerCandidate = process.env.NEXT_PUBLIC_AR_WORKER_CANDIDATE === "1";
    const useWorkerTracking = useWorkerCandidate || probeParameters?.get("arTracker") === "worker";
    const splitPalmMotion = probeParameters?.get("arPose") === "translation";
    const preferLayerReadback = useWorkerCandidate || probeParameters?.get("arLayers") === "readback";
    const identityTracker = createArHandIdentityTracker();
    const handRecoverySelector = createArHandRecoverySelector();
    let lastAcceptedMediaTime = -Infinity;
    let trackingLayout: string | undefined;
    let trackingEpoch = 0;
    let lastSourceFrameAt = -Infinity;
    let overlayTimer: ReturnType<typeof setTimeout> | undefined;
    let activeRoiRequest: RoiRequestSnapshot | null = null;
    let currentSegFrame: ArSegFrameIdentity | undefined;
    let lastSegAcceptedSequence = -1;
    let lastSegKeyframeAt = -Infinity;
    let anonymousNailTrack: ArAnonymousNailsState | undefined;
    let segEvidence: {
      response: ArSegKeyframeResponse;
      assignments: ArSegFingerAssignment[];
      targets: ArSegFingerTarget[];
      paths: Map<number, Path2D>;
      runs: Map<number, ReturnType<typeof getArSegMaskRunRectangles>>;
    } | undefined;
    interface PreparedHand {
      lm: Landmark[];
      state: HandRenderState;
      decision: HandOrientationDecision;
      stableOrientation: HandOrientation;
      dorsumNormal: Vec3 | null;
      renderNails: boolean;
      translation?: { x: number; y: number };
      pose?: ArFingerPoseFrame;
    }
    let latestTrackedResult: {
      res: HandResults; frame: ArVideoFrame; identity: ArSegFrameIdentity; workerFrame: boolean;
      identities: ReturnType<typeof identityTracker.update>;
      preparedHands: Map<number, PreparedHand>;
    } | undefined;
    let pendingSeg: {
      id: string;
      identity: ArSegFrameIdentity;
      sourceCrop?: ArSegSourceCrop;
      bitmap?: ImageBitmap;
      targets?: ArSegFingerTarget[];
      sent: boolean;
      response?: ArSegKeyframeResponse;
      timer?: ReturnType<typeof setTimeout>;
    } | undefined;
    let motionCaptureCanvas: HTMLCanvasElement | undefined;

    function motionFrameIdentity(frame: ArVideoFrame): ArSegFrameIdentity {
      const rect = video.getBoundingClientRect();
      return { sessionEpoch: trackingEpoch, sequence: frame.sequence, mediaTime: frame.mediaTime,
        capturedAt: frame.observedAt, sourceWidth: frame.width, sourceHeight: frame.height,
        layoutKey: `${Math.round(rect.width)}:${Math.round(rect.height)}:${frame.width}:${frame.height}` };
    }

    function captureMotionPixels(source: CanvasImageSource, frame: ArVideoFrame): Uint8ClampedArray | undefined {
      if (!IMAGE_MOTION_ENABLED || signal.aborted) return undefined;
      try {
        const capture = motionCaptureCanvas ?? (motionCaptureCanvas = document.createElement("canvas"));
        capture.width = frame.width; capture.height = frame.height;
        const context = capture.getContext("2d", { willReadFrequently: true });
        if (!context) return undefined;
        context.drawImage(source, 0, 0, frame.width, frame.height);
        return new Uint8ClampedArray(context.getImageData(0, 0, frame.width, frame.height).data);
      } catch { return undefined; }
    }

    function motionRegion(target: ArSegFingerTarget, frame: ArSegFrameIdentity): ArImageMotionRegion {
      const tipX = target.tip.x * frame.sourceWidth, tipY = target.tip.y * frame.sourceHeight;
      const baseX = target.base.x * frame.sourceWidth, baseY = target.base.y * frame.sourceHeight;
      const length = Math.max(24, Math.min(128, Math.hypot(tipX - baseX, tipY - baseY) * 3));
      return { key: `${target.bindingId}:${target.fingerId}`, bounds: {
        x: Math.max(0, Math.min(frame.sourceWidth - length, tipX - length * 0.65)),
        y: Math.max(0, Math.min(frame.sourceHeight - length, tipY - length * 0.65)),
        width: Math.min(length, frame.sourceWidth), height: Math.min(length, frame.sourceHeight),
      } };
    }

    function captureMotionSource(source: CanvasImageSource, frame: ArVideoFrame, captureSourceCandidate = false) {
      if (!IMAGE_MOTION_ENABLED || !imageMotionBridge) return;
      const identity = motionFrameIdentity(frame);
      imageMotionBridge.observe(identity);
      // 没有待准备的分割源、也没有在途匹配时，只登记身份，不读回整帧像素。
      if (!captureSourceCandidate && !imageMotionBridge.preparedSource) return;
      const rgba = captureMotionPixels(source, frame); if (!rgba) return;
      if (imageMotionBridge.capture(identity, rgba)) {
        if (imageMotionBridge.preparedSource) {
          void imageMotionBridge.estimate(identity).then(result => {
            if (result.ok) window.dispatchEvent(new CustomEvent("jiaru:ar-image-motion-estimated", { detail: result }));
          });
        }
      }
    }

    function prepareMotionSource(frame: ArSegFrameIdentity, targets: readonly ArSegFingerTarget[]) {
      if (!IMAGE_MOTION_ENABLED || !imageMotionBridge || !targets.length) return;
      const regions = targets.filter(target => !target.backFacing).map(target => motionRegion(target, frame));
      if (!regions.length) return;
      void imageMotionBridge.prepare(frame, regions);
    }
    let lightSampler: ReturnType<typeof createArLightSampler> | undefined;
    function closeMaterialPipeline() {
      deferredCpuMaterialRef.current?.jobs.clear();
      deferredCpuMaterialRef.current = null;
      materialPipelineRef.current?.jobs.close();
      materialPipelineRef.current = null;
      materialFallbackRef.current = false;
      for (const layer of [...handStatesRef.current.values()].flatMap(state => state.layers)) {
        if (!layer) continue;
        layer.pendingSignature = undefined;
        layer.pendingToken = undefined;
        layer.bitmap?.close();
        layer.bitmap = undefined;
        layer.sourceCanvas = undefined;
        layer.drawnWidth = 0;
        layer.drawnLength = 0;
        layer.signature = "";
      }
    }

    function startHandsMaterialPipeline() {
      if (signal.aborted || !HANDS_MATERIAL_WORKER_ENABLED || deferredCpuMaterialRef.current?.backend === "hands") return;
      deferredCpuMaterialRef.current = {
        backend: "hands", epoch: 0, visible: new Set(), jobs: new Map(),
      };
      materialFallbackRef.current = false;
      try {
        materialPipelineRef.current = {
          backend: "hands", epoch: 0, visible: new Set(),
          jobs: createArMaterialJobs(materialPainter.getGrainData, { maxQueuedJobs: 10 }),
        };
      } catch (error) {
        materialFallbackRef.current = true;
        console.warn("[AR] Hands 材质 Worker 初始化失败，使用主线程", error);
      }
    }

    function rebuildHandsFallbackMaterial(frame: ArVideoFrame) {
      const pipeline = deferredCpuMaterialRef.current;
      if (signal.aborted || pipeline?.backend !== "hands" || !materialFallbackRef.current ||
          cpuMaterialBuiltFramesRef.current.has(frame)) return;
      try {
        for (const [fingerKey, job] of pipeline.jobs) {
          pipeline.jobs.delete(fingerKey);
          if (!job.isCurrent()) continue;
          // 同一源帧的首次尝试即消费预算，异常或重复回放也不再重建第二指。
          cpuMaterialBuiltFramesRef.current.add(frame);
          job.run(frame.sequence);
          break;
        }
      } catch (error) {
        console.warn("[AR] Hands CPU 材质重建失败", error);
      }
    }
    const canvas = cref.current;
    let workerOverlayPainted = false;
    session.own(() => {
      imageMotionBridge?.close();
      clearTimeout(overlayTimer);
      closeMaterialPipeline();
      resetTrackingGeometry();
      configureHandCountRef.current = null;
      fitGuideRef.current = null;
      fitDragRef.current = null;
      if (canvas) canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    });

    function clearSegRequest() {
      if (pendingSeg) {
        clearTimeout(pendingSeg.timer);
        pendingSeg.bitmap?.close();
      }
      pendingSeg = undefined;
      anonymousNailTrack = undefined;
    }

    function expireOverlay() {
      if (signal.aborted) return;
      workerOverlayPainted = false;
      if (canvas) canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      if (performance.now() - lastSourceFrameAt >= WORKER_OVERLAY_MAX_AGE_MS) {
        resetTrackingGeometry();
      } else {
        materialPipelineRef.current?.visible.clear();
        deferredCpuMaterialRef.current?.visible.clear();
        deferredCpuMaterialRef.current?.jobs.clear();
        fitGuideRef.current = null;
        fitDragRef.current = null;
      }
      updateFingerVisibility(Array<boolean>(5).fill(false));
    }

    function retireHandBinding(bindingId: string) {
      const state = handStatesRef.current.get(bindingId);
      if (!state) return;
      retireArHandRenderState(state, layer => {
        layer.pendingToken = undefined;
        layer.pendingSignature = undefined;
        layer.bitmap?.close();
        layer.bitmap = undefined;
        layer.sourceCanvas = undefined;
      });
      handStatesRef.current.delete(bindingId);
      for (let finger = 0; finger < 5; finger++) {
        const key = arHandFingerKey(bindingId, finger);
        materialPipelineRef.current?.visible.delete(key);
        deferredCpuMaterialRef.current?.visible.delete(key);
        deferredCpuMaterialRef.current?.jobs.delete(key);
      }
      if (calibrationBindingRef.current === bindingId) {
        calibrationBindingRef.current = null;
        fitGuideRef.current = null;
        fitDragRef.current = null;
      }
    }

    function resetTrackingGeometry(preserveHandBindings = false) {
      latestTrackedResult = undefined;
      if (typeof imageMotionBridge !== "undefined") imageMotionBridge.reset();
      if (typeof motionCaptureCanvas !== "undefined" && motionCaptureCanvas) {
        motionCaptureCanvas.width = 0;
        motionCaptureCanvas.height = 0;
        motionCaptureCanvas = undefined;
      }
      trackingEpoch++;
      lastSourceFrameAt = -Infinity;
      lastHandBboxAtRef.current = Number.NEGATIVE_INFINITY;
      activeRoiRequest = null;
      handRecoverySelector.reset();
      // 布局与姿态复位仍丢弃全部旧证据；未发送图像的 Worker 可继续预热。
      // 在途推理必须终止，避免新旧请求并行；关闭会话仍立即释放 Worker。
      const retireSegWorker = signal.aborted || pendingSeg?.sent === true;
      clearSegRequest();
      if (retireSegWorker) {
        segWorkerRef.current?.terminate();
        segWorkerRef.current = null;
      }
      segEvidence = undefined;
      anonymousNailTrack = undefined;
      currentSegFrame = undefined;
      lastSegAcceptedSequence = -1;
      lastSegKeyframeAt = -Infinity;
      if (preserveHandBindings) {
        for (const state of handStatesRef.current.values()) resetArHandRenderGeometry(state);
      } else {
        identityTracker.reset();
        for (const bindingId of handStatesRef.current.keys()) retireHandBinding(bindingId);
        lastAcceptedMediaTime = -Infinity;
      }
      trackingLayout = undefined;
      segInstancesRef.current = [];
      const deferredCpuMaterial = deferredCpuMaterialRef.current;
      if (deferredCpuMaterial) {
        deferredCpuMaterial.epoch++;
        deferredCpuMaterial.visible.clear();
        deferredCpuMaterial.jobs.clear();
      }
      const materialPipeline = materialPipelineRef.current;
      if (materialPipeline) {
        materialPipeline.epoch++;
        materialPipeline.visible.clear();
      }
      fitGuideRef.current = null;
      fitDragRef.current = null;
    }

    // 用户离开当前画面（切换标签页/应用、最小化窗口、离开站点）时立即停用摄像头，
    // 与“画面仅在内存中处理”的隐私约定一致；返回页面后需重新点击开启。
    function teardownToInit() {
      session.close();
      cameraActiveChangeRef.current?.(false);
      setStatus("init");
      setStatusMsg("请点击按钮启动摄像头");
      handCntUiRef.current = -1;
      handLabelUiRef.current = null;
      setHandCnt(-1);
      setHandLabel(null);
      setOrientation("none");
      setDiag([]);
      setRecognitionFailed(false);
      orientationRef.current = "none";
      resetTrackingGeometry();
      updateFingerVisibility([false, false, false, false, false]);
      setUserStarted(false);
    }
    // 暴露给渲染层「关闭摄像头」按钮；effect 重启时覆盖，卸载时清理。
    teardownRef.current = teardownToInit;

    function handleVisibilityChange() {
      if (document.visibilityState === "hidden") teardownToInit();
    }

    function handlePageHide() {
      teardownToInit();
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    // 兜底：部分安卓浏览器切后台不派发 visibilitychange（页面仍报告 visible、
    // 定时器照常），但视频帧呈现停摆、跟踪冻结；距最近一次跟踪结果超过阈值时
    // 同样立即停用摄像头。
    let lastFrameActivity = performance.now();
    let hadFrameActivity = false;
    session.own(() => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
    });

    function updateFingerVisibility(next: boolean[]) {
      const current = fingerVisibleUiRef.current;
      if (current.length === next.length && current.every((value, index) => value === next[index])) {
        return;
      }
      fingerVisibleUiRef.current = next;
      setFingerVisible(next);
    }

    function failSession(error: unknown) {
      if (signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      log("× " + message);
      session.close();
      cameraActiveChangeRef.current?.(false);
      setStatus("error");
      setStatusMsg(getArCameraErrorMessage(error));
    }

    async function start() {
      try {
        // ── 步骤0: 检查浏览器能力 ──
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error("浏览器不支持摄像头 API，请使用 Chrome 或 Safari");
        }
        if (!window.isSecureContext) {
          throw new Error("摄像头需要 localhost 或 HTTPS 环境，请使用 http://localhost:3000/ar-tryon 打开");
        }
        try {
          const permission = await navigator.permissions?.query?.({ name: "camera" as PermissionName });
          if (signal.aborted) return;
          if (permission?.state === "denied") {
            failSession(new DOMException("浏览器摄像头权限状态为 denied", "NotAllowedError"));
            return;
          }
        } catch {
          // Safari/部分浏览器不支持 camera permission query，继续走 getUserMedia。
        }
        if (signal.aborted) return;

        setStatus("loading");

        // ── 步骤1: 先请求摄像头权限 ──
        // 必须先于 MediaPipe CDN 加载请求，否则网络慢时会表现为“点了按钮但摄像头没反应”。
        setStatusMsg("请求摄像头权限…");
        log("1/7 请求摄像头权限...");

        // 优先获取高清标准比例画面；比例不一致时由展示层等比缩放并居中裁切。
        const stream = await requestArCameraStream(
          constraints => navigator.mediaDevices.getUserMedia(constraints), signal,
          (attempt, error) => log(`  第${attempt}次摄像头尝试（降低约束）: ${error instanceof Error ? error.message : String(error)}`),
          cameraDeviceId,
        );
        session.attachStream(stream, teardownToInit);
        setActiveCameraDeviceId(stream.getVideoTracks()[0]?.getSettings().deviceId ?? "");
        // 设备名在授权后读取；枚举失败仍继续使用已取得的摄像头。
        void navigator.mediaDevices.enumerateDevices?.().then(devices => {
          if (!signal.aborted) setCameraDevices(devices.filter(device => device.kind === "videoinput" && device.deviceId));
        }).catch(() => {});
        // 相机获取后才启动停帧保护；权限等待期间由可见性与会话取消负责清理。
        lastFrameActivity = performance.now();
        session.own(createBackgroundWatchdog({
          onStall: teardownToInit,
          lastActivity: () => lastFrameActivity,
        }));
        // 模型初始化期间只观察实际新视频帧；跟踪就绪后撤销此心跳，
        // 由跟踪结果接管，继续保护真正的推理或后台停摆。
        const stopStartupFrames = startArVideoFrameLoop(video, async () => {
          lastFrameActivity = performance.now();
        });
        session.own(stopStartupFrames);
        log("  摄像头获取成功 √");

        log("  等待视频就绪...");
        await session.waitForVideo("loadedmetadata", 1, 10000);
        if (signal.aborted) return;
        log("  视频就绪 " + video.videoWidth + "x" + video.videoHeight + " √");
        await video.play().catch((e) => {
          if (!signal.aborted) log("  ! video.play() 警告: " + (e instanceof Error ? e.message : String(e)));
        });
        // 额外等待一帧确保 video 真正开始播放
        await session.waitForVideo("canplay", 3, 2000, true);
        if (signal.aborted) return;
        log("  视频播放中 readyState=" + video.readyState + " √");

        // camera_utils.js 不再需要（改用原生 getUserMedia + RAF）
        // ── 步骤4: 摄像头成功后再加载 MediaPipe ──
        setStatusMsg("摄像头已启动，正在加载手部识别…");

        const scriptTimeout = 15000;
        function loadScript(src: string, name: string): Promise<void> {
          return new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = src;
            script.crossOrigin = "anonymous";
            function cleanup() {
              clearTimeout(timer);
              script.onload = null;
              script.onerror = null;
              signal.removeEventListener("abort", abort);
            }
            function fail(error: unknown) {
              cleanup();
              script.remove();
              reject(error);
            }
            function abort() {
              fail(signal.reason);
            }
            const timer = setTimeout(() => fail(new Error(name + " 加载超时（15s），请检查网络")), scriptTimeout);
            script.onload = () => {
              cleanup();
              log("  " + name + " 加载完成 √");
              resolve();
            };
            script.onerror = () => fail(new Error(name + " 加载失败，可能是网络问题"));
            signal.addEventListener("abort", abort, { once: true });
            document.head.appendChild(script);
          });
        }

        async function loadLegacyTracker() {
          if (HANDS_SAME_SDK_WORKER_ENABLED) {
            // ROI 重找仍沿用原版 Hands，按需预备其轻量入口。
            if (ROI_TRACKING_ENABLED && !window.Hands) await loadScript(resolveMediaPipeHandsAsset("hands.js"), "hands.js");
            if (signal.aborted) throw signal.reason;
            let tracker: ReturnType<typeof createArHandsWorkerTracker>;
            try {
              tracker = createArHandsWorkerTracker(() => loadMainThreadHands(true));
            } catch (error) {
              log("后台手部识别不可用，使用主线程：" + String(error));
              return loadMainThreadHands();
            }
            session.own(tracker.close);
            await tracker.setOptions({ maxNumHands: twoHandRef.current ? 2 : 1, modelComplexity: 1,
              minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
            await session.waitForTask(tracker.initialize(), scriptTimeout, "后台手部识别初始化超时（15s）");
            await session.waitForTask(tracker.warmup({ image: video }), scriptTimeout, "后台手部识别预备超时（15s）");
            if (signal.aborted) throw signal.reason;
            return tracker;
          }
          return loadMainThreadHands();
        }

        async function loadMainThreadHands(ownedByWorker = false) {
          if (!window.Hands) await loadScript(resolveMediaPipeHandsAsset("hands.js"), "hands.js");
          if (signal.aborted) throw signal.reason;
          if (!window.Hands) throw new Error("手部识别模块加载失败，请检查网络后重试。");
          setStatusMsg("初始化手部识别…");
          const tracker = new window.Hands({ locateFile: resolveMediaPipeHandsAsset });
          if (!ownedByWorker) session.own(() => tracker.close());
          tracker.setOptions({
            maxNumHands: twoHandRef.current ? 2 : 1,
            modelComplexity: 1,
            minDetectionConfidence: 0.5,
            minTrackingConfidence: 0.5,
          });
          try {
            await session.waitForTask(initializeMediaPipeHands(tracker), scriptTimeout, "手部识别初始化超时（15s），请检查网络后重试");
          } catch (error) {
            if (ownedByWorker) tracker.close();
            throw error;
          }
          return tracker;
        }

        function segFrameIdentity(frame: ArVideoFrame): ArSegFrameIdentity {
          const rect = video.getBoundingClientRect();
          return {
            sessionEpoch: trackingEpoch, sequence: frame.sequence, mediaTime: frame.mediaTime,
            capturedAt: frame.observedAt, sourceWidth: frame.width, sourceHeight: frame.height,
            layoutKey: `${Math.round(rect.width)}:${Math.round(rect.height)}:${frame.width}:${frame.height}`,
          };
        }

        let segWorkerReady = false;
        function completeCapturedSeg() {
            const pending = pendingSeg;
            const response = pending?.response;
            if (pending && response && !pending.targets &&
                performance.now() - pending.identity.capturedAt > WORKER_OVERLAY_MAX_AGE_MS) {
              clearSegRequest();
              return;
            }
            if (!pending || !response || !pending.targets) return;
            clearTimeout(pending.timer);
            pendingSeg = undefined;
            segEvidence = undefined;
            segInstancesRef.current = [];
            const rejection = !currentSegFrame ? "missing_current_frame" :
              getArSegEvidenceRejectionReason(response, currentSegFrame, {
              nowMs: performance.now(),
              ...(lastSegAcceptedSequence >= 0 ? { lastAcceptedSequence: lastSegAcceptedSequence } : {}),
            });
            if (traceFrame) window.dispatchEvent(new CustomEvent("jiaru:ar-seg-decision", { detail: {
              sequence: response.sequence, currentSequence: currentSegFrame?.sequence,
              sourceAgeMs: performance.now() - response.capturedAt, elapsedMs: response.elapsedMs,
              timings: response.timings,
              reason: rejection, instanceCount: response.instances.length, targetCount: pending.targets.length,
              sourceCrop: response.sourceCrop,
            } }));
            if (rejection || !currentSegFrame) {
              anonymousNailTrack = undefined;
              return;
            }
            lastSegAcceptedSequence = response.sequence;
            const assignments = assignArSegInstancesToFingers(pending.targets, response.instances, response)
              .filter(item => handStatesRef.current.get(item.bindingId)?.active);
            const paths = new Map<number, Path2D>();
            const maskRuns = new Map<number, ReturnType<typeof getArSegMaskRunRectangles>>();
            const pathInstances = assignments.length
              ? assignments.map(assignment => ({ index: assignment.instanceIndex, instance: assignment.instance }))
              : pending.targets.length === 0
                ? response.instances.map((instance, index) => ({ index, instance }))
                : [];
            for (const item of pathInstances) {
              const runs = getArSegMaskRunRectangles(item.instance.mask);
              if (!runs.length) continue;
              const path = new Path2D();
              if (SEG_CONTOUR_ENABLED && item.instance.contour?.length) traceArSegContour(path, item.instance.contour);
              else for (const run of runs) path.rect(run.x, run.y, run.width, run.height);
              paths.set(item.index, path);
              maskRuns.set(item.index, runs);
            }
            anonymousNailTrack = advanceArAnonymousNails(anonymousNailTrack, response, currentSegFrame, {
              nowMs: performance.now(), sourceTargetCount: pending.targets.length,
              paths,
            });
            segEvidence = { response, assignments, targets: pending.targets, paths, runs: maskRuns };
            if (traceFrame) window.dispatchEvent(new CustomEvent("jiaru:ar-seg-assignment", { detail: {
              sequence: response.sequence,
              assignments: assignments.map(({ bindingId, fingerId, instanceIndex, instance }) => {
                const target = pending.targets?.find(item => item.bindingId === bindingId && item.fingerId === fingerId);
                const maskRunsForInstance = maskRuns.get(instanceIndex) ?? [];
                let maskAreaPx = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                let centerXSum = 0, centerYSum = 0;
                for (const run of maskRunsForInstance) {
                  const area = run.width * run.height;
                  maskAreaPx += area;
                  centerXSum += (run.x + run.width / 2) * area;
                  centerYSum += (run.y + run.height / 2) * area;
                  minX = Math.min(minX, run.x); minY = Math.min(minY, run.y);
                  maxX = Math.max(maxX, run.x + run.width); maxY = Math.max(maxY, run.y + run.height);
                }
                const tip = target ? { x: target.tip.x * response.sourceWidth, y: target.tip.y * response.sourceHeight } : null;
                const base = target ? { x: target.base.x * response.sourceWidth, y: target.base.y * response.sourceHeight } : null;
                const anchor = tip && base ? {
                  x: tip.x - (tip.x - base.x) * 0.25,
                  y: tip.y - (tip.y - base.y) * 0.25,
                } : null;
                const maskCenter = maskAreaPx ? { x: centerXSum / maskAreaPx, y: centerYSum / maskAreaPx } : null;
                const distalLength = tip && base ? Math.hypot(tip.x - base.x, tip.y - base.y) : 0;
                return {
                  bindingId, fingerId, instanceIndex, score: instance.score,
                  instanceCenter: { x: instance.cx * response.sourceWidth, y: instance.cy * response.sourceHeight },
                  tip, base, expectedNailAnchor: anchor, distalLengthPx: distalLength,
                  maskAreaPx, maskCenter,
                  maskBounds: maskAreaPx ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : null,
                  maskAnchorDistanceRatio: maskCenter && anchor && distalLength > 0
                    ? Math.hypot(maskCenter.x - anchor.x, maskCenter.y - anchor.y) / distalLength : null,
                };
              }),
              pathCount: paths.size,
            } }));
            segInstancesRef.current = response.instances;
        }

        function ensureSegWorker() {
          if (segWorkerRef.current) return segWorkerRef.current;
          const worker = new Worker(new URL("../workers/ar-nail-seg.worker.ts", import.meta.url), { type: "module" });
          segWorkerReady = false;
          const warmupTimer = setTimeout(() => {
            if (segWorkerRef.current !== worker || segWorkerReady) return;
            worker.terminate();
            segWorkerRef.current = null;
          }, 15_000);
          session.own(() => clearTimeout(warmupTimer));
          worker.onmessage = (event: MessageEvent<ArSegKeyframeResponse | ArSegWorkerReady | ArSegWorkerBooted | ArSegWorkerRaw>) => {
            if (signal.aborted || segWorkerRef.current !== worker) return;
            if ("type" in event.data) {
              if (event.data.type === "raw") return;
              if (event.data.type === "booted") worker.postMessage({ type: "warmup" });
              else {
                clearTimeout(warmupTimer);
                segWorkerReady = event.data.available;
              }
              if (traceFrame) window.dispatchEvent(new CustomEvent("jiaru:ar-seg-ready", { detail: event.data }));
              return;
            }
            const pending = pendingSeg;
            const response = event.data;
            if (signal.aborted || segWorkerRef.current !== worker || !pending || response.id !== pending.id) return;
            if (!response.sourceCrop || !pending.sourceCrop ||
                response.sourceCrop.x !== pending.sourceCrop.x || response.sourceCrop.y !== pending.sourceCrop.y ||
                response.sourceCrop.width !== pending.sourceCrop.width ||
                response.sourceCrop.height !== pending.sourceCrop.height) return;
            if ((Object.keys(pending.identity) as (keyof ArSegFrameIdentity)[])
              .some(key => response[key] !== pending.identity[key])) return;
            pending.response = response;
            completeCapturedSeg();
            const latest = latestTrackedResult;
            if (SEG_FUSION_ENABLED && latest &&
                canRedrawArSegEvidence(segEvidence?.response, latest.identity, currentSegFrame, performance.now())) {
              try { applyResults(latest.res, latest.frame, latest.workerFrame, true); }
              catch { expireOverlay(); }
            }
          };
          worker.onerror = () => {
            if (segWorkerRef.current !== worker) return;
            clearTimeout(warmupTimer);
            segWorkerReady = false;
            clearSegRequest();
            worker.terminate();
            segWorkerRef.current = null;
            segEvidence = undefined;
            anonymousNailTrack = undefined;
            segInstancesRef.current = [];
          };
          segWorkerRef.current = worker;
          return worker;
        }

        function dispatchCapturedSeg() {
          const pending = pendingSeg;
          if (!pending || pending.sent || !pending.bitmap || !segWorkerReady) return;
          if (signal.aborted || pending.identity.sessionEpoch !== trackingEpoch ||
              performance.now() - pending.identity.capturedAt > WORKER_OVERLAY_MAX_AGE_MS) {
            clearSegRequest();
            return;
          }
          try {
            const worker = ensureSegWorker();
            const bitmap = pending.bitmap;
            const request: ArSegKeyframeRequest = {
              id: pending.id, ...pending.identity, sourceCrop: pending.sourceCrop, imageBitmap: bitmap,
            };
            worker.postMessage(request, [bitmap]);
            pending.bitmap = undefined;
            pending.sent = true;
          } catch {
            clearSegRequest();
          }
        }

        function captureSegKeyframe(source: CanvasImageSource, frame: ArVideoFrame) {
          if (!SEG_FUSION_ENABLED || typeof Worker !== "function") return;
          completeCapturedSeg();
          ensureSegWorker();
          if (!segWorkerReady || !shouldScheduleKeyframe(
            performance.now(), lastSegKeyframeAt, SEG_KEYFRAME_INTERVAL_MS, !!pendingSeg,
          )) return;
          lastSegKeyframeAt = performance.now();
          const fullCrop: ArSegSourceCrop = {
            x: 0, y: 0, width: frame.width, height: frame.height,
          };
          const priorHandAge = frame.observedAt - lastHandBboxAtRef.current;
          const sourceCrop = SEG_HAND_CROP_ENABLED && !twoHandRef.current &&
            priorHandAge >= 0 && priorHandAge <= 120
            ? getArSegHandCrop(lastHandBboxRef.current, frame.width, frame.height) ?? fullCrop
            : fullCrop;
          const pending: NonNullable<typeof pendingSeg> = {
            id: `seg-${trackingEpoch}-${frame.sequence}`, identity: segFrameIdentity(frame), sent: false,
          };
          pending.sourceCrop = sourceCrop;
          pendingSeg = pending;
          pending.timer = setTimeout(() => {
            if (pendingSeg !== pending) return;
            clearSegRequest();
            segWorkerRef.current?.terminate();
            segWorkerRef.current = null;
            segWorkerReady = false;
          }, 15_000);
          let copy: VideoFrame | undefined;
          try {
            if (typeof VideoFrame === "function" && source instanceof VideoFrame) copy = source.clone();
            const imageSource = copy ?? source;
            const bitmapPromise = sourceCrop.width === frame.width && sourceCrop.height === frame.height
              ? createImageBitmap(imageSource)
              : createImageBitmap(imageSource, sourceCrop.x, sourceCrop.y, sourceCrop.width, sourceCrop.height);
            void bitmapPromise.then(bitmap => {
              if (signal.aborted || pendingSeg !== pending) { bitmap.close(); return; }
              pending.bitmap = bitmap;
              dispatchCapturedSeg();
            }).catch(() => {
              if (pendingSeg === pending) clearSegRequest();
            }).finally(() => copy?.close());
          } catch {
            copy?.close();
            clearSegRequest();
          }
        }

        function currentSegClips(targets: ArSegFingerTarget[], frame: ArSegFrameIdentity) {
          const result = new Map<string, Map<number, SegRenderClip>>();
          const evidence = segEvidence;
          if (!evidence || !isArSegEvidenceCurrent(evidence.response, frame, { nowMs: performance.now() })) {
            segInstancesRef.current = [];
            return result;
          }
          const layout = calculateCoverVideoLayout(frame.sourceWidth, frame.sourceHeight,
            canvas?.width ?? 0, canvas?.height ?? 0);
          const projected = [];
          for (const assignment of evidence.assignments) {
            const target = targets.find(item => item.bindingId === assignment.bindingId && item.fingerId === assignment.fingerId);
            const source = evidence.targets.find(item => item.bindingId === assignment.bindingId && item.fingerId === assignment.fingerId);
            const path = evidence.paths.get(assignment.instanceIndex);
            if (!target || target.backFacing || !source || !path) continue;
            const projection = getArSegMaskProjection(source, target, frame);
            if (!projection) continue;
            const runs = evidence.runs.get(assignment.instanceIndex);
            if (!runs?.length) continue;
            const contour = SEG_CONTOUR_ENABLED && assignment.instance.contour?.length
              ? assignment.instance.contour : undefined;
            projected.push({ assignment, path, runs, projection, contour });
          }
          const conflicts = getArSegProjectionConflicts(projected);
          for (const [index, { assignment, path, runs, projection }] of projected.entries()) {
            if (conflicts.has(index)) continue;
            const clips = result.get(assignment.bindingId) ?? new Map<number, SegRenderClip>();
            clips.set(assignment.fingerId, { path,
              sourceRuns: runs, sourceSequence: evidence.response.sequence,
              transform: {
              a: projection.a * layout.scale, b: projection.b * layout.scale,
              c: projection.c * layout.scale, d: projection.d * layout.scale,
              e: projection.e * layout.scale + layout.offsetX,
              f: projection.f * layout.scale + layout.offsetY,
            } });
            result.set(assignment.bindingId, clips);
          }
          return result;
        }

        function applyResults(res: HandResults, frame: ArVideoFrame, workerFrame = true, repaint = false) {
          if (signal.aborted) return;
          if (traceFrame) allowArFrameTrace(frame.sequence, frame.mediaTime);
          const cached = latestTrackedResult;
          if (repaint && (!cached || cached.frame !== frame || cached.res !== res ||
              !canRedrawArSegEvidence(segEvidence?.response, cached.identity, currentSegFrame, performance.now()))) return;
          const activityNow = performance.now();
          if (activityNow - frame.observedAt >= WORKER_OVERLAY_MAX_AGE_MS) {
            expireOverlay();
            return;
          }
          // 后台期间定时器若被节流，看门狗 tick 可能迟于恢复；首帧恢复时
          // 活动间隔已超阈值同样立即停用，避免用陈旧会话继续贴图。
          if (hadFrameActivity && activityNow - lastFrameActivity > AR_BACKGROUND_STALL_MS) {
            teardownToInit();
            return;
          }
          hadFrameActivity = true;
          lastFrameActivity = activityNow;
          const cvs = cref.current;
          if (!cvs) return;
          const ctx = cvs.getContext("2d") as CanvasRenderingContext2D;
          if (!ctx) return;
          // canvas 内部尺寸与 video 元素的 CSS 显示尺寸对齐
          // (不是 video.videoWidth/videoHeight，因为 object-cover 会裁剪视频)
          const rect = video.getBoundingClientRect();
          const cw = Math.round(rect.width);
          const ch = Math.round(rect.height);
          if (cw > 0 && ch > 0 && (cvs.width !== cw || cvs.height !== ch)) {
            if (repaint) return;
            resetTrackingGeometry(Boolean(trackingLayout?.endsWith(`:${frame.width}:${frame.height}`)));
            cvs.width = cw;
            cvs.height = ch;
          }
          if (!workerFrame || workerOverlayPainted) ctx.clearRect(0, 0, cvs.width, cvs.height);
          workerOverlayPainted = false;

          // ── object-cover 坐标变换 ──
          // video 元素用 object-cover 显示，会裁剪视频以填充容器
          // landmarks 是基于原始视频帧的归一化坐标 [0,1]
          // 需要变换到 canvas 显示坐标
          const vw = frame?.width ?? video.videoWidth;
          const vh = frame?.height ?? video.videoHeight;
          if (vw <= 0 || vh <= 0 || cvs.width <= 0 || cvs.height <= 0) return;
          const { scale, offsetX, offsetY } = calculateCoverVideoLayout(
            vw,
            vh,
            cvs.width,
            cvs.height,
          );
          // 变换函数：归一化坐标 → canvas 像素坐标
          const tx2px = (nx: number) => nx * vw * scale + offsetX;
          const ty2py = (ny: number) => ny * vh * scale + offsetY;

          const layout = `${cvs.width}:${cvs.height}:${vw}:${vh}`;
          if (trackingLayout !== undefined && trackingLayout !== layout) {
            resetTrackingGeometry(trackingLayout.endsWith(`:${vw}:${vh}`));
          }
          trackingLayout = layout;
          const mediaTime = frame?.mediaTime ?? video.currentTime;
          if (!Number.isFinite(mediaTime) || (repaint ? mediaTime !== lastAcceptedMediaTime : mediaTime <= lastAcceptedMediaTime)) return;
          let identities: ReturnType<typeof identityTracker.update>;
          try {
            const hands = res.multiHandLandmarks ?? [];
            if (hands.length > (twoHandRef.current ? 2 : 1)) throw new Error("手数配置与结果不一致");
            identities = repaint && cached ? cached.identities : identityTracker.update({
              mediaTime,
              hands: hands.map((landmarks, index) => ({ landmarks, handedness: res.multiHandedness?.[index]?.label })),
            });
          } catch {
            resetTrackingGeometry();
            ctx.clearRect(0, 0, cvs.width, cvs.height);
            updateFingerVisibility(Array<boolean>(5).fill(false));
            return;
          }
          if (!repaint) {
            lastAcceptedMediaTime = mediaTime;
            lastSourceFrameAt = frame.observedAt;
            for (const bindingId of identities.retiredBindingIds) retireHandBinding(bindingId);
          }
          function prepareTrackedHand(h: number): PreparedHand | undefined {
            if (!cvs) return;
            const lmRaw = res.multiHandLandmarks![h];
            const rawHandedness = res.multiHandedness?.[h]?.label ?? null;
            // 变换 landmarks 到 canvas 坐标系
            const lm = lmRaw.map((p: { x: number; y: number; z: number }) => ({
              x: tx2px(p.x) / cvs.width,  // 重新归一化
              y: ty2py(p.y) / cvs.height,
              z: p.z,
            })) as Landmark[];

            // 全局朝向检测（4 传感器融合判定）；候选逐甲判断另用甲板朝向和像素证据。
            const palmZ = (lm[0].z + lm[5].z + lm[9].z + lm[17].z) / 4;
            const knuckleZ = (lm[2].z + lm[6].z + lm[10].z + lm[14].z + lm[18].z) / 5;
            const rawDepthDiff = palmZ - knuckleZ;
            const assignment = identities.assignments.find(item => item.detectionIndex === h);
            if (!assignment) return;
            let state = handStatesRef.current.get(assignment.bindingId);
            if (!state) {
              state = createArHandRenderState<NailLayerSlot, NailFitAdjustment>(assignment.bindingId);
              handStatesRef.current.set(assignment.bindingId, state);
              if (!initialCalibrationBoundRef.current && !assignment.ambiguous) {
                state.calibration = { scale: nailScaleRef.current, offset: nailOffsetRef.current, adjustments: nailAdjustmentsRef.current };
                initialCalibrationBoundRef.current = true;
              }
            }
            if (!calibrationBindingRef.current) {
              const adjustments = Array.from({ length: 5 }, (_, finger) => ({
                lengthScale: state!.calibration.scale, widthScale: state!.calibration.scale,
                rootOffset: state!.calibration.offset, sideOffset: 0, rotationOffset: 0,
                ...state!.calibration.adjustments?.[finger],
              }));
              // 首次绘制前补齐默认值，UI 回传同一校准时保持材质版本。
              state.calibration = { ...state.calibration, adjustments };
              calibrationBindingRef.current = state.bindingId;
              calibrationChangeRef.current?.({
                scale: state.calibration.scale, offset: state.calibration.offset, adjustments,
              });
            }
            if (!repaint) state.palmDepth = ema(
              state.palmDepth,
              rawDepthDiff,
              EMA_ALPHA_PALM
            );
            const smoothDepthDiff = state.palmDepth;

            // 朝向拓扑基于推理帧几何，必须使用 MediaPipe 原始 handedness。
            // handFlip 只修正镜像后的用户可见左右手标签，不能影响朝向。
            const decision = shouldRenderNails(lm, smoothDepthDiff, rawHandedness);
            const stableOrientation = repaint ? state.orientation : updateStableOrientation(state, decision.orientation);
            // M1 先验开启时：palm 不再整帧硬拒，改由逐指甲板朝向门控；
            // 仅掌部中心出画仍整帧停贴。flag off 保持历史行为。
            const dorsumNormal = GESTURE_PRIOR_ENABLED || SEG_FUSION_ENABLED
              ? computeHandDorsumNormal(lm, decision.orientation, smoothDepthDiff, { x: cvs.width, y: cvs.height, z: vw * scale })
              : null;
            const renderNails = GESTURE_PRIOR_ENABLED || SEG_FUSION_ENABLED
              ? true
              : (decision.render && stableOrientation !== "palm");
            let translation: ReturnType<typeof getCoherentPalmTranslation>;
            if (splitPalmMotion && !repaint) {
              if (frame && rawHandedness && renderNails &&
                decision.orientation === "dorsum" && stableOrientation === "dorsum") {
                const layout = `${cvs.width}:${cvs.height}:${vw}:${vh}`;
                const points = lm.map(point => ({ x: point.x * cvs.width, y: point.y * cvs.height }));
                const previous = state.previousPalmFrame;
                if (previous?.layout === layout &&
                  frame.mediaTime > previous.mediaTime && frame.mediaTime - previous.mediaTime <= 0.1) {
                  translation = getCoherentPalmTranslation(previous.points, points);
                }
                state.previousPalmFrame = { points, layout, mediaTime: frame.mediaTime };
              } else {
                state.previousPalmFrame = undefined;
              }
            }
            const pose = SEG_FUSION_ENABLED ? prepareArFingerPoseFrame(state, lm, currentSegFrame!,
              cvs.width, cvs.height, vw * scale, dorsumNormal, translation,
              { thumbFlexion: THUMB_FLEXION_ENABLED }) : undefined;
            return { lm, state, decision, stableOrientation, dorsumNormal, renderNails, translation, pose };
          }
          currentSegFrame = segFrameIdentity(frame);
          const preparedHands = repaint && cached ? cached.preparedHands : new Map<number, PreparedHand>();
          if (SEG_FUSION_ENABLED && !repaint) {
            for (const item of identities.assignments) {
              const prepared = prepareTrackedHand(item.detectionIndex);
              if (prepared) preparedHands.set(item.detectionIndex, prepared);
            }
          }
          if (!repaint && SEG_FUSION_ENABLED) latestTrackedResult = { res, frame, workerFrame, identity: currentSegFrame, identities, preparedHands };
          const segTargets = SEG_FUSION_ENABLED ? buildArSegFingerTargets(identities.assignments.map(item => ({
            bindingId: item.bindingId, landmarks: res.multiHandLandmarks![item.detectionIndex],
          })), { physicalDistalWidth: SEG_PHYSICAL_WIDTH_ENABLED }).map(target => {
            const hand = [...preparedHands.values()].find(item => item.state.bindingId === target.bindingId);
            const pose = hand?.pose;
            const sameSourcePose = !!pose && isArFingerPoseFrameCurrent(pose, target.bindingId, currentSegFrame!);
            const finger = sameSourcePose ? pose.fingers[target.fingerId] : undefined;
            const canvasHint = finger ? buildArSegForeshortenedHint(finger.joints, {
              x: cvs.width, y: cvs.height, z: vw * scale,
            }) : undefined;
            const foreshortened = canvasHint ? { ...canvasHint,
              distalLength: canvasHint.distalLength / scale, minimumLength: 4 / scale,
            } : undefined;
            return { ...target, ...(foreshortened ? { foreshortened } : {}),
              backFacing: sameSourcePose && isArFingerPoseBackFacing(finger) };
          }) : [];
          if (SEG_FUSION_ENABLED && typeof IMAGE_MOTION_ENABLED !== "undefined" && IMAGE_MOTION_ENABLED) {
            prepareMotionSource(currentSegFrame, segTargets);
          }
          if (!repaint && pendingSeg?.identity.sessionEpoch === trackingEpoch && pendingSeg.identity.sequence === frame.sequence &&
              pendingSeg.identity.mediaTime === frame.mediaTime) {
            pendingSeg.targets = segTargets;
            dispatchCapturedSeg();
            completeCapturedSeg();
          }
          const segClips = SEG_FUSION_ENABLED ? currentSegClips(segTargets, currentSegFrame) : undefined;
          materialPipelineRef.current?.visible.clear();
          deferredCpuMaterialRef.current?.visible.clear();
          layerRebuildBudgetRef.current = cpuMaterialBuiltFramesRef.current.has(frame)
            ? 0 : NAIL_LAYER_REBUILDS_PER_FRAME;
          const combinedVisibility = Array<boolean>(5).fill(false);

          if (res.multiHandLandmarks?.length) {
            emptyStreakRef.current = 0;
            const currentHandBox = bboxFromLandmarks(res.multiHandLandmarks[0]);
            if (currentHandBox) {
              lastHandBboxRef.current = currentHandBox;
              lastHandBboxAtRef.current = frame?.observedAt ?? performance.now();
            }
            // 只在数值变化时触发 React 更新，避免逐帧重渲染整棵页面树。
            if (handCntUiRef.current !== res.multiHandLandmarks.length) {
              handCntUiRef.current = res.multiHandLandmarks.length;
              setHandCnt(res.multiHandLandmarks.length);
            }
            for (let h = 0; h < res.multiHandLandmarks.length; h++) {
              const rawHandedness: "Left" | "Right" | null =
                res.multiHandedness?.[h]?.label ?? null;

              // 有效 handedness：根据 handFlip 开关决定是否反转
              // 前置摄像头镜像差异导致部分设备 handedness 与实际相反
              // 使用 ref 确保 onResults 闭包始终读取最新 flip 状态
              const effectiveHandedness: "Left" | "Right" | null = handFlipRef.current
                ? (rawHandedness === "Left" ? "Right" : rawHandedness === "Right" ? "Left" : null)
                : rawHandedness;

              // 同步左右手标识到 UI（使用有效 handedness；仅在变化时触发渲染）
              const nextHandLabel: "左手" | "右手" | null =
                effectiveHandedness === "Right" ? "右手" : effectiveHandedness === "Left" ? "左手" : null;
              const handBinding = identities.assignments.find(item => item.detectionIndex === h)?.bindingId;
              if ((handBinding === calibrationBindingRef.current || (!calibrationBindingRef.current && h === 0)) &&
                  handLabelUiRef.current !== nextHandLabel) {
                handLabelUiRef.current = nextHandLabel;
                setHandLabel(nextHandLabel);
              }

              const prepared = preparedHands.get(h) ?? (SEG_FUSION_ENABLED ? undefined : prepareTrackedHand(h));
              if (!prepared) continue;
              const { lm, state, decision, stableOrientation, dorsumNormal, renderNails, translation, pose } = prepared;
              if (traceFrame) {
                window.dispatchEvent(new CustomEvent("jiaru:ar-orientation", {
                  detail: { renderNails, stableOrientation, reason: decision.reason, frameSequence: frame?.sequence, translation },
                }));
              }

              // 默认路径保留整手门控；候选路径在 paintNails 中逐甲核验可见性与像素证据。
              const visibilityScores = state.visibility;
              if (renderNails) {
                const lightFrame = lightSampler?.read(video, cvs.width, cvs.height)
                  ?? readEnvLightFrame(video, cvs.width, cvs.height);
                const painted = paintNails(
                  ctx, state, lm, colRef.current, texRef.current,
                  modeRef.current, cvs.width, cvs.height, lightFrame,
                  vw * scale, dorsumNormal, visibilityScores, Boolean(workerFrame && preferLayerReadback), translation,
                  frame?.sequence, traceFrame,
                  segClips?.get(state.bindingId),
                  SEG_FUSION_ENABLED || decision.orientation === "palm" || stableOrientation === "palm" || decision.reason === "手部出画面",
                  frame, pose,
                );
                for (let finger = 0; finger < 5; finger++) combinedVisibility[finger] ||= painted[finger];
                workerOverlayPainted ||= painted.some(Boolean);
              } else {
                resetArHandRenderGeometry(state, true);
              }

              // 同步逐指可见性到 UI（从平滑值读取，阈值 0.5 判定显隐）
            }
            updateFingerVisibility(combinedVisibility);
          } else {
            emptyStreakRef.current += 1;
            if (handCntUiRef.current !== 0) {
              handCntUiRef.current = 0;
              setHandCnt(0);
            }
            if (orientationRef.current !== "none") {
              orientationRef.current = "none";
              setOrientation("none");
            }
            updateFingerVisibility([false, false, false, false, false]);
            if (SEG_FUSION_ENABLED && segEvidence && currentSegFrame && segEvidence.targets.length === 0) {
              const anonymousNowMs = performance.now();
              const renders = getArAnonymousNailRenders(segEvidence.response, currentSegFrame, {
                nowMs: anonymousNowMs, handCount: 0, sourceTargetCount: segEvidence.targets.length,
                availablePathCount: segEvidence.paths.size, mode: modeRef.current, colors: colRef.current,
                contourEnabled: SEG_CONTOUR_ENABLED,
              }, anonymousNailTrack);
              if (renders.length) {
                const layout = calculateCoverVideoLayout(vw, vh, cvs.width, cvs.height);
                for (const render of renders) {
                  workerOverlayPainted = paintArAnonymousNailPaths(
                    ctx, [render.path], render.color, composeArAnonymousNailTransform(render.sourceTransform, layout),
                  ) || workerOverlayPainted;
                }
              }
              if (traceFrame) window.dispatchEvent(new CustomEvent("jiaru:ar-anonymous-decision", { detail: {
                frameSequence: frame.sequence, evidenceSequence: segEvidence.response.sequence,
                sourceAgeMs: performance.now() - segEvidence.response.capturedAt,
                candidateCount: segEvidence.response.instances.length,
                nowMs: anonymousNowMs, currentFrame: currentSegFrame,
                pathIndices: [...segEvidence.paths.keys()],
                targets: anonymousNailTrack?.targets.map(({ id, instanceIndex, track, bounds }) => ({
                  id, instanceIndex, bounds, previousSequence: track.previous?.sequence,
                })),
                submitted: renders.map(({ id, instanceIndex }) => ({ id, instanceIndex })),
              } }));
            }
          }
          clearTimeout(overlayTimer);
          if (workerOverlayPainted) {
            const deadline = Math.min(frame.observedAt + WORKER_OVERLAY_MAX_AGE_MS,
              SEG_FUSION_ENABLED && segEvidence ? segEvidence.response.capturedAt + WORKER_OVERLAY_MAX_AGE_MS : Infinity);
            const remainingMs = deadline - performance.now();
            // A synchronous material build or diagnostic callback may cross the deadline.
            // Clear before returning to the browser rather than presenting one expired frame.
            if (remainingMs <= 0) expireOverlay();
            else overlayTimer = setTimeout(expireOverlay, remainingMs);
          } else if (performance.now() - frame.observedAt >= WORKER_OVERLAY_MAX_AGE_MS) {
            // 逐指检查可能在完成一指前退出，仍须清掉已经提交的部分笔画。
            expireOverlay();
          }
          if (repaint && traceFrame) window.dispatchEvent(new CustomEvent("jiaru:ar-seg-redraw", { detail: {
            frameSequence: frame.sequence, evidenceSequence: segEvidence?.response.sequence,
            trackingAgeMs: performance.now() - frame.observedAt,
            evidenceAgeMs: segEvidence ? performance.now() - segEvidence.response.capturedAt : undefined,
            painted: workerOverlayPainted,
          } }));
        }

        let consecutiveErrors = 0;
        function onTrackingError() {
          if (signal.aborted) return;
          consecutiveErrors += 1;
          if (consecutiveErrors === 30) {
            log("× 连续 30 帧推理失败，手部识别暂时不可用");
            setRecognitionFailed(true);
          }
        }

        async function startLegacyTracking() {
          const tracker = await loadLegacyTracker();
          if (signal.aborted) return;
          // 独立开启环境光候选，Hands 跟踪与原同步采样回退保持原路径。
          if (HANDS_LIGHT_WORKER_ENABLED && !lightSampler) {
            try {
              const sampler = createArLightSampler();
              lightSampler = sampler;
              session.own(sampler.close);
            } catch (error) {
              if (traceFrame) log("环境光 Worker 初始化失败：" + String(error));
            }
          }
          trackerRef.current = tracker;
          session.own(() => { trackerRef.current = null; });
          const preview = createArPreviewActivity(video, {
            onSuspend() {
              resetTrackingGeometry();
              emptyStreakRef.current = 0;
              lastHandBboxRef.current = null;
              lastHandBboxAtRef.current = Number.NEGATIVE_INFINITY;
              segInstancesRef.current = [];
              if (canvas) canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
              updateFingerVisibility([false, false, false, false, false]);
            },
            onResume() {
              if (performance.now() - lastFrameActivity > AR_BACKGROUND_STALL_MS) {
                teardownToInit();
                return;
              }
              hadFrameActivity = false;
              lastFrameActivity = performance.now();
            },
            onIdleFrame() {
              const now = performance.now();
              if (now - lastFrameActivity > AR_BACKGROUND_STALL_MS) teardownToInit();
              else lastFrameActivity = now;
            },
          });
          session.own(preview.close);
          startHandsMaterialPipeline();
          let activePreviewTicket: ArPreviewTicket | undefined;
          let activeLegacyFrame: ArVideoFrame | undefined;
          let legacySequence = 0;
          let legacyConfiguring = false;
          let legacyRevision = 0;
          let legacyTrackingTask: Promise<void> | undefined;
          let desiredMaxHands: 1 | 2 = twoHandRef.current ? 2 : 1;
          let legacyResultFailed = false;
          const deferredPrimaryResult: { current: HandResults | undefined } = { current: undefined };
          let roiRecoverySourceCanvas: HTMLCanvasElement | null = null;
          let activeHandRecoveryCapture: { request: RoiRequestSnapshot; result: HandResults | null } | null = null;
          function presentLegacyResult(result: HandResults, frame: ArVideoFrame) {
            try {
              applyResults(result, frame, false);
            } catch (error) {
              // SDK 回调内收敛绘制异常，让 send 正常完成并继续处理后续新帧。
              legacyResultFailed = true;
              if (traceFrame && consecutiveErrors === 0) log("Hands 结果绘制失败：" + String(error));
              onTrackingError();
              expireOverlay();
            }
          }
          session.own(bindMediaPipeHandsResults(tracker, result => {
            if (!legacyConfiguring && activeLegacyFrame && preview.isCurrent(activePreviewTicket)) {
              if (ROI_TRACKING_ENABLED && twoHandRef.current) deferredPrimaryResult.current = result;
              else presentLegacyResult(result, activeLegacyFrame);
            }
          }));
          configureHandCountRef.current = async maxHands => {
            desiredMaxHands = maxHands;
            if (legacyConfiguring) return;
            legacyConfiguring = true;
            legacyRevision++;
            activePreviewTicket = undefined;
            activeLegacyFrame = undefined;
            clearTimeout(overlayTimer);
            expireOverlay();
            resetTrackingGeometry();
            const stopConfigurationFrames = startArVideoFrameLoop(video, async frame => {
              if (!signal.aborted) {
                hadFrameActivity = true;
                lastFrameActivity = frame.observedAt;
              }
            });
            session.own(stopConfigurationFrames);
            try {
              await legacyTrackingTask;
              let configured: 1 | 2;
              do {
                configured = desiredMaxHands;
                if (signal.aborted) return;
                await tracker.setOptions({ maxNumHands: configured, modelComplexity: 1,
                  minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
              } while (configured !== desiredMaxHands);
              hadFrameActivity = false;
              lastFrameActivity = performance.now();
            } catch (error) {
              if (!signal.aborted) failSession(error);
            } finally {
              stopConfigurationFrames();
              legacyConfiguring = false;
            }
          };

          // M2 ROI 丢手兜底：主跟踪连续丢手时，用上一帧包围盒裁剪窗复跑 Hands，
          // 恢复关键点映射回全帧并经漂移守卫后喂入同一 applyResults。
          async function sendRoiFallback() {
            const bootstrap = lastHandBboxRef.current == null;
            const freshInstances = currentSegFrame && segEvidence && isArSegEvidenceCurrent(
              segEvidence.response, currentSegFrame, { nowMs: performance.now() },
            ) ? segEvidence.response.instances : [];
            const box = lastHandBboxRef.current ?? segBootstrapBox(freshInstances);
            if (!box || !window.Hands) return;
            const vw = video.videoWidth, vh = video.videoHeight;
            const crop = expandRoi(box, vw, vh, bootstrap ? 2.2 : 1.35);
            if (!crop) return;
            if (!roiTrackerRef.current) {
              const rt = new window.Hands({ locateFile: resolveMediaPipeHandsAsset });
              session.own(() => rt.close());
              rt.setOptions({ maxNumHands: 1, modelComplexity: 1, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
              session.own(bindMediaPipeHandsResults(rt, r => {
                if (!preview.isCurrent(activePreviewTicket)) return;
                const request = activeRoiRequest;
                if (!request || request.epoch !== trackingEpoch || !isRoiRequestCurrent(request, activeRoiRequest, performance.now()) ||
                    request.sourceWidth !== video.videoWidth || request.sourceHeight !== video.videoHeight ||
                    !r.multiHandLandmarks?.length) return;
                const remapped = r.multiHandLandmarks.map(hand => remapLandmarks(hand, request.crop, request.sourceWidth, request.sourceHeight));
                if (!roiSanity(remapped[0], request.box)) return;
                if (activeHandRecoveryCapture?.request === request) {
                  activeHandRecoveryCapture.result = {
                    multiHandLandmarks: [remapped[0]],
                    multiHandedness: r.multiHandedness?.slice(0, 1),
                  };
                  return;
                }
                presentLegacyResult({ multiHandLandmarks: remapped, multiHandedness: r.multiHandedness }, {
                  sequence: ++legacySequence, mediaTime: request.mediaTime, observedAt: request.capturedAt,
                  width: request.sourceWidth, height: request.sourceHeight,
                });
              }));
              roiTrackerRef.current = rt;
            }
            // 计时与源帧信息先冻结，画布准备和像素采集耗时一并计入请求年龄。
            const request = createRoiRequestSnapshot({ box, crop, sourceWidth: vw, sourceHeight: vh,
              mediaTime: video.currentTime, capturedAt: performance.now(), epoch: trackingEpoch });
            if (!request) return;
            let canvas = roiCanvasRef.current;
            if (!canvas) { canvas = document.createElement("canvas"); roiCanvasRef.current = canvas; }
            canvas.width = Math.max(8, Math.round(crop.sw));
            canvas.height = Math.max(8, Math.round(crop.sh));
            const ctx = canvas.getContext("2d");
            if (!ctx) return;
            activeRoiRequest = request;
            try {
              ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, canvas.width, canvas.height);
              await roiTrackerRef.current.send({ image: canvas as unknown as HTMLVideoElement });
            } catch { /* ROI 兜底失败保留主路径空态 */ }
            finally { if (activeRoiRequest === request) activeRoiRequest = null; }
          }

          /** Recover one missing hand from the exact immutable frame used by the primary tracker. */
          async function recoverMissingHand(source: HTMLCanvasElement, frame: ArVideoFrame, box: RoiBox): Promise<HandResults | null> {
            if (!window.Hands || source.width !== frame.width || source.height !== frame.height ||
                !preview.isCurrent(activePreviewTicket)) return null;
            const crop = expandRoi(box, frame.width, frame.height, 1.35);
            if (!crop) return null;
            if (!roiTrackerRef.current) {
              const rt = new window.Hands({ locateFile: resolveMediaPipeHandsAsset });
              session.own(() => rt.close());
              rt.setOptions({ maxNumHands: 1, modelComplexity: 1, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
              session.own(bindMediaPipeHandsResults(rt, r => {
                if (!preview.isCurrent(activePreviewTicket)) return;
                const request = activeRoiRequest;
                if (!request || request.epoch !== trackingEpoch ||
                    !isRoiRequestCurrent(request, activeRoiRequest, performance.now()) ||
                    request.sourceWidth !== video.videoWidth || request.sourceHeight !== video.videoHeight ||
                    !r.multiHandLandmarks?.length) return;
                const remapped = remapLandmarks(r.multiHandLandmarks[0], request.crop, request.sourceWidth, request.sourceHeight);
                if (!remapped.length || !roiSanity(remapped, request.box)) return;
                if (activeHandRecoveryCapture?.request === request) {
                  activeHandRecoveryCapture.result = {
                    multiHandLandmarks: [remapped],
                    multiHandedness: r.multiHandedness?.slice(0, 1),
                  };
                } else {
                  presentLegacyResult({ multiHandLandmarks: [remapped], multiHandedness: r.multiHandedness?.slice(0, 1) }, {
                    sequence: ++legacySequence, mediaTime: request.mediaTime, observedAt: request.capturedAt,
                    width: request.sourceWidth, height: request.sourceHeight,
                  });
                }
              }));
              roiTrackerRef.current = rt;
            }
            const request = createRoiRequestSnapshot({ box, crop, sourceWidth: frame.width, sourceHeight: frame.height,
              mediaTime: frame.mediaTime, capturedAt: frame.observedAt, epoch: trackingEpoch });
            if (!request) return null;
            let canvas = roiCanvasRef.current;
            if (!canvas) { canvas = document.createElement("canvas"); roiCanvasRef.current = canvas; }
            canvas.width = Math.max(8, Math.round(crop.sw));
            canvas.height = Math.max(8, Math.round(crop.sh));
            const ctx = canvas.getContext("2d");
            if (!ctx) return null;
            activeRoiRequest = request;
            activeHandRecoveryCapture = { request, result: null };
            try {
              ctx.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, canvas.width, canvas.height);
              await roiTrackerRef.current.send({ image: canvas as unknown as HTMLVideoElement });
              return activeHandRecoveryCapture?.request === request ? activeHandRecoveryCapture.result : null;
            } catch {
              return null;
            } finally {
              if (activeRoiRequest === request) activeRoiRequest = null;
              if (activeHandRecoveryCapture?.request === request) activeHandRecoveryCapture = null;
            }
          }

          const prepareNativeInput = createArHandsFrameInput();

          async function sendFrame(capturedFrame?: VideoFrame, sourceFrame?: ArVideoFrame) {
            if (signal.aborted || legacyConfiguring) return;
            const ticket = preview.begin(capturedFrame?.timestamp);
            if (!ticket) return;
            activePreviewTicket = ticket;
            const revision = legacyRevision;
            const frame: ArVideoFrame = sourceFrame
              ? { sequence: ++legacySequence, mediaTime: sourceFrame.mediaTime, observedAt: sourceFrame.observedAt,
                  width: sourceFrame.width, height: sourceFrame.height }
              : { sequence: ++legacySequence, mediaTime: video.currentTime,
                  observedAt: performance.now(), width: video.videoWidth, height: video.videoHeight };
            activeLegacyFrame = frame;
            deferredPrimaryResult.current = undefined;
            legacyResultFailed = false;
            let inputBitmap: ImageBitmap | undefined;
            try {
              let input: HTMLVideoElement | HTMLCanvasElement | ImageBitmap | VideoFrame = video;
              if (capturedFrame) {
                const nativeInput = prepareNativeInput(capturedFrame);
                if (nativeInput) input = nativeInput;
                else {
                  inputBitmap = await createImageBitmap(capturedFrame);
                  if (signal.aborted || legacyConfiguring || revision !== legacyRevision || !preview.isCurrent(ticket)) return;
                  input = inputBitmap;
                }
              }
              let snapshot: HTMLCanvasElement | undefined;
              const needsRecoverySnapshot = ROI_TRACKING_ENABLED && twoHandRef.current;
              const needsSegSnapshot = SEG_FUSION_ENABLED && shouldScheduleKeyframe(
                performance.now(), lastSegKeyframeAt, SEG_KEYFRAME_INTERVAL_MS, !!pendingSeg,
              );
              if (needsRecoverySnapshot || needsSegSnapshot) {
                snapshot = (needsRecoverySnapshot ? roiRecoverySourceCanvas : null) ?? document.createElement("canvas");
                if (needsRecoverySnapshot) roiRecoverySourceCanvas = snapshot;
                snapshot.width = frame.width;
                snapshot.height = frame.height;
                const context = snapshot.getContext("2d");
                if (context) {
                  // 跟踪、分割和双手重找共享本次源图；写入尺寸会清空画布，只初始化一次。
                  context.drawImage(input, 0, 0);
                  input = snapshot;
                  if (needsSegSnapshot) captureSegKeyframe(snapshot, frame);
                } else {
                  snapshot = undefined;
                }
              }
              if (typeof IMAGE_MOTION_ENABLED !== "undefined" && IMAGE_MOTION_ENABLED) {
                captureMotionSource(input, frame, needsSegSnapshot);
              }
              legacyTrackingTask = tracker.send({ image: input as HTMLVideoElement });
              // 先送本帧跟踪，再重建上一帧排队的一指材质；结果绘制共享该帧预算。
              if (HANDS_MATERIAL_WORKER_ENABLED) rebuildHandsFallbackMaterial(frame);
              await legacyTrackingTask;
              if (legacyConfiguring || revision !== legacyRevision || !preview.isCurrent(ticket)) return;
              if (!legacyResultFailed) consecutiveErrors = 0;
              const primary = deferredPrimaryResult.current as HandResults | undefined;
              if (ROI_TRACKING_ENABLED && twoHandRef.current && primary) {
                deferredPrimaryResult.current = undefined;
                const primaryHands = (primary.multiHandLandmarks ?? []).map((landmarks, index) => ({
                  landmarks,
                  handedness: primary.multiHandedness?.[index]?.label,
                }));
                let combined = primary;
                let recoveryTarget: ReturnType<typeof handRecoverySelector.update>["target"] = null;
                try {
                  recoveryTarget = handRecoverySelector.update({ mediaTime: frame.mediaTime,
                    hands: primaryHands, layoutVersion: `${frame.width}:${frame.height}` }).target;
                } catch {
                  handRecoverySelector.reset();
                }
                if (recoveryTarget && snapshot) {
                  const recovered = await recoverMissingHand(snapshot, frame, recoveryTarget.box);
                  if (legacyConfiguring || revision !== legacyRevision || !preview.isCurrent(ticket)) return;
                  const recoveredLandmarks = recovered?.multiHandLandmarks?.[0];
                  if (recoveredLandmarks) {
                    const recoveredLabel = recovered.multiHandedness?.[0]?.label;
                    const accepted = mergeArHandRecovery(primaryHands, {
                      landmarks: recoveredLandmarks,
                      handedness: recoveredLabel,
                    }, recoveryTarget.box);
                    if (accepted) {
                      const label = accepted.handedness?.toLowerCase() === "left" ? "Left"
                        : accepted.handedness?.toLowerCase() === "right" ? "Right" : null;
                      combined = {
                        ...primary,
                        multiHandLandmarks: [...(primary.multiHandLandmarks ?? []), accepted.landmarks.map(point => ({
                          x: point.x, y: point.y, z: point.z ?? 0,
                        }))],
                        multiHandedness: [...(primary.multiHandedness ?? []), { label, score: 0 }],
                      };
                    }
                  }
                }
                presentLegacyResult(combined, frame);
                if (!recoveryTarget && primaryHands.length === 0 &&
                    (lastHandBboxRef.current || segInstancesRef.current.length)) await sendRoiFallback();
              } else if (ROI_TRACKING_ENABLED && emptyStreakRef.current >= 3 && (lastHandBboxRef.current || segInstancesRef.current.length)) {
                await sendRoiFallback();
              }
            } catch {
              if (preview.isCurrent(ticket)) onTrackingError();
            } finally {
              inputBitmap?.close();
              activePreviewTicket = undefined;
              activeLegacyFrame = undefined;
              legacyTrackingTask = undefined;
            }
          }
          stopStartupFrames();
          const startVideoFallback = () => {
            if (HANDS_FRESH_VIDEO_ENABLED) {
              return startArHandsVideoLoop(video, sendFrame, INFERENCE_INTERVAL_MS, onTrackingError, preview.canBegin);
            }
            if (probeParameters?.get("arScheduler") === "video-frame") {
              return startArVideoFrameLoop(video, () => sendFrame());
            }
            let lastInferenceAt = Number.NEGATIVE_INFINITY;
            async function loop(timestamp: number) {
              if (signal.aborted) return;
              if (video.readyState >= 2 && timestamp - lastInferenceAt >= INFERENCE_INTERVAL_MS) {
                lastInferenceAt = timestamp;
                await sendFrame();
              }
              if (!signal.aborted) rafLoop = requestAnimationFrame(loop);
            }
            let rafLoop = requestAnimationFrame(loop);
            return () => cancelAnimationFrame(rafLoop);
          };
          const videoTrack = stream.getVideoTracks()[0];
          if (HANDS_NATIVE_TRACK_ENABLED && videoTrack) session.own(startArHandsTrackLoop(
            videoTrack, sourceFrame => sendFrame(sourceFrame.image, sourceFrame), startVideoFallback,
          ));
          else session.own(startVideoFallback());
        }

        let workerTracker: ReturnType<typeof createArWorkerTracker> | undefined;
        if (useWorkerTracking && typeof VideoFrame === "function" && typeof Worker === "function") {
          try {
            workerTracker = createArWorkerTracker();
            session.own(workerTracker.close);
            await workerTracker.initialize({ maxHands: twoHandRef.current ? 2 : 1 });
          } catch (error) {
            workerTracker?.close();
            workerTracker = undefined;
            if (!signal.aborted) log("Worker 初始化失败，切换 Hands：" + String(error));
          }
        }
        if (signal.aborted) return;

        if (workerTracker) {
          const tracker = workerTracker;
          deferredCpuMaterialRef.current = {
            epoch: 0, visible: new Set(), jobs: new Map(),
          };
          if (useWorkerCandidate) {
            materialFallbackRef.current = false;
            try {
              materialPipelineRef.current = {
                jobs: createArMaterialJobs(materialPainter.getGrainData, {
                  maxQueuedJobs: process.env.NEXT_PUBLIC_AR_MATERIAL_BURST === "1" ? 10 : 0,
                }),
                epoch: 0, visible: new Set(),
              };
            } catch (error) {
              materialFallbackRef.current = true;
              console.warn("[AR] 材质 Worker 初始化失败，使用主线程", error);
            }
          }
          if (useWorkerCandidate || probeParameters?.get("arLighting") === "worker") {
            try {
              lightSampler = createArLightSampler();
              session.own(lightSampler.close);
            } catch (error) {
              if (traceFrame) log("环境光 Worker 初始化失败：" + String(error));
            }
          }
          let captureSource: "track" | "video-frame" = "video-frame";
          let workerActive = true;
          let workerErrors = 0;
          let previewVisible = true;
          let previewEpoch = 0;
          let previewResumedAt = -Infinity;
          let configuringTracker = false;
          let configurationRevision = 0;
          let desiredWorkerMaxHands: 1 | 2 = twoHandRef.current ? 2 : 1;
          let previewObserver: IntersectionObserver | undefined;
          session.own(() => clearTimeout(overlayTimer));
          session.own(() => previewObserver?.disconnect());
          configureHandCountRef.current = async maxHands => {
            desiredWorkerMaxHands = maxHands;
            if (signal.aborted || !workerActive || configuringTracker) return;
            configuringTracker = true;
            configurationRevision++;
            previewEpoch++;
            clearTimeout(overlayTimer);
            expireOverlay();
            resetTrackingGeometry();
            const stopConfigurationFrames = startArVideoFrameLoop(video, async frame => {
              if (!signal.aborted) {
                hadFrameActivity = true;
                lastFrameActivity = frame.observedAt;
              }
            });
            session.own(stopConfigurationFrames);
            try {
              let configured: 1 | 2;
              do {
                configured = desiredWorkerMaxHands;
                await tracker.configure({ maxHands: configured });
              } while (!signal.aborted && configured !== desiredWorkerMaxHands);
              previewResumedAt = performance.now();
              hadFrameActivity = false;
              lastFrameActivity = previewResumedAt;
            } catch (error) {
              if (!signal.aborted) onWorkerError(error);
            } finally {
              stopConfigurationFrames();
              configuringTracker = false;
            }
          };

          function onWorkerError(error: unknown) {
            if (signal.aborted || !workerActive) return;
            workerErrors += 1;
            if (!tracker.closed && workerErrors < 3) return;
            workerActive = false;
            previewObserver?.disconnect();
            previewVisible = true;
            stopWorkerFrames();
            tracker.close();
            lightSampler?.close();
            lightSampler = undefined;
            closeMaterialPipeline();
            clearTimeout(overlayTimer);
            expireOverlay();
            resetTrackingGeometry();
            orientationRef.current = "none";
            setOrientation("none");
            consecutiveErrors = 0;
            log("Worker 取帧或推理失败，切换 Hands：" + String(error));
            void startLegacyTracking().catch(failSession);
          }

          log("Worker 跟踪器就绪");
          async function trackFrame(frame: ArCapturedFrame) {
            if (signal.aborted || !workerActive || configuringTracker || !previewVisible || frame.observedAt < previewResumedAt) return;
            const epoch = previewEpoch;
            const configuration = configurationRevision;
            let result: Awaited<ReturnType<typeof tracker.track>>;
            try {
              if (typeof IMAGE_MOTION_ENABLED !== "undefined" && IMAGE_MOTION_ENABLED) {
                const captureSourceCandidate = SEG_FUSION_ENABLED && shouldScheduleKeyframe(
                  performance.now(), lastSegKeyframeAt, SEG_KEYFRAME_INTERVAL_MS, !!pendingSeg,
                );
                captureMotionSource(frame.image, frame, captureSourceCandidate);
              }
              captureSegKeyframe(frame.image, frame);
              const tracking = tracker.track(frame);
              // 先提交唯一在途的跟踪帧，再让上一帧所需的 CPU 材质与推理重叠。
              // 按指轮转，每次最多执行一项，避免低序号手指持续占用重建机会。
              try {
                const deferredCpuMaterial = deferredCpuMaterialRef.current;
                if (!signal.aborted && workerActive && !tracker.closed && materialFallbackRef.current && deferredCpuMaterial &&
                    !cpuMaterialBuiltFramesRef.current.has(frame)) {
                  for (const [fingerKey, job] of deferredCpuMaterial.jobs) {
                    deferredCpuMaterial.jobs.delete(fingerKey);
                    if (!job.isCurrent()) continue;
                    cpuMaterialBuiltFramesRef.current.add(frame);
                    job.run(frame.sequence);
                    break;
                  }
                }
              } catch (error) {
                // 材质失败单独记录，已提交的跟踪结果仍须等待和处理。
                console.warn("[AR] CPU 材质重建失败", error);
              }
              result = await tracking;
            } catch (error) {
              if (configuration !== configurationRevision || configuringTracker) return;
              onWorkerError(error);
              return;
            }
            if (signal.aborted || !workerActive || !previewVisible || epoch !== previewEpoch) return;
            workerErrors = 0;
            const present = () => {
              if (signal.aborted || !workerActive || !previewVisible || epoch !== previewEpoch) return;
              try {
                const deadline = frame.observedAt + WORKER_OVERLAY_MAX_AGE_MS;
                const fresh = performance.now() < deadline;
                if (fresh) {
                  // 将 Tasks 左右手标签转换为渲染器沿用的 Hands 约定。
                  const labels = result.handedness.map(label => ({
                    label: label === "Left" ? "Right" as const : label === "Right" ? "Left" as const : null,
                    score: 0,
                  }));
                  applyResults({
                    multiHandLandmarks: result.landmarks,
                    multiHandedness: labels,
                  }, frame);
                } else {
                  expireOverlay();
                }
                consecutiveErrors = 0;
                if (traceFrame) {
                  window.dispatchEvent(new CustomEvent("jiaru:ar-tracked-frame", {
                    detail: { sequence: result.sequence, computeMs: result.computeMs, ageMs: performance.now() - frame.observedAt, fresh, captureSource },
                  }));
                }
              } catch (error) {
                if (traceFrame && consecutiveErrors === 0) log("Worker 结果绘制失败：" + String(error));
                onTrackingError();
              }
            };
            // 正常材质与纯色先提交下一跟踪帧；CPU 回退沿用原有绘制和重建顺序。
            if (useWorkerCandidate && (modeRef.current === "color" || !materialFallbackRef.current)) return present;
            present();
          }
          // 完全离屏时省去帧快照、推理及材质更新；回到预览后只接收新的姿态。
          // 仍由实际视频帧维持活动心跳，切后台停帧时保留原有停用保护。
          if (useWorkerCandidate && probeParameters?.get("arCapture") !== "track" &&
              typeof IntersectionObserver === "function") {
            previewObserver = new IntersectionObserver(entries => {
              for (const entry of entries) {
                if (signal.aborted || !workerActive) return;
                if (entry.target !== video || entry.isIntersecting === previewVisible) continue;
                previewVisible = entry.isIntersecting;
                previewEpoch++;
                if (!previewVisible) {
                  clearTimeout(overlayTimer);
                  expireOverlay();
                  resetTrackingGeometry();
                } else {
                  hadFrameActivity = false;
                  previewResumedAt = performance.now();
                  lastFrameActivity = previewResumedAt;
                }
              }
            });
            previewObserver.observe(video);
          }
          const videoTrack = stream.getVideoTracks()[0];
          stopStartupFrames();
          const stopRawFrames = probeParameters?.get("arCapture") === "track" && videoTrack
            ? startArTrackFrameLoop(videoTrack, trackFrame, onWorkerError, traceFrame ? traceArFrameTimeline : undefined)
            : undefined;
          if (stopRawFrames) captureSource = "track";
          const stopWorkerFrames = stopRawFrames ?? startCapturedArVideoFrameLoop(video, trackFrame, onWorkerError, () => {
            if (previewVisible) return true;
            lastFrameActivity = performance.now();
            return false;
          }, traceFrame ? traceArFrameTimeline : undefined);
          session.own(stopWorkerFrames);
        } else {
          await startLegacyTracking();
          if (signal.aborted) return;
        }

        // ── 步骤7: 就绪 ──
        setStatus("ready");
        setStatusMsg("就绪");
        log("系统就绪 √");
        cameraActiveChangeRef.current?.(true);
      } catch (err) {
        failSession(err);
      }
    }

    start();
    return () => {
      session.close();
      teardownRef.current = null;
      cameraActiveChangeRef.current?.(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userStarted, cameraDeviceId]);

  const orientationPresentation = getHandOrientationPresentation(orientation);

  return (
    <div
      className="relative mx-auto w-full overflow-hidden rounded-[24px] bg-black shadow-[var(--neu-out-md)]"
      style={{ aspectRatio: frameAspectRatio }}
    >
      <video
        ref={vref}
        playsInline
        muted
        className="absolute inset-0 h-full w-full object-cover object-center"
        style={{
          objectPosition: "50% 50%",
          transform: "scaleX(-1)",
          transformOrigin: "50% 50%",
        }}
      />
      <canvas
        ref={cref}
        aria-label="甲面贴合校准：拖动根部、甲尖或侧边圆点；也可使用右侧校准滑杆"
        className={`absolute inset-0 w-full h-full ${showFitGuides && onFitChange ? "cursor-crosshair" : "pointer-events-none"}`}
        style={{ transform: "scaleX(-1)", transformOrigin: "50% 50%", touchAction: showFitGuides && onFitChange ? "none" : "auto" }}
        onPointerDown={event => {
          const guide = fitGuideRef.current;
          if (!showFitGuides || !onFitChange || !guide || guide.finger !== activeFinger
            || performance.now() - guide.time > 250 || event.button !== 0 || fitDragRef.current) return;
          const canvas = event.currentTarget, bounds = canvas.getBoundingClientRect();
          const p = mirroredCanvasPoint(event.clientX, event.clientY, bounds, canvas.width, canvas.height);
          const ranked = (Object.entries(fitHandlePoints(guide.rendered)) as [FitHandle, { x: number; y: number }][])
            .map(([handle, q]) => ({ handle, distance: Math.hypot((p.x - q.x) * bounds.width / canvas.width,
              (p.y - q.y) * bounds.height / canvas.height) })).sort((a, b) => a.distance - b.distance);
          if (ranked[0].distance > 24) return;
          fitDragRef.current = { pointer: event.pointerId, x: p.x, y: p.y, handle: ranked[0].handle, guide };
          canvas.setPointerCapture(event.pointerId);
          event.preventDefault();
        }}
        onPointerMove={event => {
          const drag = fitDragRef.current;
          if (!drag || drag.pointer !== event.pointerId) return;
          if (!showFitGuides || drag.guide.finger !== activeFinger || !fitGuideRef.current
            || performance.now() - fitGuideRef.current.time > 250) { fitDragRef.current = null; return; }
          const canvas = event.currentTarget;
          const p = mirroredCanvasPoint(event.clientX, event.clientY, canvas.getBoundingClientRect(), canvas.width, canvas.height);
          onFitChange?.(drag.guide.finger, dragNailFit(drag.handle, p.x - drag.x, p.y - drag.y,
            drag.guide.raw, drag.guide.rendered, drag.guide.fit));
        }}
        onPointerUp={() => { fitDragRef.current = null; }}
        onPointerCancel={() => { fitDragRef.current = null; }}
        onLostPointerCapture={() => { fitDragRef.current = null; }}
      />

      {/* 未启动时显示开始按钮 */}
      {!userStarted && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/80 text-white">
          <button
            ref={startBtnRef}
            type="button"
            onClick={handleStartCamera}
            className="px-8 py-4 bg-[var(--coral)] rounded-full text-lg font-bold shadow-lg active:scale-95 transition-transform"
            style={{ touchAction: "manipulation", minHeight: "60px" }}
          >
            <span className="inline-flex items-center gap-2"><Icon name="camera" className="h-5 w-5" />开启摄像头</span>
          </button>
          <p className="text-xs text-white/85 mt-4 px-6 text-center max-w-xs">
            点击后浏览器会请求摄像头权限，请允许
          </p>
          {diag.length > 0 && (
            <details className="mt-4 w-full max-w-xs rounded-lg border border-pink-500/20 bg-black/60 p-2">
              <summary className="cursor-pointer select-none px-1 text-[11px] text-gray-300">
                技术详情
              </summary>
              <div className="mt-1 max-h-20 overflow-y-auto">
                {diag.map((d, i) => (
                  <p key={i} className="text-[11px] font-mono leading-tight mb-0.5 text-gray-300">{d}</p>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {/* 诊断面板 — 逐步摄像头日志收进「技术详情」折叠区（§7.6，默认收起） */}
      {userStarted && status !== "ready" && (
        <div className="absolute top-1 left-1 right-1 z-20 bg-black/80 rounded-lg p-2 border border-pink-500/30">
          <details>
            <summary className="cursor-pointer select-none px-1 py-0.5 text-[12px] text-gray-300">
              技术详情
            </summary>
            <div className="mt-1 max-h-40 overflow-y-auto">
              {diag.map((d, i) => (
                <p
                  key={i}
                  className={`text-[11px] font-mono leading-tight mb-0.5 ${
                    d.includes("×")
                      ? "text-red-300"
                      : d.includes("√")
                        ? "text-green-300"
                        : d.includes("首次")
                          ? "text-yellow-200"
                          : "text-gray-300"
                  }`}
                >
                  {d}
                </p>
              ))}
            </div>
          </details>
        </div>
      )}

      {/* 非 ready 遮罩 */}
      {userStarted && status !== "ready" && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-black/70 text-white">
          <span className="mb-3 inline-block h-10 w-10 animate-spin rounded-full border-4 border-white/25 border-t-white" aria-hidden="true" />
          <p className="text-sm px-6 text-center">{statusMsg}</p>
          {status === "error" && <div className="mt-3 max-w-full px-4">{cameraSelector}</div>}
          <button
            type="button"
            onClick={resetCameraStart}
            className="mt-3 min-h-11 min-w-11 rounded-full border border-white/30 px-4 text-xs text-white hover:bg-white/10"
          >
            关闭摄像头
          </button>
          {status === "error" && (
            <div className="mt-4 flex flex-col items-center gap-2 px-6 text-center">
              <p className="max-w-xs text-xs leading-5 text-white/85">
                如果浏览器已拒绝摄像头，请在地址栏权限图标中允许，然后刷新或点击下方按钮重试。
              </p>
              <button
                type="button"
                onClick={resetCameraStart}
                className="rounded-full bg-[var(--surface)] px-4 py-2 text-xs font-semibold text-[var(--coral-text)] shadow-sm active:scale-95"
              >
                我已允许，重新尝试
              </button>
            </div>
          )}
          <div className="mt-4 w-32 h-1 bg-white/20 rounded-full overflow-hidden">
            <div className="h-full w-3/5 bg-[var(--coral)] rounded-full animate-pulse" />
          </div>
        </div>
      )}

      {/* 连续推理失败覆盖层：不再静默吞错，给用户明确出路 */}
      {userStarted && status === "ready" && recognitionFailed && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-black/70 px-6 text-center text-white">
          <p className="text-sm font-medium">手部识别暂时失败</p>
          <p className="text-xs leading-5 text-white/85">
            连续多帧推理未成功。可以重试，或改用上传照片试色。
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={resetCameraStart}
              className="rounded-full bg-[var(--surface)] px-4 py-2 text-xs font-semibold text-[var(--coral-text)] shadow-sm active:scale-95"
            >
              重试
            </button>
            <button
              type="button"
              onClick={() => {
                teardownRef.current?.();
                onSuggestUpload?.();
              }}
              className="rounded-full border border-white/30 px-4 py-2 text-xs font-medium text-white/90 transition-colors hover:bg-white/10"
            >
              改用上传照片试色
            </button>
          </div>
        </div>
      )}

      {/* 反转手 / 关闭摄像头 — 运行中控制按钮 */}
      {userStarted && status === "ready" && (
        <div className="absolute top-3 right-3 z-20 flex flex-col items-end gap-2">
          {cameraSelector}
          {TWO_HAND_ENABLED && (
            <button
              type="button"
              aria-pressed={twoHand}
              onClick={() => {
                const next = !twoHandRef.current;
                twoHandRef.current = next;
                setTwoHand(next);
                void configureHandCountRef.current?.(next ? 2 : 1);
              }}
              className={`px-2.5 py-1 min-h-11 text-[12px] rounded-full border transition-[transform,background-color,border-color,box-shadow,color]
                ${twoHand
                  ? "bg-[var(--coral)] text-[var(--button-text)] border-[var(--coral)] shadow-sm shadow-pink-500/20"
                  : "bg-black/40 text-white/85 border-white/20 hover:bg-black/50"
                }`}
            >
              <span className="inline-flex items-center gap-1">{twoHand ? "双手开" : "双手"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setHandFlip((v) => {
                const next = !v;
                handFlipRef.current = next; // 同步到 ref（闭包安全）
                return next;
              });
            }}
            className={`px-2.5 py-1 min-h-11 min-w-11 text-[12px] rounded-full border transition-[transform,background-color,border-color,box-shadow,color]
              ${handFlip
                ? "bg-[var(--coral)] text-[var(--button-text)] border-[var(--coral)] shadow-sm shadow-pink-500/20"
                : "bg-black/40 text-white/85 border-white/20 hover:bg-black/50"
              }`}
          >
            <span className="inline-flex items-center gap-1"><Icon name="refresh" className="h-3.5 w-3.5" />{handFlip ? "已反转" : "反转手"}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              teardownRef.current?.();
              // 焦点返回「开启摄像头」按钮：等 init 态按钮重新挂载后聚焦
              window.setTimeout(() => startBtnRef.current?.focus(), 80);
            }}
            className="px-2.5 py-1 min-h-11 min-w-11 text-[12px] rounded-full border bg-black/40 text-white/85 border-white/20 hover:bg-black/50 transition-[transform,background-color,border-color,box-shadow,color]"
          >
            <span className="inline-flex items-center gap-1"><Icon name="x" className="h-3.5 w-3.5" />关闭摄像头</span>
          </button>
        </div>
      )}

      {/* 手部状态 + 朝向指示 + 逐指可见性 */}
      {status === "ready" && (
        <div className="absolute bottom-0 left-0 right-0 pb-3 text-center pointer-events-none z-10 flex flex-col items-center gap-1">
          {handCnt > 0 && orientation !== "none" && (
            <>
              {/* 朝向 + 左右手 */}
              <span
                className={`inline-block text-xs px-3 py-1 rounded-full ${
                  orientationPresentation.tone === "dorsum"
                    ? "text-green-300 bg-green-900/40"
                    : orientationPresentation.tone === "palm"
                      ? "text-orange-300 bg-orange-900/40"
                      : "text-gray-300 bg-gray-800/40"
                }`}
              >
                <Icon name="hand" className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />
                {handLabel ? handLabel + " · " : ""}
                {orientationPresentation.label}
              </span>

              {/* 逐指可见性指示器 */}
              <div className="flex items-center gap-2 text-xs">
                {["拇","食","中","无","小"].map((name, i) => (
                  <span
                    key={i}
                    className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full ${
                      fingerVisible[i]
                        ? "text-green-300 bg-green-900/40"
                        : "text-gray-500 bg-gray-800/30"
                    }`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${
                      fingerVisible[i] ? "bg-green-400" : "bg-gray-600"
                    }`} />
                    {name}
                  </span>
                ))}
              </div>
            </>
          )}
          <span className="inline-block text-xs text-white/85 bg-black/30 px-3 py-1 rounded-full ">
            {handCnt > 0
              ? "检测到 " + handCnt + " 只手"
              : handCnt === 0
                ? "请将手放在摄像头前"
                : "等待检测…"}
          </span>
        </div>
      )}
    </div>
  );
}
