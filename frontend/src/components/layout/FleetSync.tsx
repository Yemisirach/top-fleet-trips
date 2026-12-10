"use client";

import { useEffect } from "react";
import { storedFleetUser } from "@/lib/scope";
import { armDeviceIndexedDbSync, listenForDeviceCopies, loadLocalFleetDb, syncFleetNow, sessionIsActive, startLiveSync } from "@/lib/api";

export default function FleetSync() {
  useEffect(() => {
    let stopped = false;
    listenForDeviceCopies();
    const refreshSavedCopy = () => {
      if (stopped || window.location.pathname === "/login") return;
      if (!storedFleetUser()) { window.location.replace("/login"); return; }
      void sessionIsActive().then((active) => {
        if (stopped) return;
        if (active) void syncFleetNow({ background: true });
        else window.location.replace("/login");
      });
    };
    const syncOnOpen = () => {
      refreshSavedCopy();
      void startLiveSync();
    };
    const boot = async () => {
      if (window.location.pathname === "/login") return;
      if (!await sessionIsActive()) { window.location.replace("/login"); return; }
      await loadLocalFleetDb();
      if (!stopped) syncOnOpen();
    };
    void boot();
    const timer = window.setInterval(refreshSavedCopy, 30_000);
    const wake = () => {
      if (document.visibilityState === "hidden") { void armDeviceIndexedDbSync(); return; }
      syncOnOpen();
    };
    window.addEventListener("online", syncOnOpen);
    window.addEventListener("focus", syncOnOpen);
    window.addEventListener("pageshow", syncOnOpen);
    document.addEventListener("visibilitychange", wake);
    navigator.serviceWorker?.addEventListener("controllerchange", refreshSavedCopy);
    const checkAccount = () => {
      if (window.location.pathname !== "/login" && !storedFleetUser()) window.location.replace("/login");
    };
    window.addEventListener("storage", checkAccount);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("online", syncOnOpen);
      window.removeEventListener("focus", syncOnOpen);
      window.removeEventListener("pageshow", syncOnOpen);
      document.removeEventListener("visibilitychange", wake);
      navigator.serviceWorker?.removeEventListener("controllerchange", refreshSavedCopy);
      window.removeEventListener("storage", checkAccount);
    };
  }, []);
  return null;
}
