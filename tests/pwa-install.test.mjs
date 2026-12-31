import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../src/services/pwaInstall.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const harness = (device = { userAgent: "Android Chrome", platform: "Linux", maxTouchPoints: 5 }) => {
  const events = new Map();
  const context = vm.createContext({ exports: {}, navigator: device, window: { addEventListener(name, listener) { assert.equal(events.has(name), false); events.set(name, listener); } } });
  vm.runInContext(outputText, context);
  return { ...context.exports, events };
};

test("mobile install guidance distinguishes iPhone, desktop-mode iPad, Android, and desktop", () => {
  const { getInstallPlatform, isEmbeddedBrowser } = harness();
  assert.equal(getInstallPlatform({ userAgent: "iPhone Safari", platform: "iPhone", maxTouchPoints: 5 }), "ios");
  assert.equal(getInstallPlatform({ userAgent: "Macintosh Safari", platform: "MacIntel", maxTouchPoints: 5 }), "ios");
  assert.equal(getInstallPlatform({ userAgent: "Android Chrome", platform: "Linux", maxTouchPoints: 5 }), "android");
  assert.equal(getInstallPlatform({ userAgent: "Macintosh Safari", platform: "MacIntel", maxTouchPoints: 0 }), null);
  assert.equal(isEmbeddedBrowser("iPhone MicroMessenger"), true);
  assert.equal(isEmbeddedBrowser("Linux Android; wv)"), true);
  assert.equal(isEmbeddedBrowser("iPhone Version/27.0 Mobile Safari"), false);
});

test("reminders resume after snooze; blocked and malformed storage do not break startup", () => {
  const { readInstallSnooze } = harness();
  assert.equal(readInstallSnooze({ getItem: () => "2000" }, 1000), true);
  assert.equal(readInstallSnooze({ getItem: () => "2000" }, 2000), false);
  assert.equal(readInstallSnooze({ getItem: () => "corrupt" }, 1000), false);
  assert.equal(readInstallSnooze({ getItem: () => { throw new Error("blocked"); } }), false);
});

test("Android requires a native prompt; desktop and installed apps never show the promotion", () => {
  const { canOfferInstall } = harness();
  const base = { platform: "android", standalone: false, installed: false, nativePrompt: false, embedded: false };
  assert.equal(canOfferInstall(base), false);
  assert.equal(canOfferInstall({ ...base, nativePrompt: true }), true);
  assert.equal(canOfferInstall({ ...base, nativePrompt: true, embedded: true }), false);
  assert.equal(canOfferInstall({ ...base, platform: "ios" }), true);
  for (const platform of [null, "ios", "android"]) {
    assert.equal(canOfferInstall({ ...base, platform, nativePrompt: true, standalone: true }), false);
    assert.equal(canOfferInstall({ ...base, platform, nativePrompt: true, installed: true }), false);
  }
  assert.equal(canOfferInstall({ ...base, platform: null, nativePrompt: true }), false);
});

test("only iOS Safari gets Share instructions; other iOS browsers get a Safari hint", () => {
  const { isIOSSafari } = harness();
  assert.equal(isIOSSafari("Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1"), true);
  assert.equal(isIOSSafari("Mozilla/5.0 (Macintosh) Version/26.0 Safari/605.1.15"), true, "desktop-mode iPad Safari is detected with the device check");
  for (const browser of ["CriOS/140.0", "FxiOS/143.0", "EdgiOS/140.0", "MicroMessenger/8.0", "Instagram"]) {
    assert.equal(isIOSSafari(`Mozilla/5.0 (iPhone) Version/26.0 ${browser} Mobile Safari/604.1`), false);
  }
});

test("native install event is captured before subscribers mount and listeners are installed once", () => {
  const h = harness();
  h.installPwaInstallEvents();
  h.installPwaInstallEvents();
  let prevented = 0;
  const event = { preventDefault() { prevented++; } };
  h.events.get("beforeinstallprompt")(event);
  assert.equal(prevented, 1);
  assert.equal(h.getInstallSnapshot().prompt, event);
  let updates = 0;
  const unsubscribe = h.subscribeInstall(() => updates++);
  h.events.get("appinstalled")();
  assert.equal(h.getInstallSnapshot().installed, true);
  assert.equal(h.getInstallSnapshot().prompt, null);
  assert.equal(updates, 1);
  unsubscribe();
});

test("desktop browser install promotion is left to the browser", () => {
  const h = harness({ userAgent: "Macintosh Chrome", platform: "MacIntel", maxTouchPoints: 0 });
  h.installPwaInstallEvents();
  h.events.get("beforeinstallprompt")({ preventDefault() { assert.fail("desktop default was suppressed"); } });
  assert.equal(h.getInstallSnapshot().prompt, null);
});

test("a native prompt can only be consumed once, including concurrent clicks", async () => {
  const h = harness();
  h.installPwaInstallEvents();
  let calls = 0;
  let choose;
  h.events.get("beforeinstallprompt")({ preventDefault() {}, prompt: async () => { calls++; }, userChoice: new Promise((resolve) => { choose = resolve; }) });
  const result = h.requestPwaInstall();
  assert.equal(await h.requestPwaInstall(), "unavailable");
  choose({ outcome: "accepted" });
  assert.equal(await result, "accepted");
  assert.equal(calls, 1);
});

test("native dismissal and rejection consume the single-use event without throwing", async () => {
  const h = harness();
  h.installPwaInstallEvents();
  h.events.get("beforeinstallprompt")({ preventDefault() {}, prompt: async () => {}, userChoice: Promise.resolve({ outcome: "dismissed" }) });
  assert.equal(await h.requestPwaInstall(), "dismissed");
  h.events.get("beforeinstallprompt")({ preventDefault() {}, prompt: async () => { throw new Error("not installable"); } });
  assert.equal(await h.requestPwaInstall(), "unavailable");
});

const providerSource = await readFile(new URL("../src/components/PwaInstallGuide.tsx", import.meta.url), "utf8");
function providerHarness(device) {
  const service = harness(device);
  const slots = [];
  let slot = 0;
  const React = {
    createContext: () => ({ Provider: "provider" }),
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useSyncExternalStore: (_, getSnapshot) => getSnapshot(),
    useState: (initial) => {
      const index = slot++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = value; }];
    },
    useRef: () => ({ current: null }), useCallback: (fn) => fn, useEffect() {},
  };
  const { outputText } = ts.transpileModule(providerSource.replaceAll("import.meta.env.DEV", "false"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  });
  const context = vm.createContext({
    exports: {}, navigator: device, document: { body: { classList: { contains: () => false } }, activeElement: null },
    HTMLElement: class {}, localStorage: { setItem() {} }, window: { localStorage: { getItem: () => null } },
    require(name) {
      if (name === "react") return React;
      if (name === "react-dom") return { createPortal: (element) => element };
      if (name.endsWith("pwaInstall")) return service;
      if (name.endsWith("appViewport")) return { isStandalonePwa: () => false };
      if (name.endsWith("language")) return { t: (text) => text, useLanguage() {} };
      return {};
    },
  });
  vm.runInContext(outputText, context);
  return { service, render() { slot = 0; return context.exports.PwaInstallProvider({ children: null }); } };
}

test("Android Add invokes the native prompt in the same click without opening an instruction sheet", async () => {
  const h = providerHarness({ userAgent: "Android Chrome", platform: "Linux", maxTouchPoints: 5 });
  h.service.installPwaInstallEvents();
  assert.equal(h.render().props.value.available, false);
  let calls = 0;
  let choose;
  h.service.events.get("beforeinstallprompt")({
    preventDefault() {}, prompt: async () => { calls++; },
    userChoice: new Promise((resolve) => { choose = resolve; }),
  });
  const provider = h.render();
  assert.equal(provider.props.value.available, true);
  const pending = provider.props.value.openGuide();
  assert.equal(calls, 1, "native prompt must be called synchronously within user activation");
  assert.equal(h.render().props.value.open, false);
  choose({ outcome: "dismissed" });
  await pending;
  assert.equal(h.render().props.value.snoozed, true);
  assert.equal(h.render().props.value.available, false, "a consumed prompt cannot leave a dead install button");
});

test("iOS Safari opens just three concise steps and a single benefit sentence", async () => {
  const h = providerHarness({ userAgent: "iPhone Version/26.0 Mobile Safari/604.1", platform: "iPhone", maxTouchPoints: 5 });
  await h.render().props.value.openGuide();
  const provider = h.render();
  assert.equal(provider.props.value.open, true);
  const tree = JSON.stringify(provider);
  assert.match(tree, /Tap Share/);
  assert.match(tree, /Add to Home Screen/);
  assert.match(tree, /Tap Add/);
  assert.match(tree, /A full-screen space, one tap away\./);
  assert.doesNotMatch(tree, /Scroll down|Find it in|Open as Web App|browser menu/);
});
