type ReleaseResource = () => void | Promise<void>;

export function createArCameraSession(video: HTMLVideoElement) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const releases: ReleaseResource[] = [];

  function release(resource: ReleaseResource) {
    try {
      void Promise.resolve(resource()).catch(() => {});
    } catch {
      // 其余资源仍须释放。
    }
  }

  function own(resource: ReleaseResource) {
    if (signal.aborted) release(resource);
    else releases.push(resource);
  }

  function attachStream(stream: MediaStream, onEnded?: () => void) {
    const tracks = stream.getTracks();
    own(() => {
      for (const track of tracks) release(() => track.stop());
      if (video.srcObject === stream) video.srcObject = null;
    });
    if (signal.aborted) throw signal.reason;
    video.srcObject = stream;

    function handleEnded() {
      if (signal.aborted) return;
      const isCurrent = video.srcObject === stream;
      close();
      if (isCurrent) onEnded?.();
    }

    const videoTracks = tracks.filter(track => track.kind === "video");
    for (const track of videoTracks) track.addEventListener("ended", handleEnded);
    own(() => {
      for (const track of videoTracks) track.removeEventListener("ended", handleEnded);
    });
    // 授权返回前轨道也可能已结束，及时取消后续初始化。
    if (videoTracks.some(track => track.readyState === "ended")) handleEnded();
    if (signal.aborted) throw signal.reason;
  }

  function waitForVideo(
    event: "loadedmetadata" | "canplay",
    readyState: number,
    timeoutMs: number,
    allowTimeout = false,
  ): Promise<void> {
    if (signal.aborted) throw signal.reason;
    if (video.readyState >= readyState) return Promise.resolve();

    return new Promise((resolve, reject) => {
      function cleanup() {
        clearTimeout(timer);
        video.removeEventListener(event, onReady);
        video.removeEventListener("error", onError);
        signal.removeEventListener("abort", onAbort);
      }

      function onReady() {
        cleanup();
        resolve();
      }

      function onError() {
        cleanup();
        reject(new Error("视频加载失败"));
      }

      function onAbort() {
        cleanup();
        reject(signal.reason);
      }

      const timer = setTimeout(() => {
        cleanup();
        if (allowTimeout) resolve();
        else reject(new Error("视频加载超时"));
      }, timeoutMs);
      video.addEventListener(event, onReady, { once: true });
      video.addEventListener("error", onError, { once: true });
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  function waitForTask<T>(task: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
    return new Promise((resolve, reject) => {
      let settled = false;
      function finish(action: () => void) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        action();
      }
      function onAbort() { finish(() => reject(signal.reason)); }
      const timer = setTimeout(() => finish(() => reject(new Error(timeoutMessage))), timeoutMs);
      signal.addEventListener("abort", onAbort, { once: true });
      task.then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
      if (signal.aborted) onAbort();
    });
  }

  function close() {
    if (signal.aborted) return;
    lifetime.abort();
    while (releases.length) release(releases.pop()!);
  }

  return { signal, own, attachStream, waitForVideo, waitForTask, close };
}
