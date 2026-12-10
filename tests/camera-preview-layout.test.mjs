import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../src/utils/cameraPreviewLayout.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
let resizeContainer;
let disconnected = false;
const context = vm.createContext({ exports: {}, ResizeObserver: class {
  constructor(callback) { resizeContainer = callback; }
  observe() {}
  disconnect() { disconnected = true; }
} });
vm.runInContext(outputText, context);
const { getCameraPreviewLayout, observeCameraPreviewLayout, drawCameraPreview } = context.exports;

function assertCover(layout, width, height, videoWidth, videoHeight) {
  assert.ok(layout.width >= width && layout.height >= height, "the video must cover both edges");
  assert.ok(Math.abs(layout.width / layout.height - videoWidth / videoHeight) < 1e-10, "preserve the camera aspect ratio");
  assert.equal(layout.left + layout.width / 2, width / 2);
  assert.equal(layout.top + layout.height / 2, height / 2);
}

test("portrait PWA preview stays centered and filled for landscape and portrait camera metadata", () => {
  for (const [vw, vh] of [[640, 480], [480, 640], [1920, 1080], [1080, 1920]]) {
    assertCover(getCameraPreviewLayout(402, 733, vw, vh), 402, 733, vw, vh);
  }
  assert.equal(getCameraPreviewLayout(402, 733, 0, 0), null);
  assert.equal(getCameraPreviewLayout(0, 0, 640, 480), null);
});

test("metadata changes after startup and container resizes both update the video geometry; unmount releases listeners", () => {
  const video = new EventTarget();
  Object.assign(video, { parentElement: { clientWidth: 402, clientHeight: 733 }, videoWidth: 0, videoHeight: 0 });
  const layouts = [];
  const stop = observeCameraPreviewLayout(video, (layout) => layouts.push(layout));
  assert.equal(layouts.length, 0, "wait for real camera dimensions");
  Object.assign(video, { videoWidth: 640, videoHeight: 480 });
  video.dispatchEvent(new Event("loadedmetadata"));
  assertCover(layouts.at(-1), 402, 733, 640, 480);
  Object.assign(video, { videoWidth: 480, videoHeight: 640 });
  video.dispatchEvent(new Event("resize"));
  assertCover(layouts.at(-1), 402, 733, 480, 640);
  video.parentElement.clientHeight = 500;
  resizeContainer();
  assertCover(layouts.at(-1), 402, 500, 480, 640);
  assert.equal(layouts.length, 3);
  stop();
  assert.equal(disconnected, true);
  video.dispatchEvent(new Event("resize"));
  video.dispatchEvent(new Event("loadedmetadata"));
  assert.equal(layouts.length, 3);
});

test("canvas preview paints a complete centered camera frame, follows orientation, and cancels on close", () => {
  let nextFrame;
  let cancelled;
  let revealed = 0;
  const draws = [];
  const transforms = [];
  const video = {
    readyState: 1, videoWidth: 0, videoHeight: 0,
    requestVideoFrameCallback(callback) { nextFrame = callback; return 42; },
    cancelVideoFrameCallback(id) { cancelled = id; },
  };
  const parent = { clientWidth: 402, clientHeight: 733 };
  const canvas = { width: 300, height: 150, parentElement: parent, getContext: () => ({
    setTransform: (...args) => transforms.push(args),
    drawImage: (...args) => draws.push(args),
  }) };
  const stop = drawCameraPreview(video, canvas, () => { revealed += 1; });
  nextFrame(0);
  assert.equal(draws.length, 0);
  assert.equal(revealed, 0, "never reveal an empty canvas before a decoded frame");
  Object.assign(video, { readyState: 2, videoWidth: 480, videoHeight: 640 });
  nextFrame(40);
  assert.equal(revealed, 1);
  assert.equal(canvas.width, 603);
  assert.equal(canvas.height, 1100);
  const assertPaintCoversCanvas = () => {
    const [, left, top, width, height] = draws.at(-1);
    assertCover({ left, top, width, height }, parent.clientWidth, parent.clientHeight, video.videoWidth, video.videoHeight);
    assert.equal(transforms.at(-1)[0], canvas.width / parent.clientWidth);
    assert.equal(transforms.at(-1)[3], canvas.height / parent.clientHeight);
  };
  assertPaintCoversCanvas();
  nextFrame(50);
  assert.equal(draws.length, 1, "cap Retina preview drawing at 30 fps");
  Object.assign(parent, { clientWidth: 733, clientHeight: 402 });
  Object.assign(video, { videoWidth: 640, videoHeight: 480 });
  nextFrame(80);
  assertPaintCoversCanvas();
  assert.equal(revealed, 1, "orientation does not flash a new loading state");
  assert.equal(video.videoWidth, 640, "preview does not reduce the capture source resolution");
  stop();
  assert.equal(cancelled, 42);
  nextFrame(120);
  assert.equal(draws.length, 2, "a late video callback cannot repaint after close");
});

test("canvas preview retries a transitional undecodable frame and supports the animation-frame fallback", () => {
  let nextFrame;
  let cancelled;
  let attempts = 0;
  let revealed = 0;
  context.requestAnimationFrame = (callback) => { nextFrame = callback; return 9; };
  context.cancelAnimationFrame = (id) => { cancelled = id; };
  const video = { readyState: 2, videoWidth: 640, videoHeight: 480 };
  const canvas = { width: 0, height: 0, parentElement: { clientWidth: 402, clientHeight: 733 }, getContext: () => ({
    setTransform() {},
    drawImage() { if (++attempts === 1) throw new Error("Track transitioning"); },
  }) };
  const stop = drawCameraPreview(video, canvas, () => { revealed += 1; });
  nextFrame(0);
  assert.equal(revealed, 0);
  nextFrame(40);
  assert.equal(revealed, 1);
  stop();
  assert.equal(cancelled, 9);
  assert.equal(drawCameraPreview(video, { getContext: () => null }, () => {}), null, "no canvas support preserves the native preview fallback");
});
