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
const { getCameraPreviewLayout, observeCameraPreviewLayout } = context.exports;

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
