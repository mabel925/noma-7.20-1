export type CameraLease = { stream: MediaStream; release: () => void };

let activeStream: MediaStream | null = null;
let pendingRequest: Promise<MediaStream> | null = null;
const owners = new Set<symbol>();
const abortError = () => new DOMException("Camera request cancelled.", "AbortError");

const stopUnusedStream = () => {
  if (owners.size || !activeStream) return;
  activeStream.getTracks().forEach((track) => track.stop());
  activeStream = null;
};

/** Share an in-flight permission request; release the hardware when the last view leaves. */
export const acquireCamera = async (signal: AbortSignal): Promise<CameraLease> => {
  if (signal.aborted) throw abortError();
  const owner = Symbol("camera-view");
  owners.add(owner);
  const release = () => {
    owners.delete(owner);
    signal.removeEventListener("abort", release);
    // React's effect replay or a view handoff can claim the same stream before
    // this microtask. Never leave the camera running after the last view closes.
    queueMicrotask(stopUnusedStream);
  };
  signal.addEventListener("abort", release, { once: true });

  try {
    if (!activeStream?.getVideoTracks().some((track) => track.readyState === "live")) {
      if (!pendingRequest) {
        const request = (async () => {
          // Let a cancelled mount finish before opening a system permission prompt.
          await Promise.resolve();
          if (!owners.size) throw abortError();
          let stream: MediaStream;
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              video: { facingMode: { ideal: "environment" }, width: { ideal: 640 }, height: { ideal: 480 } },
              audio: false,
            });
          } catch (error) {
            if ((error as DOMException)?.name !== "OverconstrainedError" || !owners.size) throw error;
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          }
          activeStream?.getTracks().forEach((track) => track.stop());
          activeStream = stream;
          stopUnusedStream();
          return stream;
        })();
        pendingRequest = request;
        void request.finally(() => { if (pendingRequest === request) pendingRequest = null; }).catch(() => undefined);
      }
      await pendingRequest;
    }
    if (signal.aborted || !activeStream) throw abortError();
    return { stream: activeStream, release };
  } catch (error) {
    release();
    throw error;
  }
};

/** Wait for a decoded frame and settled cover geometry before uncovering the video. */
export const playCameraPreview = async (video: HTMLVideoElement, stream: MediaStream, signal: AbortSignal) => {
  if (signal.aborted) throw abortError();
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await new Promise<void>((resolve, reject) => {
    let frame: number | undefined;
    let videoFrame: number | undefined;
    let scheduled = false;
    let settled = false;
    let previousGeometry = "";
    let stableSince: number | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      video.removeEventListener("loadeddata", ready);
      video.removeEventListener("error", fail);
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (videoFrame !== undefined) video.cancelVideoFrameCallback(videoFrame);
    };
    const cancel = () => { settled = true; cleanup(); reject(abortError()); };
    const fail = () => { settled = true; cleanup(); reject(new Error("Camera preview could not start.")); };
    const waitForLayout = (timestamp: number) => {
      if (settled) return;
      const parent = video.parentElement;
      const bounds = parent?.getBoundingClientRect();
      const viewport = typeof window !== "undefined" ? window.visualViewport : null;
      const geometry = [
        video.videoWidth, video.videoHeight, parent?.clientWidth, parent?.clientHeight,
        bounds?.top, bounds?.left, viewport?.height, viewport?.offsetTop,
      ].join(":");
      if (video.readyState < 2 || !video.videoWidth || !video.videoHeight ||
          (parent && (!parent.clientWidth || !parent.clientHeight))) {
        stableSince = undefined;
      } else if (stableSince === undefined || geometry !== previousGeometry) {
        stableSince = timestamp;
      } else if (timestamp - stableSince >= 120) {
        settled = true;
        cleanup();
        resolve();
        return;
      }
      previousGeometry = geometry;
      frame = requestAnimationFrame(waitForLayout);
    };
    const ready = () => {
      if (settled || scheduled || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
      scheduled = true;
      video.removeEventListener("loadeddata", ready);
      // loadeddata and play() can resolve before WebKit submits a camera frame.
      // Keep the cover over the already-visible video surface until its source,
      // crop and viewport position stop changing (e.g. while a keyboard closes).
      if (typeof video.requestVideoFrameCallback === "function") {
        videoFrame = video.requestVideoFrameCallback(() => {
          videoFrame = undefined;
          if (!settled) frame = requestAnimationFrame(waitForLayout);
        });
      } else {
        frame = requestAnimationFrame(waitForLayout);
      }
    };
    const timer = setTimeout(fail, 8000);
    signal.addEventListener("abort", cancel, { once: true });
    video.addEventListener("loadeddata", ready);
    video.addEventListener("error", fail, { once: true });
    void video.play().then(ready, fail);
  });
  if (signal.aborted) throw abortError();
};
