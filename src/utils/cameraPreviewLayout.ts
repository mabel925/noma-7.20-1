export type CameraPreviewLayout = { width: number; height: number; left: number; top: number };

export const getCameraPreviewLayout = (
  frameWidth: number,
  frameHeight: number,
  videoWidth: number,
  videoHeight: number,
): CameraPreviewLayout | null => {
  if (![frameWidth, frameHeight, videoWidth, videoHeight].every((value) => Number.isFinite(value) && value > 0)) return null;
  const scale = Math.max(frameWidth / videoWidth, frameHeight / videoHeight);
  const width = videoWidth * scale;
  const height = videoHeight * scale;
  return { width, height, left: (frameWidth - width) / 2, top: (frameHeight - height) / 2 };
};

export const observeCameraPreviewLayout = (
  video: HTMLVideoElement,
  onLayout: (layout: CameraPreviewLayout) => void,
) => {
  const parent = video.parentElement;
  if (!parent) return () => {};
  const update = () => {
    const layout = getCameraPreviewLayout(parent.clientWidth, parent.clientHeight, video.videoWidth, video.videoHeight);
    if (layout) onLayout(layout);
  };
  // Camera metadata can change again after the first frame on iOS. Observe
  // both the source and its container, including keyboard/orientation changes.
  const observer = new ResizeObserver(update);
  observer.observe(parent);
  video.addEventListener("loadedmetadata", update);
  video.addEventListener("resize", update);
  update();
  return () => {
    observer.disconnect();
    video.removeEventListener("loadedmetadata", update);
    video.removeEventListener("resize", update);
  };
};

/** Draw the camera into a normal page layer instead of WebKit's video overlay. */
export const drawCameraPreview = (
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  onFirstPaint: () => void,
): (() => void) | null => {
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) return null;
  let stopped = false;
  let painted = false;
  let frame: number | undefined;
  let videoFrame: number | undefined;
  let lastPaint = -Infinity;

  const schedule = () => {
    if (stopped) return;
    if (typeof video.requestVideoFrameCallback === "function") {
      videoFrame = video.requestVideoFrameCallback(paint);
    } else {
      frame = requestAnimationFrame(paint);
    }
  };
  const paint = (timestamp: number) => {
    if (stopped) return;
    const parent = canvas.parentElement;
    const width = parent?.clientWidth ?? 0;
    const height = parent?.clientHeight ?? 0;
    const layout = getCameraPreviewLayout(width, height, video.videoWidth, video.videoHeight);
    if (video.readyState >= 2 && layout && timestamp - lastPaint >= 1000 / 30) {
      // Bound the live preview's work on Retina screens. Captures still read
      // the original video at its full source resolution.
      const scale = Math.min(1.5, 1280 / Math.max(width, height));
      const pixelWidth = Math.max(1, Math.round(width * scale));
      const pixelHeight = Math.max(1, Math.round(height * scale));
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
      try {
        // Draw every pixel, including the top edge, in the same paint pass.
        context.drawImage(video, layout.left, layout.top, layout.width, layout.height);
        lastPaint = timestamp;
        if (!painted) { painted = true; onFirstPaint(); }
      } catch {
        // The track may be transitioning between camera nodes. Retry on the
        // next decoded frame rather than stopping the preview loop.
      }
    }
    schedule();
  };
  schedule();
  return () => {
    stopped = true;
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (videoFrame !== undefined) video.cancelVideoFrameCallback(videoFrame);
  };
};
