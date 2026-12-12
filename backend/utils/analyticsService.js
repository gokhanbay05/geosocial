const BOT_REGEX =
  /bot|crawl|spider|slurp|facebookexternalhit|linkedinbot|whatsapp|telegrambot|twitterbot|discordbot|slackbot|headless|lighthouse|pagespeed|pingdom|uptime|curl|wget|python-requests|go-http-client|axios|postman/i;

const PRIVATE_IP_REGEX =
  /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.|::1$|fc00:|fd00:|fe80:|localhost)/i;

const geoCache = new Map();
const GEO_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const pendingSessions = new Map();
const sentSessionIds = new Map();
const SESSION_DEBOUNCE_MS = 25 * 1000;
const SENT_TTL_MS = 60 * 60 * 1000;

function cleanupExpired() {
  const now = Date.now();
  for (const [ip, entry] of geoCache.entries()) {
    if (now - entry.ts > GEO_CACHE_TTL_MS) geoCache.delete(ip);
  }
  for (const [sid, ts] of sentSessionIds.entries()) {
    if (now - ts > SENT_TTL_MS) sentSessionIds.delete(sid);
  }
}

export function isBotUserAgent(ua = "") {
  return !ua || BOT_REGEX.test(ua);
}

export function extractClientIp(req) {
  // Vercel rewrite -> Render (Cloudflare) akışında cf-connecting-ip Vercel'in kendi IP'si olur;
  // gerçek ziyaretçi IP'si x-vercel-forwarded-for veya x-forwarded-for ilk elemanında gelir.
  const headerCandidates = [
    req.headers["x-vercel-forwarded-for"],
    req.headers["x-forwarded-for"],
    req.headers["cf-connecting-ip"],
    req.headers["true-client-ip"],
    req.headers["x-real-ip"],
  ];

  for (const raw of headerCandidates) {
    if (!raw || typeof raw !== "string") continue;
    const first = raw.split(",")[0]?.trim().replace(/^::ffff:/, "");
    if (first && !PRIVATE_IP_REGEX.test(first)) {
      return first;
    }
  }

  return (req.ip || req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
}

function parseUserAgent(ua = "") {
  let os = "Bilinmiyor";
  if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Mac OS X|Macintosh/i.test(ua)) os = "macOS";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Linux/i.test(ua)) os = "Linux";

  let device = "Masaüstü";
  if (/iPad|Tablet/i.test(ua)) device = "Tablet";
  else if (/Mobile|iPhone|Android/i.test(ua)) device = "Mobil";

  let browser = "Bilinmiyor";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = "Safari";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";

  return { os, device, browser };
}

async function lookupGeoIp(ip) {
  if (!ip || PRIVATE_IP_REGEX.test(ip)) {
    return {
      city: "Yerel Ağ",
      region: "",
      country: "Local",
      isp: "Localhost / LAN",
      org: "",
      asn: "",
      flags: [],
    };
  }

  const cached = geoCache.get(ip);
  if (cached && Date.now() - cached.ts < GEO_CACHE_TTL_MS) {
    return cached.data;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,countryCode,regionName,city,isp,org,as,mobile,proxy,hosting`,
      { signal: controller.signal }
    );
    clearTimeout(timer);

    if (!res.ok) throw new Error(`GeoIP HTTP ${res.status}`);
    const json = await res.json();
    if (json.status !== "success") throw new Error("GeoIP failed");

    const flags = [];
    if (json.mobile) flags.push("Mobil Ağ");
    if (json.proxy) flags.push("VPN/Proxy");
    if (json.hosting) flags.push("Veri Merkezi/Sunucu");

    const data = {
      city: json.city || "Bilinmiyor",
      region: json.regionName || "",
      country: json.country || "Bilinmiyor",
      countryCode: json.countryCode || "",
      isp: json.isp || "Bilinmiyor",
      org: json.org || "",
      asn: json.as || "",
      flags,
    };

    geoCache.set(ip, { ts: Date.now(), data });
    return data;
  } catch {
    return {
      city: "Bilinmiyor",
      region: "",
      country: "Bilinmiyor",
      isp: "Sorgulanamadı",
      org: "",
      asn: "",
      flags: [],
    };
  }
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDuration(seconds = 0) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} sn`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m} dk ${rem} sn` : `${m} dk`;
}

function formatOffset(ms = 0) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const s = String(totalSec % 60).padStart(2, "0");
  return `+${m}:${s}`;
}

function buildEmailContent(session, geo, uaInfo, ip) {
  const projectName = session.project || "GeoSocial";
  const headerBg = projectName === "GeoSocial" ? "#111827" : "#0f172a";
  const locationParts = [geo.city, geo.region, geo.country].filter(Boolean);
  const locationText = locationParts.join(", ") || "Bilinmiyor";
  const orgText =
    geo.org && geo.org !== geo.isp
      ? `${geo.isp} / ${geo.org}`
      : geo.isp || "Bilinmiyor";
  const durationText = formatDuration(session.durationSec);
  const sourceLabel = session.source
    ? session.source.toUpperCase()
    : session.referrer
    ? session.referrer
    : "Doğrudan (Direct)";

  const visitBadge =
    session.visitCount > 1
      ? `Tekrar ziyaret (${session.visitCount}. gelişi${
          session.previousVisitAt
            ? ` · Önceki: ${new Date(session.previousVisitAt).toLocaleString("tr-TR", {
                timeZone: "Europe/Istanbul",
              })}`
            : ""
        })`
      : "İlk ziyaret";

  const subjectSource = session.source
    ? ` · ${session.source.toUpperCase()}`
    : "";
  const subject = `[${projectName}] ${geo.city || "Yeni Ziyaret"} · ${orgText.slice(
    0,
    28
  )} (${durationText}${subjectSource})`;

  const events = Array.isArray(session.events) ? session.events.slice(0, 60) : [];
  const timelineRows =
    events.length > 0
      ? events
          .map(
            (ev) => `
        <tr>
          <td style="padding:6px 10px;border-bottom:1px solid #eee;color:#666;font-family:monospace;white-space:nowrap;">${escapeHtml(
            formatOffset(ev.offsetMs)
          )}</td>
          <td style="padding:6px 10px;border-bottom:1px solid #eee;font-weight:600;color:#222;white-space:nowrap;">${escapeHtml(
            ev.type
          )}</td>
          <td style="padding:6px 10px;border-bottom:1px solid #eee;color:#333;">${escapeHtml(
            ev.detail || "-"
          )}</td>
        </tr>`
          )
          .join("")
      : `<tr><td colspan="3" style="padding:10px;color:#888;">Ek aksiyon kaydedilmedi.</td></tr>`;

  const flagsHtml =
    geo.flags && geo.flags.length > 0
      ? `<span style="background:#fef3c7;color:#92400e;padding:2px 6px;border-radius:4px;font-size:12px;margin-left:6px;">${escapeHtml(
          geo.flags.join(" · ")
        )}</span>`
      : "";

  const html = `
  <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:680px;margin:0 auto;color:#111;line-height:1.5;">
    <div style="background:${headerBg};color:#fff;padding:18px 22px;border-radius:10px 10px 0 0;">
      <div style="font-size:12px;opacity:0.75;text-transform:uppercase;letter-spacing:0.6px;">${escapeHtml(
        projectName
      )} Ziyaret Özeti</div>
      <div style="font-size:20px;font-weight:700;margin-top:4px;">${escapeHtml(
        locationText
      )} — ${escapeHtml(durationText)}</div>
    </div>

    <div style="border:1px solid #e5e7eb;border-top:none;padding:20px 22px;border-radius:0 0 10px 10px;background:#fff;">
      <h3 style="margin:0 0 10px;font-size:14px;color:#4b5563;text-transform:uppercase;">Ziyaretçi Profili</h3>
      <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:20px;">
        <tr><td style="padding:5px 0;color:#6b7280;width:155px;">Kaynak / Referrer</td><td style="padding:5px 0;font-weight:600;">${escapeHtml(sourceLabel)}</td></tr>
        <tr><td style="padding:5px 0;color:#6b7280;">Ziyaret Durumu</td><td style="padding:5px 0;">${escapeHtml(visitBadge)}</td></tr>
        <tr><td style="padding:5px 0;color:#6b7280;">Konum</td><td style="padding:5px 0;">${escapeHtml(locationText)}</td></tr>
        <tr><td style="padding:5px 0;color:#6b7280;">ISP / Kurum</td><td style="padding:5px 0;font-weight:600;">${escapeHtml(orgText)}${flagsHtml}</td></tr>
        ${
          geo.asn
            ? `<tr><td style="padding:5px 0;color:#6b7280;">ASN</td><td style="padding:5px 0;color:#4b5563;">${escapeHtml(geo.asn)}</td></tr>`
            : ""
        }
        <tr><td style="padding:5px 0;color:#6b7280;">IP Adresi</td><td style="padding:5px 0;font-family:monospace;">${escapeHtml(ip || "Bilinmiyor")}</td></tr>
        <tr><td style="padding:5px 0;color:#6b7280;">Cihaz / OS / Tarayıcı</td><td style="padding:5px 0;">${escapeHtml(
          `${uaInfo.device} · ${uaInfo.os} · ${uaInfo.browser}`
        )}</td></tr>
        <tr><td style="padding:5px 0;color:#6b7280;">Ekran / Dil / Saat</td><td style="padding:5px 0;">${escapeHtml(
          `${session.screen || "-"} · ${session.language || "-"} · ${
            session.timezone || "-"
          }`
        )}</td></tr>
        <tr><td style="padding:5px 0;color:#6b7280;">Giriş Sayfası</td><td style="padding:5px 0;font-family:monospace;">${escapeHtml(
          session.landingPath || "/"
        )}</td></tr>
        <tr><td style="padding:5px 0;color:#6b7280;">Sitede Kalma Süresi</td><td style="padding:5px 0;font-weight:600;">${escapeHtml(
          durationText
        )}</td></tr>
      </table>

      <h3 style="margin:0 0 10px;font-size:14px;color:#4b5563;text-transform:uppercase;">Yapılan İşlemler (${events.length})</h3>
      <table style="width:100%;border-collapse:collapse;font-size:13px;border:1px solid #eee;">
        <thead>
          <tr style="background:#f9fafb;text-align:left;">
            <th style="padding:7px 10px;border-bottom:1px solid #e5e7eb;width:70px;">Süre</th>
            <th style="padding:7px 10px;border-bottom:1px solid #e5e7eb;width:120px;">Tür</th>
            <th style="padding:7px 10px;border-bottom:1px solid #e5e7eb;">Detay</th>
          </tr>
        </thead>
        <tbody>${timelineRows}</tbody>
      </table>

      <div style="margin-top:16px;font-size:11px;color:#9ca3af;">
        Oturum ID: ${escapeHtml(session.sessionId)} · Ziyaretçi ID: ${escapeHtml(
    session.visitorId || "-"
  )}
      </div>
    </div>
  </div>`;

  return { subject, html };
}

async function sendResendEmail(subject, html) {
  const apiKey = process.env.RESEND_API_KEY;
  const toEmail = process.env.ANALYTICS_NOTIFY_EMAIL;
  const fromEmail =
    process.env.ANALYTICS_FROM_EMAIL || "GeoSocial Analytics <onboarding@resend.dev>";

  if (!apiKey || !toEmail) {
    return false;
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [toEmail],
        subject,
        html,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error("[Analytics] Resend error:", res.status, errText);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[Analytics] Resend network error:", err.message);
    return false;
  }
}

export function queueSessionSummary(payload, req) {
  cleanupExpired();

  const rawProject = String(payload?.project || "").trim().slice(0, 40);
  const isRelayed = Boolean(rawProject && rawProject !== "GeoSocial");
  const ua =
    (isRelayed && typeof payload?.forwardedUa === "string"
      ? payload.forwardedUa
      : req.headers["user-agent"]) || "";
  if (isBotUserAgent(ua)) return;

  const sessionId = String(payload?.sessionId || "").trim().slice(0, 80);
  if (!sessionId) return;
  if (sentSessionIds.has(sessionId)) return;

  const ip =
    isRelayed && typeof payload?.forwardedIp === "string" && payload.forwardedIp.trim()
      ? payload.forwardedIp.trim().slice(0, 64)
      : extractClientIp(req);
  const existing = pendingSessions.get(sessionId);

  if (existing?.timer) {
    clearTimeout(existing.timer);
  }

  const mergedEvents = Array.isArray(payload.events)
    ? payload.events.slice(0, 60)
    : existing?.session?.events || [];

  const session = {
    project: rawProject || "GeoSocial",
    sessionId,
    visitorId: String(payload.visitorId || "").slice(0, 64),
    visitCount: Number(payload.visitCount) || 1,
    previousVisitAt: payload.previousVisitAt || null,
    source: String(payload.source || "").slice(0, 64),
    referrer: String(payload.referrer || "").slice(0, 200),
    landingPath: String(payload.landingPath || "/").slice(0, 200),
    screen: String(payload.screen || "").slice(0, 32),
    language: String(payload.language || "").slice(0, 32),
    timezone: String(payload.timezone || "").slice(0, 64),
    durationSec: Math.max(
      Number(payload.durationSec) || 0,
      existing?.session?.durationSec || 0
    ),
    events: mergedEvents,
  };

  const delayMs = isRelayed && payload?.immediate ? 0 : SESSION_DEBOUNCE_MS;

  const timer = setTimeout(async () => {
    pendingSessions.delete(sessionId);
    if (sentSessionIds.has(sessionId)) return;
    sentSessionIds.set(sessionId, Date.now());

    const geo = await lookupGeoIp(ip);
    const uaInfo = parseUserAgent(ua);
    const { subject, html } = buildEmailContent(session, geo, uaInfo, ip);
    await sendResendEmail(subject, html);
  }, delayMs);

  pendingSessions.set(sessionId, { session, timer });
}
