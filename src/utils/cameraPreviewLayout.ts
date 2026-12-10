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
