// Selbst gehostete Fassung: derselbe Worker, betrieben von Node 22 statt von
// Cloudflare. Der Worker sieht nur `fetch(request, env, ctx)`; alles, was
// Cloudflare sonst bereitstellt (KV, Ratelimit, statische Dateien), gibt es
// hier als kleine Nachbildungen. Mail-Eingang gibt es in dieser Fassung nicht
// (Cloudflare Email Routing) — MAIL_IN bleibt "off".
//
// Betrieb: node server/index.js   (PORT, DATA_DIR, plus die Variablen aus wrangler.toml als Umgebung)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import zlib from "node:zlib";
import worker from "../src/index.js";
import { VERSION } from "../src/version.js";
import { createLimiter } from "./ratelimit.js";
import { startUpdateCheck } from "./update.js";
import { createAdmin } from "./admin.js";
import { createMetrics, privateSource } from "./metrics.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");
const DATA = process.env.DATA_DIR || path.join(ROOT, "data");
const PORT = Number(process.env.PORT || 8080);
fs.mkdirSync(path.join(DATA, "kv"), { recursive: true });

// ── KV-Nachbildung: eine JSON-Datei je Schlüssel, Ablauf im Inhalt ────────────
const kvFile = (k) => path.join(DATA, "kv", encodeURIComponent(k) + ".json");
const RESULTS = {
  async get(k) {
    try {
      const j = JSON.parse(fs.readFileSync(kvFile(k), "utf8"));
      if (j.exp && j.exp < Date.now()) { fs.rmSync(kvFile(k), { force: true }); return null; }
      return j.v;
    } catch { return null; }
  },
  async put(k, v, opts = {}) {
    const exp = opts.expirationTtl ? Date.now() + opts.expirationTtl * 1000 : null;
    fs.writeFileSync(kvFile(k), JSON.stringify({ v, exp }));
  },
};
// Abgelaufene Ergebnisse einmal am Tag wegräumen.
setInterval(() => {
  for (const f of fs.readdirSync(path.join(DATA, "kv"))) {
    try { const j = JSON.parse(fs.readFileSync(path.join(DATA, "kv", f), "utf8")); if (j.exp && j.exp < Date.now()) fs.rmSync(path.join(DATA, "kv", f)); } catch { /* egal */ }
  }
}, 86400 * 1000).unref();

// ── Ratelimit-Nachbildung: 10 je Minute und 150 je Tag je Schlüssel, im Speicher (server/ratelimit.js) ──
// Sicherheitsprüfung 16.10.2026: zusätzlich zur Minutengrenze eine Tagesgrenze und ein gemeinsames Tagesbudget für urlscan.
const SCANS_PER_DAY = Number(process.env.SCANS_PER_DAY || 200);
const CHECK_LIMIT_CFG = { perMinute: Number(process.env.PER_MINUTE || 10), perDay: Number(process.env.PER_DAY || 150) };
const CHECK_LIMIT = createLimiter(CHECK_LIMIT_CFG);
// Client API v1: per installation and per IP (the worker hashes the keys with the day).
const V1_CFG = { perMinute: Number(process.env.V1_PER_MINUTE || 60), perDay: Number(process.env.V1_PER_DAY || 3000) };
const V1_LIMIT = createLimiter(V1_CFG);
const V1_IP_LIMIT = createLimiter({ perMinute: Number(process.env.V1_IP_PER_MINUTE || 120), perDay: Number(process.env.V1_IP_PER_DAY || 10000) });
const SCAN_BUDGET = {
  take() {
    const d = new Date().toISOString().slice(0, 10);
    const t = stats[d] || (stats[d] = { requests: 0, checks: 0, results: 0, rejected: 0, errors: 0, bytesIn: 0, bytesOut: 0 });
    if ((t.scans || 0) >= SCANS_PER_DAY) return false;
    t.scans = (t.scans || 0) + 1; statsDirty = true;
    return true;
  },
};

// ── Statische Dateien ─────────────────────────────────────────────────────────
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".shortcut": "application/octet-stream" };
const ASSETS = {
  async fetch(req) {
    const u = new URL(req.url);
    let p = decodeURIComponent(u.pathname);
    if (p.endsWith("/")) p += "index.html";
    const file = path.normalize(path.join(PUBLIC, p));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      const nf = path.join(PUBLIC, "404.html");
      return new Response(fs.existsSync(nf) ? fs.readFileSync(nf) : "not found", { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
    }
    const ext = path.extname(file).toLowerCase();
    return new Response(fs.readFileSync(file), { headers: { "content-type": MIME[ext] || "application/octet-stream", "cache-control": ext === ".html" ? "no-cache" : "public, max-age=600" } });
  },
};

// Versionsstempel für style/app/theme: ändert sich mit dem Inhalt, damit kein Handy eine alte Fassung aus dem Cache zieht.
const ASSET_VER = crypto.createHash("sha1").update(["style.css","app.js","theme.js","admin.js"].map((f) => { try { return fs.readFileSync(path.join(PUBLIC, f)); } catch { return ""; } }).join("")).digest("hex").slice(0, 8);
const UPDATE_INFO = {};
const env = {
  ASSET_VER,
  SITE_NAME: process.env.SITE_NAME || "Linkwache",
  // Öffentliche Adresse (canonical, hreflang, og:url, Links in Telegram/Mail). PUBLIC_URL hat Vorrang, SITE_URL ist der alte Name.
  SITE_URL: (process.env.PUBLIC_URL || process.env.SITE_URL || `http://localhost:${PORT}`).replace(/\/+$/, ""),
  PAYPAL_ME: process.env.PAYPAL_ME || "",
  PAYPAL_MAIL: process.env.PAYPAL_MAIL || "",
  CONTACT_MAIL: process.env.CONTACT_MAIL || "",
  LEGAL_NAME: process.env.LEGAL_NAME || "", LEGAL_STREET: process.env.LEGAL_STREET || "", LEGAL_CITY: process.env.LEGAL_CITY || "", LEGAL_PLACE: process.env.LEGAL_PLACE || "",
  TELEGRAM_BOT: process.env.TELEGRAM_BOT || "",
  MAIL_IN: process.env.MAIL_IN || "off",
  SAFE_BROWSING_KEY: process.env.SAFE_BROWSING_KEY || "",
  URLSCAN_KEY: process.env.URLSCAN_KEY || "",
  URLHAUS_KEY: process.env.URLHAUS_KEY || "",
  TELEGRAM_TOKEN: process.env.TELEGRAM_TOKEN || "",
  TELEGRAM_SECRET: process.env.TELEGRAM_SECRET || "",
  RESULTS, CHECK_LIMIT, V1_LIMIT, V1_IP_LIMIT, ASSETS, SCAN_BUDGET,
  UPDATE_INFO,
};
// Aggregated usage metrics (data/metrics.json + data/visitors-today.json, contract dienst-stats/1 rev. 2): counters per
// hour and day split by origin (ext/own/mon), no addresses, no links. OWN_NETS (environment) adds own networks.
const metrics = createMetrics({ dataDir: DATA, ownNets: process.env.OWN_NETS || "" });
// A check is counted for the origin of the request that caused it (also when it finishes in the background).
const requestOrigin = new AsyncLocalStorage();
env.METRICS = { work: (w) => metrics.work({ ...w, org: requestOrigin.getStore()?.org }) };

const UPDATE_ENABLED = (process.env.UPDATE_CHECK || "on") !== "off";
const admin = createAdmin({ token: process.env.ADMIN_TOKEN || "", dataDir: DATA, version: VERSION, info: UPDATE_INFO, checkEnabled: UPDATE_ENABLED });

const SECURITY = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy": "default-src 'self'; img-src 'self' https://urlscan.io data:; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'",
};

// ── Zähler je Tag (keine Adressen, keine Links): Anfragen, Prüfungen, Abweisungen, Bytes ──
// Liegt in data/stats.json; die Antwort auf „wie viel läuft hier eigentlich?" ohne Zugriffslog.
const STATS_FILE = path.join(DATA, "stats.json");
let stats = {};
try { stats = JSON.parse(fs.readFileSync(STATS_FILE, "utf8")); } catch { /* frisch */ }
let statsDirty = false;
function count(kind, bytesIn, bytesOut) {
  const d = new Date().toISOString().slice(0, 10);
  const t = stats[d] || (stats[d] = { requests: 0, checks: 0, results: 0, rejected: 0, errors: 0, bytesIn: 0, bytesOut: 0 });
  t.requests++; t.bytesIn += bytesIn; t.bytesOut += bytesOut;
  if (kind) t[kind] = (t[kind] || 0) + 1;
  statsDirty = true;
}
function flushStats() {
  if (!statsDirty) return;
  statsDirty = false;
  for (const d of Object.keys(stats)) if (Date.now() - Date.parse(d) > 400 * 86400 * 1000) delete stats[d];
  try { fs.writeFileSync(STATS_FILE, JSON.stringify(stats, null, 1)); } catch (e) { console.error("stats", String(e).slice(0, 100)); }
}
setInterval(() => { flushStats(); metrics.flush(); }, 60 * 1000).unref();
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { flushStats(); metrics.flush(); process.exit(0); });

// ── GET /api/stats: the usage metrics for the operator (and the operator's own dashboards) ─────────────────────
// Read-only token STATS_TOKEN (or ADMIN_TOKEN). Through the reverse proxy only from a private/Tailscale address
// (X-Real-IP), unless STATS_PUBLIC=on. Disabled (404) without any token.
const STATS_TOKENS = [process.env.STATS_TOKEN, process.env.ADMIN_TOKEN].filter((x) => x && String(x).length >= 16);
const STATS_PUBLIC = process.env.STATS_PUBLIC === "on";
const STATS_LIMIT = createLimiter({ perMinute: 30, perDay: 5000 });
const sameKey = (a, b) => crypto.timingSafeEqual(crypto.createHash("sha256").update(String(a)).digest(), crypto.createHash("sha256").update(String(b)).digest());
async function statsResponse(req, ip) {
  const head = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  const out = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: head });
  if (!STATS_TOKENS.length) return out({ error: "not found" }, 404);
  if (req.method !== "GET") return out({ error: "method" }, 405);
  if (!STATS_PUBLIC && !privateSource(req.headers.get("x-real-ip"))) return out({ error: "forbidden" }, 403);
  if (!(await STATS_LIMIT.limit({ key: "st:" + crypto.createHash("sha256").update(ip).digest("hex").slice(0, 32) })).success) return out({ error: "rate" }, 429);
  const m = /^Bearer (.+)$/.exec(req.headers.get("authorization") || "");
  if (!m || !STATS_TOKENS.some((t) => sameKey(m[1], t))) return out({ error: "unauthorized" }, 401);
  const u = new URL(req.url);
  const today = new Date().toISOString().slice(0, 10);
  const legacy = Object.keys(stats).sort().map((d) => ({ d, requests: stats[d].requests || 0 }));
  const snap = metrics.snapshot({ hours: u.searchParams.get("hours"), days: u.searchParams.get("days"), archive: u.searchParams.get("archive") === "1", legacy });
  return out({
    schema: "dienst-stats/1", service: "linkwache", version: VERSION, work_unit: "check",
    ...snap,
    limits: {
      per_minute: CHECK_LIMIT_CFG.perMinute, per_day: CHECK_LIMIT_CFG.perDay,
      v1_per_minute: V1_CFG.perMinute, v1_per_day: V1_CFG.perDay,
      scan_budget_per_day: SCANS_PER_DAY, scans_today: stats[today]?.scans || 0,
    },
    legacy_days: legacy,
  });
}

// Textantworten ab 1 KB gzip-komprimiert ausliefern (der DSM-Proxy komprimiert nicht).
const COMPRESSIBLE = /^(text\/|application\/(json|javascript|manifest\+json)|image\/svg)/;

// Hostnamen der früheren öffentlichen Adresse(n), kommagetrennt (linkwache.env). Leer = keine Umleitung.
const LEGACY_HOSTS = new Set(String(process.env.LEGACY_HOSTS || "").split(/[\s,;]+/).map((h) => h.trim().toLowerCase().replace(/\.$/, "")).filter(Boolean));
// Nur diese Seiten werden umgeleitet (GET/HEAD). Nie /api/*, /telegram, /admin oder Dateien.
const PAGE_PATHS = /^\/(?:|index\.html|download(?:\/|\.html)?|impressum(?:\.html|\/)?|datenschutz(?:\.html|\/)?|kurzbefehl\.html|share|r\/[A-Za-z0-9_-]{1,32})$/;

/** Ziel der Umleitung für eine Seite unter einer alten Adresse, sonst "". */
function legacyRedirect(method, host, url, legacy = LEGACY_HOSTS, site = env.SITE_URL) {
  if (!legacy.size || !["GET", "HEAD"].includes(method) || !/^https:\/\//.test(site)) return "";
  const h = String(host || "").toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  if (!legacy.has(h)) return "";
  let target;
  try { target = new URL(site); } catch { return ""; }
  if (h === target.hostname.toLowerCase()) return "";
  const pathOnly = String(url || "/").split("?")[0];
  if (!PAGE_PATHS.test(pathOnly)) return "";
  return target.origin + target.pathname.replace(/\/+$/, "") + (String(url || "/").startsWith("/") ? url : "/" + url);
}

http.createServer(async (req, res) => {
  const t0 = process.hrtime.bigint();
  try {
    // Größe beim LESEN begrenzen — vorher wurde alles in den Speicher geholt und erst dann geprüft (300 MB = Absturz).
    const MAX = 64 * 1024;
    if (Number(req.headers["content-length"] || 0) > MAX) { res.writeHead(413, SECURITY).end(); req.destroy(); return; }
    const chunks = []; let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX) { res.writeHead(413, SECURITY).end(); req.destroy(); return; }
      chunks.push(c);
    }
    const body = chunks.length ? Buffer.concat(chunks) : null;
    // Hinter dem DSM-Proxy: X-Real-IP setzt der Proxy selbst. X-Forwarded-For HÄNGT nur an — der ERSTE Eintrag
    // kommt vom Absender und hebelte die Grenze aus. IPv6 zählt je /64.
    // rawIp stays untouched for the own-network test of the usage figures; the counting key is the /64.
    const rawIp = String(req.headers["x-real-ip"] || "").trim() || req.socket.remoteAddress || "0";
    let ip = rawIp;
    if (ip.includes(":")) ip = ip.split(":").slice(0, 4).join(":") + "::/64";
    const reqPath = req.url.split("?")[0], reqUa = req.headers["user-agent"] || "", reqClient = String(req.headers["x-linkwache-client"] || "");
    const org = metrics.origin({ path: reqPath, ua: reqUa, rawAddr: rawIp, client: reqClient });
    const seen = (status, extra = {}) => metrics.request({ path: reqPath, ua: reqUa, status, ms: Number(process.hrtime.bigint() - t0) / 1e6, addr: ip, rawAddr: rawIp, client: reqClient, org, ...extra });
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    headers.set("cf-connecting-ip", ip);
    const proto = String(req.headers["x-forwarded-proto"] || "http");
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost");
    // Alte Adresse (LEGACY_HOSTS): nur HTML-Seiten auf die öffentliche Adresse umleiten. Die API, der Telegram-Webhook
    // und alle Dateien bleiben unter der alten Adresse erreichbar — installierte Apps sprechen sie dort an.
    const legacyTarget = legacyRedirect(req.method, host, req.url);
    if (legacyTarget) {
      res.writeHead(301, { ...SECURITY, location: legacyTarget, "cache-control": "max-age=3600" });
      res.end();
      seen(301);
      return;
    }
    // Kommt jemand über http (Port 80 am Reverse-Proxy), schicken wir ihn auf die https-Adresse.
    if (req.headers["x-forwarded-proto"] === "http" && env.SITE_URL.startsWith("https://") && !req.url.startsWith("/api/health")) {
      res.writeHead(["GET", "HEAD"].includes(req.method) ? 301 : 308, { ...SECURITY, location: env.SITE_URL + req.url });
      res.end();
      seen(301);
      return;
    }
    const request = new Request(`${proto}://${host}${req.url}`, { method: req.method, headers, body: body && !["GET", "HEAD"].includes(req.method) ? body : undefined });
    const tasks = [];
    const ctx = { waitUntil: (p) => tasks.push(p), passThroughOnException() {} };
    const r = await requestOrigin.run({ org }, async () => (request.url && new URL(request.url).pathname === "/api/stats"
      ? await statsResponse(request, ip)
      : (await admin.handle(request, env)) || (await worker.fetch(request, env, ctx))));
    const out = Object.fromEntries(r.headers.entries());
    let buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 1024 && COMPRESSIBLE.test(out["content-type"] || "") && /\bgzip\b/.test(String(req.headers["accept-encoding"] || ""))) {
      buf = zlib.gzipSync(buf);
      out["content-encoding"] = "gzip";
      out["vary"] = [out["vary"], "accept-encoding"].filter(Boolean).join(", ");
      delete out["content-length"];
    }
    res.writeHead(r.status, { ...SECURITY, ...out });
    res.end(buf);
    const p = req.url.split("?")[0];
    count(r.status === 429 ? "rejected" : r.status >= 500 ? "errors" : p === "/api/check" ? "checks" : p === "/api/v1/check" ? "v1" : p.startsWith("/r/") ? "results" : "", body ? body.length : 0, buf.length);
    seen(r.status, { path: p, bytesIn: body ? body.length : 0, bytesOut: buf.length });
    await Promise.allSettled(tasks);
  } catch (e) {
    console.error(new Date().toISOString(), "fehler", String(e).slice(0, 300));
    try { res.writeHead(500, { "content-type": "text/plain" }).end("Interner Fehler"); } catch { /* zu spät */ }
  }
}).listen(PORT, "0.0.0.0", () => console.log(`Linkwache (selbst gehostet) auf :${PORT}, Daten in ${DATA}, Seite ${env.SITE_URL}`));

startUpdateCheck(UPDATE_INFO, { current: VERSION, repo: process.env.UPDATE_REPO || "robeertm/linkwache", enabled: UPDATE_ENABLED, token: process.env.UPDATE_GITHUB_TOKEN || "", cacheFile: path.join(DATA, "release-cache.json") });
