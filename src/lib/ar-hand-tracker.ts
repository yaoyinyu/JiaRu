import type { ArCapturedFrame } from "./ar-video-frame-loop";

export interface ArHandLandmark {
  x: number;
  y: number;
  z: number;
}

export interface ArHandTrackerConfig {
  /** 与 Hands 的 maxNumHands、Worker 的 numHands 共用，默认单手。 */
  maxHands?: 1 | 2;
}

interface WorkerHandResult {
  kind: "result";
  session: number;
  sequence: number;
  landmarks: ArHandLandmark[][];
  handedness: (string | null)[];
  computeMs: number;
}

type WorkerReply = WorkerHandResult
  | { kind: "ready"; session: number; maxHands: 1 | 2 }
  | { kind: "error"; session: number; message: string };

const INITIALIZATION_TIMEOUT_MS = 15_000;
const FRAME_TIMEOUT_MS = 2_000;

export function createArWorkerTracker() {
  let worker: Worker;
  let session = 1;
  let maxHands: 1 | 2 = 1;
  let initialized = false;
  let hasSuccessfulFrame = false;
  let initialization: Promise<void> | undefined;
  let closeReason: Error | undefined;
  let pending: {
    resolve(reply: WorkerReply): void;
    reject(error: Error): void;
  } | undefined;

  function exchange(message: object, timeoutMs: number, transfer: Transferable[] = []) {
    if (closeReason) return Promise.reject(closeReason);
    if (pending) return Promise.reject(new Error("跟踪器已有进行中的请求"));
    return new Promise<WorkerReply>((resolve, reject) => {
      function finish() {
        clearTimeout(timer);
        pending = undefined;
      }
      const timer = setTimeout(() => {
        close(new Error("跟踪器 Worker 响应超时"));
      }, timeoutMs);
      pending = {
        resolve(reply) { finish(); resolve(reply); },
        reject(error) { finish(); reject(error); },
      };
      try {
        worker.postMessage({ ...message, session }, transfer);
      } catch (error) {
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  function close(reason = new Error("跟踪器已关闭")) {
    if (closeReason) return;
    closeReason = reason;
    initialized = false;
    hasSuccessfulFrame = false;
    pending?.reject(reason);
    worker.terminate();
  }

  function createWorker() {
    const currentWorker = new Worker(process.env.NEXT_PUBLIC_AR_GPU_OUTPUT_BATCH === "1" ? "/ar/hand-tracker.worker.js?gpuOutputBatch=1" : "/ar/hand-tracker.worker.js");
    const currentSession = session;
    currentWorker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (closeReason || worker !== currentWorker || session !== currentSession
        || data?.session !== currentSession) return;
      if (data.kind === "error") pending?.reject(new Error(data.message));
      else pending?.resolve(data);
    };
    currentWorker.onerror = event => {
      if (worker === currentWorker && session === currentSession) {
        close(new Error(event.message || "跟踪器 Worker 运行失败"));
      }
    };
    currentWorker.onmessageerror = () => {
      if (worker === currentWorker && session === currentSession) {
        close(new Error("跟踪器 Worker 响应无法读取"));
      }
    };
    return currentWorker;
  }

  worker = createWorker();

  async function initialize(config: ArHandTrackerConfig = {}) {
    const requestedMaxHands = config.maxHands === undefined ? 1 : config.maxHands;
    if (requestedMaxHands !== 1 && requestedMaxHands !== 2) {
      throw new Error("最大手数必须为1或2");
    }
    if (closeReason) throw closeReason;
    if (requestedMaxHands === maxHands) {
      if (initialization) return initialization;
      if (initialized) return;
    }
    if (initialized || initialization || pending) {
      // 配置变化先废弃旧会话；旧请求的回调与超时均随之释放。
      session += 1;
      initialized = false;
      hasSuccessfulFrame = false;
      pending?.reject(new Error("跟踪器配置已更新，请使用新会话"));
      worker.terminate();
      worker = createWorker();
    }
    maxHands = requestedMaxHands;
    const requestedSession = session;
    initialization = exchange({ kind: "start", maxHands }, INITIALIZATION_TIMEOUT_MS)
      .then(reply => {
        if (session !== requestedSession || closeReason) throw new Error("跟踪器配置已更新，请使用新会话");
        if (reply.kind !== "ready" || reply.maxHands !== requestedMaxHands) {
          throw new Error("跟踪器 Worker 配置未生效");
        }
        initialized = true;
      })
      .catch(error => {
        if (session === requestedSession) close(error instanceof Error ? error : new Error(String(error)));
        throw error;
      })
      .finally(() => {
        if (session === requestedSession) initialization = undefined;
      });
    return initialization;
  }

  async function track(frame: ArCapturedFrame) {
    if (closeReason) throw closeReason;
    if (!initialized) throw new Error("跟踪器 Worker 未就绪");
    const requestedSession = session;
    const { sequence, mediaTime, image } = frame;
    // SDK 就绪后首帧仍可能编译 GPU 程序，沿用初始化等待；成功后恢复稳态超时。
    // 绘制层继续独立拒绝超龄结果，等待首帧不会让旧姿态上屏。
    const timeoutMs = hasSuccessfulFrame ? FRAME_TIMEOUT_MS : INITIALIZATION_TIMEOUT_MS;
    const reply = await exchange({ kind: "frame", sequence, mediaTime, image }, timeoutMs, [image]);
    if (session !== requestedSession || closeReason) throw new Error("跟踪器配置已更新，请使用新会话");
    if (reply.kind !== "result" || reply.sequence !== sequence) {
      const error = new Error("跟踪结果与输入帧不匹配");
      close(error);
      throw error;
    }
    if (reply.landmarks.length > maxHands || reply.landmarks.some(hand => hand.length !== 21 || hand.some(point =>
      ![point.x, point.y, point.z].every(Number.isFinite),
    ))) throw new Error("跟踪结果包含无效关键点");
    hasSuccessfulFrame = true;
    return reply;
  }

  return {
    initialize,
    configure: initialize,
    track,
    close,
    get maxHands() { return maxHands; },
    get closed() { return closeReason !== undefined; },
  };
}
