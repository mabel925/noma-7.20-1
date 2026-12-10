const VERSION_CHECK_TIMEOUT_MS = 8000;
const UPDATE_INSTALL_TIMEOUT_MS = 60000;
const HANDOFF_KEY = "noma-startup-update";
let updateCheckPromise: Promise<"ready" | "reloading"> | null = null;

const showUpdateProgress = (value: number) => {
  const progress = document.querySelector<HTMLElement>('#startup-splash [role="progressbar"]');
  const next = Math.max(Number(progress?.getAttribute("aria-valuenow")) || 4, value);
  progress?.setAttribute("aria-valuenow", String(next));
  const fill = document.getElementById("startup-progress-fill");
  const label = document.getElementById("startup-progress-label");
  if (fill) fill.style.width = `${next}%`;
  if (label) label.textContent = `${next}%`;
};

const showUpdateStatus = (message: string) => {
  const status = document.getElementById("startup-update-status");
  const text = document.getElementById("startup-update-message");
  if (status) status.hidden = !message;
  if (text) text.textContent = message;
};

const chooseAfterUpdateFailure = () => new Promise<"retry" | "offline">((resolve) => {
  showUpdateStatus("The update couldn't finish. Check your connection and try again.");
  const actions = document.getElementById("startup-update-actions");
  const retry = document.getElementById("startup-update-retry");
  const offline = document.getElementById("startup-update-offline");
  const finish = (choice: "retry" | "offline") => {
    retry?.removeEventListener("click", onRetry);
    offline?.removeEventListener("click", onOffline);
    if (actions) actions.hidden = true;
    resolve(choice);
  };
  const onRetry = () => finish("retry");
  const onOffline = () => finish("offline");
  retry?.addEventListener("click", onRetry);
  offline?.addEventListener("click", onOffline);
  if (actions) actions.hidden = false;
});

const workerBuild = (worker: ServiceWorker, signal: AbortSignal) => new Promise<string>((resolve, reject) => {
  const channel = new MessageChannel();
  const cleanup = () => {
    channel.port1.close();
    channel.port2.close();
    signal.removeEventListener("abort", abort);
  };
  const abort = () => { cleanup(); reject(new Error("Update check timed out.")); };
  if (signal.aborted) { abort(); return; }
  signal.addEventListener("abort", abort, { once: true });
  channel.port1.onmessage = (event) => { cleanup(); resolve(String(event.data?.buildId || "")); };
  try {
    worker.postMessage({ type: "GET_BUILD_ID" }, [channel.port2]);
  } catch (error) {
    cleanup();
    reject(error);
  }
});

const waitForCurrentBuild = (buildId: string, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const serviceWorker = navigator.serviceWorker;
  const cleanup = () => {
    serviceWorker.removeEventListener("controllerchange", check);
    signal.removeEventListener("abort", abort);
  };
  const abort = () => { cleanup(); reject(new Error("Update installation timed out.")); };
  const check = () => {
    const worker = serviceWorker.controller;
    if (!worker || signal.aborted) return;
    void workerBuild(worker, signal).then((current) => {
      if (current === buildId) { cleanup(); resolve(); }
    }).catch(() => undefined);
  };
  if (signal.aborted) { abort(); return; }
  serviceWorker.addEventListener("controllerchange", check);
  signal.addEventListener("abort", abort, { once: true });
  check();
});

const installBuild = async (buildId: string) => {
  const controller = new AbortController();
  let timer = 0;
  const deadline = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      controller.abort();
      reject(new Error("Update installation timed out."));
    }, UPDATE_INSTALL_TIMEOUT_MS);
  });
  const operation = (async () => {
    // Subscribe before registration: a previously downloaded worker may take
    // control immediately. Its install event caches the shell and entry bundle.
    const active = waitForCurrentBuild(buildId, controller.signal);
    void active.catch(() => undefined);
    const registration = await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
    if (controller.signal.aborted) throw new Error("Update cancelled.");
    registration.waiting?.postMessage({ type: "SKIP_WAITING" });
    // A rejection here must reach the launch UI, not silently defer to next time.
    await registration.update();
    await active;
  })();
  try {
    await Promise.race([operation, deadline]);
  } finally {
    window.clearTimeout(timer);
    controller.abort();
  }
};

/** Keep a known update under the splash until it is installed or explicitly deferred. */
export const checkForAppUpdate = (): Promise<"ready" | "reloading"> => {
  if (updateCheckPromise) return updateCheckPromise;
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) {
    updateCheckPromise = Promise.resolve("ready");
    return updateCheckPromise;
  }

  updateCheckPromise = (async (): Promise<"ready" | "reloading"> => {
    const currentBuild = document.querySelector<HTMLMetaElement>('meta[name="noma-build-id"]')?.content;
    if (!currentBuild || document.documentElement.dataset.nomaUpdateHandoff === "true") return "ready";
    const launchStartedAt = Number(document.documentElement.dataset.nomaLaunchStartedAt) || Date.now();
    let newerReleaseKnown = false;

    for (;;) {
      showUpdateStatus("Checking for updates…");
      // The check gets its own time budget after the entry bundle has loaded.
      // A slow bundle download must not consume the update installation window.
      const controller = new AbortController();
      let timer = 0;
      let buildId: string;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => { controller.abort(); reject(new Error("Version check timed out.")); }, VERSION_CHECK_TIMEOUT_MS);
        });
        buildId = await Promise.race([
          (async () => {
            const response = await fetch("/version.json", { cache: "no-store", signal: controller.signal });
            if (!response.ok) throw new Error("Version check failed.");
            const version = await response.json();
            if (typeof version.buildId !== "string" || !version.buildId) throw new Error("Invalid app version.");
            return version.buildId as string;
          })(),
          timeout,
        ]);
      } catch {
        // Offline launch remains available when no newer release is known.
        if (newerReleaseKnown && await chooseAfterUpdateFailure() === "retry") continue;
        showUpdateStatus("");
        return "ready";
      } finally {
        window.clearTimeout(timer);
        controller.abort();
      }

      showUpdateProgress(8);
      if (buildId === currentBuild) {
        // First install also provisions offline support without reloading.
        void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" })
          .then((registration) => registration.update()).catch(() => undefined);
        showUpdateStatus("");
        return "ready";
      }

      showUpdateStatus("Updating Noma…");
      newerReleaseKnown = true;
      showUpdateProgress(12);
      try {
        await installBuild(buildId);
        const progress = document.querySelector<HTMLElement>('#startup-splash [role="progressbar"]');
        // The new document validates this marker against its own build ID.
        // If storage is blocked, offer an explicit choice instead of looping.
        sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({
          buildId,
          startedAt: launchStartedAt,
          savedAt: Date.now(),
          progress: Math.max(15, Number(progress?.getAttribute("aria-valuenow")) || 4),
          top: progress?.style.top || "",
        }));
        showUpdateStatus("Opening the update…");
        showUpdateProgress(15);
        window.location.reload();
        return "reloading";
      } catch {
        if (await chooseAfterUpdateFailure() === "offline") {
          showUpdateStatus("");
          return "ready";
        }
        // Retry the version check too: a newer release may have been deployed
        // while this download was in progress.
      }
    }
  })();
  return updateCheckPromise;
};
