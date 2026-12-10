import React, { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { observeCameraPreviewLayout, type CameraPreviewLayout } from "../utils/cameraPreviewLayout";

/** Explicit cover geometry keeps the iOS video surface at the preview size. */
export const CameraPreview = forwardRef<HTMLVideoElement, React.VideoHTMLAttributes<HTMLVideoElement>>(
  function CameraPreview({ style, ...props }, forwardedRef) {
    const videoRef = useRef<HTMLVideoElement>(null);
    const [layout, setLayout] = useState<CameraPreviewLayout | null>(null);
    useImperativeHandle(forwardedRef, () => videoRef.current!);
    useLayoutEffect(() => {
      if (videoRef.current) return observeCameraPreviewLayout(videoRef.current, setLayout);
    }, []);

    return <video {...props} ref={videoRef} style={{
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
    }} />;
  },
);
