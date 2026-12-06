/** 每个相机循环独立使用。返回的帧由调用方在输入消费结束后关闭。 */
export function createArActualFrameCapture() {
  let source: HTMLVideoElement | undefined;
  let previousTimestamp: number | undefined;
  return (video: HTMLVideoElement): VideoFrame | null | undefined => {
    if (video !== source) { source = video; previousTimestamp = undefined; }
    let frame: VideoFrame | undefined;
    try {
      if (typeof VideoFrame !== "function") return undefined;
      frame = new VideoFrame(video);
      const timestamp = frame.timestamp;
      if (!Number.isFinite(timestamp)) return undefined;
      if (timestamp === previousTimestamp) return null;
      previousTimestamp = timestamp;
      const captured = frame; frame = undefined; return captured;
    } catch { return undefined; }
    finally { frame?.close(); }
  };
}

type HandsVideoFrame = VideoFrame & { readonly width: number; readonly height: number };

/** 旧版Hands读取width/height；保留原生帧作为真正的TexImageSource，失败时交回位图路径。 */
export function createArHandsFrameInput() {
  let supported: boolean | undefined;
  function canUpload(frame: VideoFrame): boolean {
    let available = 0;
    for (const kind of ["webgl", "webgl2"] as const) {
      let gl: WebGLRenderingContext | null = null;
      let texture: WebGLTexture | null = null;
      try {
        const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
        gl = canvas.getContext(kind) as WebGLRenderingContext | null;
        if (!gl) continue;
        available++;
        texture = gl.createTexture();
        if (!texture) return false;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
        if (gl.getError() !== gl.NO_ERROR) return false;
      } catch { return false; }
      finally {
        if (gl) {
          gl.bindTexture(gl.TEXTURE_2D, null);
          gl.deleteTexture(texture);
          gl.getExtension("WEBGL_lose_context")?.loseContext();
        }
      }
    }
    return available > 0;
  }
  return (frame: VideoFrame): HandsVideoFrame | undefined => {
    const width = frame.displayWidth, height = frame.displayHeight;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return undefined;
    if (supported === undefined) supported = canUpload(frame);
    if (!supported) return undefined;
    try {
      for (const [key, value] of [["width", width], ["height", height]] as const) {
        if (key in frame) { if ((frame as HandsVideoFrame)[key] !== value) return undefined; }
        else Object.defineProperty(frame, key, { value });
      }
      return frame as HandsVideoFrame;
    } catch { return undefined; }
  };
}
