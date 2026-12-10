import React, { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { drawCameraPreview, observeCameraPreviewLayout, type CameraPreviewLayout } from "../utils/cameraPreviewLayout";

/** iOS uses a canvas preview; other browsers use explicit video cover geometry. */
export const CameraPreview = forwardRef<HTMLVideoElement, React.VideoHTMLAttributes<HTMLVideoElement>>(
  function CameraPreview({ style, ...props }, forwardedRef) {
    const videoRef = useRef<HTMLVideoElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [canvasPreview, setCanvasPreview] = useState(() => typeof navigator !== "undefined" && (
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
    ));
    const [painted, setPainted] = useState(false);
    const [layout, setLayout] = useState<CameraPreviewLayout | null>(null);
    useImperativeHandle(forwardedRef, () => videoRef.current!);
    useLayoutEffect(() => {
      if (!canvasPreview && videoRef.current) return observeCameraPreviewLayout(videoRef.current, setLayout);
    }, [canvasPreview]);
    useLayoutEffect(() => {
      if (!canvasPreview || !videoRef.current || !canvasRef.current) return;
      const stop = drawCameraPreview(videoRef.current, canvasRef.current, () => setPainted(true));
      if (!stop) setCanvasPreview(false);
      return stop ?? undefined;
    }, [canvasPreview]);

    return <><video {...props} ref={videoRef} style={{
      ...style,
      position: "absolute",
      right: "auto",
      bottom: "auto",
      minWidth: 0,
      minHeight: 0,
      maxWidth: "none",
      maxHeight: "none",
      display: "block",
      objectFit: layout ? "fill" : "cover",
      width: layout?.width ?? "100%",
      height: layout?.height ?? "100%",
      left: layout?.left ?? 0,
      top: layout?.top ?? 0,
      ...(canvasPreview ? {
        // Keep decoding without exposing the native video overlay. A small,
        // nonzero surface remains playable in iOS standalone mode.
        width: 1, height: 1, left: 0, top: 0, opacity: 0.001, pointerEvents: "none",
      } as React.CSSProperties : {}),
    }} />{canvasPreview && <canvas ref={canvasRef} aria-hidden="true" style={{
      position: "absolute", inset: 0, width: "100%", height: "100%",
      pointerEvents: "none", visibility: painted ? "visible" : "hidden",
    }} />}</>;
  },
);
