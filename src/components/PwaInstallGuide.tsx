import { t, useLanguage } from "../i18n/language";
import React from "react";
import { createPortal } from "react-dom";
import { Check, Compass, Share, SquarePlus } from "lucide-react";
import { CloseIcon } from "./CloseIcon";
import { GradientPillButton } from "./GradientPillButton";
import { isStandalonePwa } from "../utils/appViewport";
import {
  canOfferInstall, getInstallPlatform, getInstallSnapshot, INSTALL_NUDGE_KEY, INSTALL_NUDGE_SNOOZE_MS,
  isEmbeddedBrowser, isIOSSafari, readInstallSnooze, requestPwaInstall, subscribeInstall,
  type InstallPlatform,
} from "../services/pwaInstall";

type InstallContextValue = {
  available: boolean;
  snoozed: boolean;
  open: boolean;
  installing: boolean;
  openGuide(): void;
  snooze(): void;
};

const InstallContext = React.createContext<InstallContextValue | null>(null);
export const usePwaInstall = () => {
  const context = React.useContext(InstallContext);
  if (!context) throw new Error("usePwaInstall requires PwaInstallProvider.");
  return context;
};

export const PwaInstallProvider: React.FC<React.PropsWithChildren> = ({ children }) => {
  useLanguage();
  const preview = import.meta.env.DEV ? new URLSearchParams(window.location.search).get("installGuide") : null;
  const install = React.useSyncExternalStore(subscribeInstall, getInstallSnapshot);
  const [standalone, setStandalone] = React.useState(() => isStandalonePwa() || document.body.classList.contains("pwa-standalone"));
  const [snoozed, setSnoozed] = React.useState(() => {
    if (preview === "ios" || preview === "android") return false;
    try { return readInstallSnooze(window.localStorage); } catch { return false; }
  });
  const [open, setOpen] = React.useState(preview === "ios");
  const [installing, setInstalling] = React.useState(false);
  const dialogRef = React.useRef<HTMLDivElement>(null);
  const closeRef = React.useRef<HTMLButtonElement>(null);
  const openerRef = React.useRef<HTMLElement | null>(null);

  const platform: InstallPlatform | null = preview === "ios" || preview === "android" ? preview : getInstallPlatform(navigator);
  const embedded = isEmbeddedBrowser(navigator.userAgent);
  const safari = preview === "ios" || isIOSSafari(navigator.userAgent);
  const available = canOfferInstall({ platform, standalone, installed: install.installed, nativePrompt: Boolean(install.prompt), embedded });
  const showGuide = platform === "ios" && available && open;

  React.useEffect(() => {
    const media = window.matchMedia("(display-mode: standalone)");
    const sync = () => setStandalone(isStandalonePwa() || document.body.classList.contains("pwa-standalone"));
    media.addEventListener("change", sync);
    window.addEventListener("pageshow", sync);
    return () => { media.removeEventListener("change", sync); window.removeEventListener("pageshow", sync); };
  }, []);

  const snooze = React.useCallback(() => {
    setSnoozed(true);
    try { localStorage.setItem(INSTALL_NUDGE_KEY, String(Date.now() + INSTALL_NUDGE_SNOOZE_MS)); } catch { /* Still dismiss for this visit. */ }
  }, []);

  const closeGuide = React.useCallback(() => {
    setOpen(false);
    snooze();
  }, [snooze]);

  const openGuide = React.useCallback(async () => {
    if (!available || installing) return;
    if (platform === "android") {
      setInstalling(true);
      // Invoke inside this click's user activation, with no intermediate sheet.
      try {
        const result = await requestPwaInstall();
        if (result === "dismissed") snooze();
      } finally {
        setInstalling(false);
      }
      return;
    }
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
  }, [available, installing, platform, snooze]);

  React.useEffect(() => {
    if (!showGuide) return;
    const background = Array.from(document.body.children)
      .filter((node): node is HTMLElement => node instanceof HTMLElement && !node.contains(dialogRef.current))
      .map((node) => ({ node, inert: node.inert }));
    background.forEach(({ node }) => { node.inert = true; });
    closeRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeGuide(); }
      if (event.key !== "Tab") return;
      const buttons = dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled), a[href]');
      if (!buttons?.length) return;
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      background.forEach(({ node, inert }) => { node.inert = inert; });
      if (openerRef.current?.isConnected) openerRef.current.focus({ preventScroll: true });
    };
  }, [showGuide, closeGuide]);

  const iosSteps = [
    { icon: <Share />, title: "Tap Share" },
    { icon: <SquarePlus />, title: "Tap Add to Home Screen" },
    { icon: <Check />, title: "Tap Add" },
  ];

  return (
    <InstallContext.Provider value={{ available, snoozed, open: showGuide, installing, openGuide, snooze }}>
      {children}
      {showGuide && createPortal(
        <div className="noma-install-overlay" onClick={(event) => { if (event.target === event.currentTarget) closeGuide(); }}>
          <div ref={dialogRef} className="noma-install-sheet" role="dialog" aria-modal="true" aria-labelledby="noma-install-title" aria-describedby="noma-install-description" aria-busy={installing}>
            <button ref={closeRef} className="noma-install-close" type="button" onClick={closeGuide} aria-label="Close installation guide"><CloseIcon /></button>
            <div className="noma-install-heading">
              <img className="noma-install-app-icon" src="/icons/noma-app-icon-180.png" alt="" />
              <div>
                <h2 id="noma-install-title">{t("Give noma a home.")}</h2>
                <p id="noma-install-description">{t("A full-screen space, one tap away.")}</p>
              </div>
            </div>
            {safari ? <ol className="noma-install-steps">
              {iosSteps.map((step, index) => (
                <li key={step.title}>
                  <span className="noma-install-step-icon" aria-hidden="true">{step.icon}</span>
                  <span><span className="noma-install-step-number" aria-hidden="true">{index + 1}.</span> {index === 1
                    ? <>{t("Tap")} <strong>{t("Add to Home Screen")}</strong></>
                    : t(step.title)}</span>
                </li>
              ))}
            </ol> : <p className="noma-install-browser-note"><Compass aria-hidden="true" />{t("Open in Safari to add noma.")}</p>}
            <button className="noma-install-primary" type="button" onClick={closeGuide}>{t("Got it")}</button>
          </div>
        </div>, document.body,
      )}
    </InstallContext.Provider>
  );
};

export const PwaInstallNudge: React.FC<{ active: boolean }> = ({ active }) => {
  const { available, snoozed, open, installing, openGuide, snooze } = usePwaInstall();
  if (!active || !available || snoozed || open) return null;
  return createPortal(
    <aside className="noma-install-nudge" aria-label="Add noma to your Home Screen">
      <img src="/icons/noma-app-icon-180.png" alt="" />
      <div className="noma-install-nudge-copy"><p>{t("A full-screen space, one tap away.")}</p></div>
      <GradientPillButton onClick={() => void openGuide()} disabled={installing} aria-label="Add noma to Home Screen">{installing ? t("Opening…") : t("Add")}</GradientPillButton>
      <button className="noma-install-dismiss" type="button" onClick={snooze} aria-label="Dismiss installation reminder"><span><CloseIcon /></span></button>
    </aside>, document.body,
  );
};
