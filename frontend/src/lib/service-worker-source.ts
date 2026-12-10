export const serviceWorkerSource = String.raw`const CACHE_VERSION = "v31";
const STATIC_CACHE = "top-fleet-static-" + CACHE_VERSION;
const PAGE_CACHE = "top-fleet-pages-" + CACHE_VERSION;
const API_CACHE = "top-fleet-api-" + CACHE_VERSION;
const STATIC_EXTENSIONS = /\.(css|js|png|jpg|jpeg|svg|ico|webmanifest|woff2?)$/i;
const OFFLINE_HTML = "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>TOP Fleet offline</title></head><body style='margin:0;min-height:100vh;display:grid;place-items:center;background:#08101d;color:#fff;font-family:sans-serif'><main style='max-width:420px;padding:24px'><h1 style='margin:0 0 8px'>TOP Fleet is offline</h1><p>The last synced copy is still available. Open the app once while online, then search and the saved fleet data stay on this device.</p></main></body></html>";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) =>
      cache.addAll([
        "/manifest.webmanifest",
        "/favicon.ico",
        "/top-logo-full.jpg",
        "/pwa-icon-192.png",
        "/pwa-icon-512.png"
      ]).catch(() => undefined)
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  const keep = new Set([STATIC_CACHE, PAGE_CACHE, API_CACHE]);
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => !keep.has(key)).map((key) => caches.delete(key)));
    await self.clients.claim();
    startDeviceSync();
  })());
});

async function fromCache(cacheName, request) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (!cached || !cached.ok) return undefined;
  const headers = new Headers(cached.headers);
  headers.set("X-Fleet-Cached", "1");
  return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers });
}

function offlinePage() {
  return new Response(OFFLINE_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.status >= 500) {
      const saved = await fromCache(cacheName, request);
      if (saved) return saved;
    }
    if (fresh && fresh.ok) cache.put(request, fresh.clone()).catch(() => undefined);
    return fresh;
  } catch {
    const cached = await fromCache(cacheName, request);
    if (cached) return cached;
    if (request.mode === "navigate") return offlinePage();
    throw new Error("offline");
  }
}

function requestKind(request) {
  const url = new URL(request.url);
  if (request.headers.get("RSC") === "1" || request.headers.get("Next-Router-Prefetch") === "1" || url.searchParams.has("_rsc")) return "rsc";
  return "doc";
}

function savedKey(request) {
  const url = new URL(request.url);
  url.searchParams.delete("_rsc");
  return new Request(url.origin + "/__fleet_page_cache/" + requestKind(request) + url.pathname + url.search);
}

function bodyMatches(kind, response) {
  const type = (response.headers.get("content-type") || "").toLowerCase();
  if (kind === "rsc") return type.includes("text/x-component");
  return type.includes("text/html");
}

async function savedPageFirst(event, request) {
  const cache = await caches.open(PAGE_CACHE);
  const key = savedKey(request);
  const kind = requestKind(request);
  if (kind === "rsc") {
    try {
      const fresh = await fetch(request);
      if (fresh && fresh.ok && bodyMatches(kind, fresh)) cache.put(key, fresh.clone()).catch(() => undefined);
      if (fresh) return fresh;
    } catch {
      const saved = await cache.match(key);
      if (saved && saved.ok && bodyMatches(kind, saved)) return saved;
      throw new Error("offline");
    }
  }
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok && bodyMatches(kind, fresh)) cache.put(key, fresh.clone()).catch(() => undefined);
    if (fresh && fresh.ok) return fresh;
  } catch {
    const saved = await cache.match(key);
    if (saved && saved.ok && bodyMatches(kind, saved)) return saved;
  }
  const cached = await cache.match(key);
  if (cached && cached.ok && bodyMatches(kind, cached)) return cached;
  if (request.mode === "navigate") return offlinePage();
  throw new Error("offline");
}

async function staticAsset(request) {
  const cached = await fromCache(STATIC_CACHE, request);
  if (cached) return cached;
  const fresh = await fetch(request);
  if (fresh && fresh.ok) {
    const cache = await caches.open(STATIC_CACHE);
    cache.put(request, fresh.clone()).catch(() => undefined);
  }
  return fresh;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/service-worker" || url.pathname === "/sw.js") return;
  if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/api/fleet/")) return;

  if (url.pathname.startsWith("/api/")) {
    // Business data is cached by account in IndexedDB, never in a shared HTTP cache.
    return;
  }

  if (url.pathname.startsWith("/_next/static/") || STATIC_EXTENSIONS.test(url.pathname)) {
    event.respondWith(staticAsset(request));
    return;
  }

  if (request.mode === "navigate" || request.headers.get("X-Fleet-Page") === "1" || url.searchParams.has("_rsc") || request.headers.get("RSC") === "1") {
    event.respondWith(savedPageFirst(event, request));
  }
});

const IDB_NAME = "top-fleet";
const IDB_STORE = "copies";
const PLAN_KEY = "__fleet_sync_plan";
const FALLBACK_TARGETS = [
  { url: "/api/dashboard/full?mode=live", cacheKey: "dashboard:live:journey-routes-full-odoo-v11-own-receivable-only" },
  { url: "/api/dashboard/mayet/vehicles", cacheKey: "dashboard:mayet:vehicles" },
  { url: "/api/reports/payment-requests", cacheKey: "reports:payment-requests:odoo-db-v7-approve" },
  { url: "/api/reports/current-location", cacheKey: "reports:current-location-supervised-v2" },
  { url: "/api/reports/current-location-summary", cacheKey: "reports:current-location-summary-supervised-v5" },
  { url: "/api/reports/daily-profit", cacheKey: "reports:daily-profit-v13:latest" },
  { url: "/api/reports/daily-profit", cacheKey: "reports:daily-profit:latest" },
  { url: "/api/dashboard/gps-places", cacheKey: "dashboard:gps-places" }
];
let deviceSyncing = false;
let deviceTimer = 0;

function openCopies() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet(key) {
  const db = await openCopies();
  const row = await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const request = tx.objectStore(IDB_STORE).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return row && row.data;
}

async function idbPutRow(key, data) {
  const db = await openCopies();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put({ key, data, storedAt: new Date().toISOString() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function idbKeys() {
  const db = await openCopies();
  const keys = await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const request = tx.objectStore(IDB_STORE).getAllKeys();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return keys;
}

function savedCopyUrl(url) {
  const parts = String(url || "").split("?");
  const params = new URLSearchParams(parts[1] || "");
  params.delete("refresh");
  const next = params.toString();
  return next ? parts[0] + "?" + next : parts[0];
}

async function devicePlan() {
  const saved = await idbGet(PLAN_KEY);
  if (saved && saved.scope && Array.isArray(saved.targets) && saved.targets.length) return saved;
  const keys = await idbKeys();
  const scopes = Array.from(new Set(keys.map((key) => {
    const match = /^user-v2:[^:]+:/.exec(String(key));
    return match ? match[0] : "";
  }).filter(Boolean)));
  if (scopes.length !== 1) return null;
  return { scope: scopes[0], targets: FALLBACK_TARGETS };
}

async function fetchSaved(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    return await fetch(savedCopyUrl(url), { credentials: "include", cache: "no-store", signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function writeDeviceCopies() {
  if (deviceSyncing) return;
  deviceSyncing = true;
  try {
    const plan = await devicePlan();
    if (!plan) return;
    const targets = plan.targets.slice();
    await Promise.all(Array.from({ length: 3 }, async () => {
      for (let target = targets.shift(); target; target = targets.shift()) {
        try {
          const res = await fetchSaved(target.url);
          if (!res.ok) continue;
          const data = await res.json();
          await idbPutRow(plan.scope + target.cacheKey, data);
        } catch (error) { /* Keep the saved copy already on this device. */ }
      }
    }));
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    windows.forEach((client) => client.postMessage({ type: "fleet-idb-saved" }));
  } finally {
    deviceSyncing = false;
  }
}

function startDeviceSync() {
  if (!deviceTimer) deviceTimer = setInterval(() => { void writeDeviceCopies(); }, 30000);
  return writeDeviceCopies();
}

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type !== "fleet-idb-arm") return;
  event.waitUntil((async () => {
    if (data.plan && data.plan.scope && Array.isArray(data.plan.targets)) await idbPutRow(PLAN_KEY, data.plan);
    await startDeviceSync();
  })());
});

self.addEventListener("sync", (event) => {
  if (event.tag === "fleet-idb") event.waitUntil(writeDeviceCopies());
});

self.addEventListener("periodicsync", (event) => {
  if (event.tag === "fleet-idb") event.waitUntil(writeDeviceCopies());
});`;
