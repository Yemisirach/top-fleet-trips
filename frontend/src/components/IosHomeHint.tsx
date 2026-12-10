"use client";

import { useEffect, useState } from "react";

const DISMISS_KEY = "fleet-ios-home-hint";

function isAppleMobile() {
  const ua = navigator.userAgent;
  const iPhone = /iPhone|iPad|iPod/.test(ua);
  const iPadDesktop = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return iPhone || iPadDesktop;
}

function isStandalone() {
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia("(display-mode: standalone)").matches || nav.standalone === true;
}

export default function IosHomeHint() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(DISMISS_KEY)) return;
    } catch {
      return;
    }
    if (!isAppleMobile() || isStandalone()) return;
    setOpen(true);
  }, []);

  if (!open) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // ignore
    }
    setOpen(false);
  };

  return (
    <div
      role="status"
      style={{
        position: "fixed",
        left: 12,
        right: 12,
        bottom: 12,
        zIndex: 80,
        background: "#08101d",
        color: "#fff",
        border: "1px solid rgba(255,255,255,0.16)",
        borderRadius: 14,
        padding: "14px 14px 12px",
        boxShadow: "0 12px 40px rgba(0,0,0,0.35)",
        fontSize: 14,
        lineHeight: 1.45,
      }}
    >
      <div style={{ fontWeight: 800, marginBottom: 6 }}>Add TOP Fleet to your home screen</div>
      <div style={{ color: "rgba(255,255,255,0.82)" }}>
        iPhone has no install button. Open this page in Safari, tap Share, then Add to Home Screen.
        If that row is missing, scroll the share list and turn it on under Edit Actions.
        Do not add it from Telegram or Chrome.
      </div>
      <button type="button" className="btn" onClick={dismiss} style={{ marginTop: 10 }}>
        Got it
      </button>
    </div>
  );
}
