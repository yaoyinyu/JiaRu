const CAMERA_CONSTRAINTS: readonly MediaStreamConstraints[] = [
  {
    video: {
      facingMode: { ideal: "user" },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 30, max: 30 },
    },
    audio: false,
  },
  {
    video: {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 30 },
    },
    audio: false,
  },
  { video: true, audio: false },
];

function errorName(error: unknown): string {
  return error && typeof error === "object" && "name" in error ? String(error.name) : "";
}

/** 权限、设备缺失和占用错误不会因降低分辨率而恢复。 */
const TERMINAL_CAMERA_ERRORS = new Set([
  "NotAllowedError", "PermissionDeniedError", "SecurityError",
  "NotFoundError", "DevicesNotFoundError", "NotReadableError", "TrackStartError",
]);

export async function requestArCameraStream(
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>,
  signal: AbortSignal,
  onRetry: (attempt: number, error: unknown) => void,
  deviceId?: string,
): Promise<MediaStream> {
  for (let index = 0; index < CAMERA_CONSTRAINTS.length; index++) {
    signal.throwIfAborted();
    try {
      // 获取期间的取消由相机会话接收并立即停止迟到的轨道。
      const base = CAMERA_CONSTRAINTS[index];
      // 已选镜头在尺寸降级时仍使用同一设备，避免静默切回默认相机。
      const constraints = deviceId ? {
        audio: false,
        video: {
          ...(typeof base.video === "object" ? base.video : {}),
          facingMode: undefined,
          deviceId: { exact: deviceId },
        },
      } : base;
      return await getUserMedia(constraints);
    } catch (error) {
      signal.throwIfAborted();
      if (TERMINAL_CAMERA_ERRORS.has(errorName(error)) || index === CAMERA_CONSTRAINTS.length - 1) {
        throw error;
      }
      onRetry(index + 2, error);
    }
  }
  throw new Error("摄像头不可用");
}

export function getArCameraErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const name = errorName(error);
  if (["NotAllowedError", "PermissionDeniedError", "SecurityError"].includes(name) ||
      /permission|denied|NotAllowed|权限/i.test(message)) {
    return "摄像头权限被拒绝；请在浏览器设置中允许后重试";
  }
  if (["NotFoundError", "DevicesNotFoundError"].includes(name)) {
    return "未找到摄像头设备";
  }
  if (["NotReadableError", "TrackStartError"].includes(name) || /NotReadable|busy/i.test(message)) {
    return "摄像头被占用，请关闭后重试";
  }
  if (name === "OverconstrainedError") return "摄像头暂时无法使用，请重新选择或重试";
  if (/NotFound|device/i.test(message)) return "未找到摄像头设备";
  return message.slice(0, 60);
}
