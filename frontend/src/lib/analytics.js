const API_BASE = import.meta.env.PROD
  ? "/api"
  : import.meta.env.VITE_API_URL || "http://localhost:5000/api";

const OPTOUT_KEY = "site_analytics_optout";
const VISITOR_KEY = "site_analytics_visitor_id";
const VISIT_COUNT_KEY = "site_analytics_visit_count";
const LAST_VISIT_KEY = "site_analytics_last_visit";

const IDLE_FLUSH_MS = 2 * 60 * 1000;
const MAX_EVENTS = 60;

let initialized = false;
let optedOut = false;
let sessionId = "";
let visitorId = "";
let visitCount = 1;
let previousVisitAt = null;
let startedAt = Date.now();
let source = "";
let referrer = "";
let landingPath = "/";
let events = [];
let idleTimer = null;
let hasFlushedOnIdle = false;

function generateId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function handleOptOutParam() {
  try {
    const url = new URL(window.location.href);
    const param = url.searchParams.get("notrack");
    if (param === "1" || param === "true") {
      localStorage.setItem(OPTOUT_KEY, "1");
      url.searchParams.delete("notrack");
      window.history.replaceState({}, "", url.pathname + url.search + url.hash);
    } else if (param === "0" || param === "false") {
      localStorage.removeItem(OPTOUT_KEY);
      url.searchParams.delete("notrack");
      window.history.replaceState({}, "", url.pathname + url.search + url.hash);
    }
    return localStorage.getItem(OPTOUT_KEY) === "1";
  } catch {
    return false;
  }
}

function loadClarity(projectId) {
  if (!projectId || typeof document === "undefined") return;
  if (window.clarity) return;

  (function (c, l, a, r, i, t, y) {
    c[a] =
      c[a] ||
      function () {
        (c[a].q = c[a].q || []).push(arguments);
      };
    t = l.createElement(r);
    t.async = 1;
    t.src = "https://www.clarity.ms/tag/" + i;
    y = l.getElementsByTagName(r)[0];
    if (y && y.parentNode) y.parentNode.insertBefore(t, y);
  })(window, document, "clarity", "script", projectId);
}

async function initClarity() {
  const envId = (import.meta.env.VITE_CLARITY_ID || "").trim();
  if (envId) {
    loadClarity(envId);
    return;
  }
  try {
    const res = await fetch(`${API_BASE}/analytics/config`);
    if (res.ok) {
      const data = await res.json();
      if (data?.clarityProjectId) {
        loadClarity(String(data.clarityProjectId).trim());
        return;
      }
    }
  } catch {
    // Sessizce geç
  }
  loadClarity("zrv3a7wj17");
}

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!hasFlushedOnIdle) {
      hasFlushedOnIdle = true;
      flushSession("idle");
    }
  }, IDLE_FLUSH_MS);
}

export function trackEvent(type, detail = "") {
  if (!initialized || optedOut) return;
  if (events.length >= MAX_EVENTS) return;

  const cleanDetail = String(detail || "").replace(/\s+/g, " ").trim().slice(0, 140);
  const last = events[events.length - 1];
  const offsetMs = Date.now() - startedAt;

  // Arka arkaya birebir aynı event'i 1.5sn içinde tekrarlama
  if (
    last &&
    last.type === type &&
    last.detail === cleanDetail &&
    offsetMs - last.offsetMs < 1500
  ) {
    return;
  }

  events.push({ type, detail: cleanDetail, offsetMs });
  resetIdleTimer();
}

function buildPayload(reason) {
  return {
    sessionId,
    visitorId,
    visitCount,
    previousVisitAt,
    source,
    referrer,
    landingPath,
    screen: `${window.screen?.width || 0}x${window.screen?.height || 0}`,
    language: navigator.language || "",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
    durationSec: Math.max(1, Math.round((Date.now() - startedAt) / 1000)),
    reason,
    events,
  };
}

export function flushSession(reason = "unload") {
  if (!initialized || optedOut) return;

  try {
    const payload = JSON.stringify(buildPayload(reason));
    const url = `${API_BASE}/analytics/session`;

    if (navigator.sendBeacon) {
      const blob = new Blob([payload], { type: "application/json" });
      const queued = navigator.sendBeacon(url, blob);
      if (queued) return;
    }

    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Sessizce geç
  }
}

function handleDocumentClick(e) {
  if (!initialized || optedOut) return;
  const target = e.target?.closest?.("button, a, [role='button'], [data-track]");
  if (!target) return;

  // Hassas input alanlarına asla dokunma
  const tag = target.tagName?.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return;

  const label =
    target.getAttribute("data-track") ||
    target.getAttribute("aria-label") ||
    target.getAttribute("title") ||
    target.innerText ||
    "";

  const clean = label.replace(/\s+/g, " ").trim().slice(0, 80);
  if (clean) {
    trackEvent("Tıklama", clean);
  }
}

function startSession() {
  if (initialized) return;
  initialized = true;

  optedOut = handleOptOutParam();
  if (optedOut) return;

  sessionId = generateId();
  startedAt = Date.now();

  try {
    let storedVisitor = localStorage.getItem(VISITOR_KEY);
    if (!storedVisitor) {
      storedVisitor = generateId();
      localStorage.setItem(VISITOR_KEY, storedVisitor);
    }
    visitorId = storedVisitor;

    const prevCount = Number(localStorage.getItem(VISIT_COUNT_KEY) || "0");
    visitCount = prevCount + 1;
    localStorage.setItem(VISIT_COUNT_KEY, String(visitCount));

    previousVisitAt = localStorage.getItem(LAST_VISIT_KEY) || null;
    localStorage.setItem(LAST_VISIT_KEY, new Date().toISOString());
  } catch {
    visitorId = sessionId;
    visitCount = 1;
  }

  try {
    const params = new URLSearchParams(window.location.search);
    source =
      params.get("src") ||
      params.get("utm_source") ||
      params.get("ref") ||
      "";
  } catch {
    source = "";
  }

  try {
    if (document.referrer) {
      const refUrl = new URL(document.referrer);
      if (refUrl.origin !== window.location.origin) {
        referrer = refUrl.hostname + (refUrl.pathname !== "/" ? refUrl.pathname : "");
      }
    }
  } catch {
    referrer = document.referrer || "";
  }

  landingPath = window.location.pathname + window.location.search;
  trackEvent("Giriş", landingPath);

  document.addEventListener("click", handleDocumentClick, { capture: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushSession("hidden");
    }
  });
  window.addEventListener("pagehide", () => flushSession("pagehide"));

  resetIdleTimer();
  initClarity();
}

let waitingForVisible = false;

export function initAnalytics() {
  if (initialized || waitingForVisible || typeof window === "undefined") return;

  // Safari Top Hit / tarayıcı arka plan ön yüklemelerini (prerender) sayma
  if (document.prerendering || document.visibilityState !== "visible") {
    waitingForVisible = true;
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        document.removeEventListener("visibilitychange", onVisible);
        waitingForVisible = false;
        startSession();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return;
  }

  startSession();
}
