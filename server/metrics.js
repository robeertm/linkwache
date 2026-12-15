// Usage metrics of the self-hosted build (contract "dienst-stats/1", revision 2): aggregated counters only.
// Never stored: addresses, links, query strings, user agents, chat ids. Every request belongs to one origin
// (ext = real visitors from outside, own = operator and own network, mon = monitoring, tests, bots).
// Visitors from outside are counted once per UTC day with a counting sketch (linear counting over a 65536-bit
// field, keyed hash with a random key per day): the field, the day key and the day are kept in
// data/visitors-today.json for the running day only, deleted at the day change; only the number stays.
// The old all-origin sender number is a set of short keyed hashes in memory (never written).
// Hour buckets are kept 30 days, day buckets 2 years, the thin archive rows forever (data/metrics.json).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const EDGES = [10, 25, 50, 100, 250, 500, 1000, 1500, 2500, 5000, 10000, Infinity];
const HOUR_KEEP_MS = 30 * 86400000;
const DAY_KEEP_MS = 730 * 86400000;
const USERS_MAX = 200000;
const REAL = new Set(["page", "api", "telegram"]);
export const ORGS = ["ext", "own", "mon"];
export const SCHEMA_REV = 2;
export const SKETCH_BITS = 65536;
// Own tools carry one of these tokens in the user agent. The marker only classifies, it never grants a right.
const MARKER_UA = /wk-pruefer|nas-dienstwache|systemlandkarte/i;
// Monitors that send the client header "waechter/<version>" count as monitoring, not as visitors.
const MON_CLIENT = /^waechter\//i;

const BOT_UA = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|monitor|uptime|curl|wget|python|httpx|aiohttp|go-http|java\/|libwww|headless|scan|zgrab|masscan|nmap|nuclei|censys|shodan|expanse|semrush|ahrefs|petal|bytespider|gptbot|claudebot|ccbot/i;
const STATIC_EXT = /\.(css|js|mjs|png|jpe?g|webp|gif|svg|ico|webmanifest|txt|xml|json|woff2?|map|shortcut)$/i;

/** Request group, first match wins (see the contract). */
export function classify(p, ua, status) {
  if (p === "/api/health") return "health";
  if (p === "/admin" || p === "/admin/" || p.startsWith("/api/admin/") || p === "/api/stats" || p === "/admin.js") return "admin";
  if (p === "/telegram") return "telegram";
  if (!ua || BOT_UA.test(ua) || MARKER_UA.test(ua)) return "bot";   // since rev. 2 also for /api/*: scripts and headless browsers are not users
  if (p.startsWith("/api/")) return "api";
  if (STATIC_EXT.test(p) || p.startsWith("/.well-known/")) return "static";
  if (status === 404) return "notfound";
  return "page";
}


// ── Addresses: own network ────────────────────────────────────────────────────
// Private, loopback, link-local, shared-address-space (VPN, 100.64/10) and unique-local IPv6 ranges are always own.
// The operator can add more with OWN_NETS (comma-separated CIDR blocks or single addresses; environment only,
// never part of the repository).
function parseIp(text) {
  let s = String(text || "").trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!s) return null;
  const v4 = (t) => {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(t);
    if (!m || m.slice(1).some((x) => Number(x) > 255)) return null;
    return m.slice(1).reduce((a, x) => (a << 8n) | BigInt(x), 0n);
  };
  if (!s.includes(":")) { const n = v4(s); return n === null ? null : { v: 4, n }; }
  let tail = 0n, tailGroups = 0;
  const dot = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (dot) { const n = v4(dot[1]); if (n === null) return null; tail = n; tailGroups = 2; s = s.slice(0, -dot[1].length) + "0:0"; }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const grp = (t) => (t === "" ? [] : t.split(":"));
  const head = grp(halves[0]), rest = halves.length === 2 ? grp(halves[1]) : [];
  if (halves.length === 1 && head.length !== 8) return null;
  const fill = 8 - head.length - rest.length;
  if (halves.length === 2 && fill < 1) return null;
  const all = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...rest];
  if (all.length !== 8 || all.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  let n = all.reduce((a, g) => (a << 16n) | BigInt(parseInt(g, 16)), 0n);
  if (tailGroups) n = (n & ~0xffffffffn) | tail;
  if (n >> 32n === 0xffffn) return { v: 4, n: n & 0xffffffffn };   // IPv4-mapped (::ffff:a.b.c.d)
  return { v: 6, n };
}
function parseNet(text) {
  const [a, len] = String(text || "").trim().split("/");
  const ip = parseIp(a);
  if (!ip) return null;
  const max = ip.v === 4 ? 32 : 128;
  const bits = len === undefined ? max : /^\d{1,3}$/.test(len) ? Number(len) : -1;
  if (bits < 0 || bits > max) return null;
  const shift = BigInt(max - bits);
  return { v: ip.v, base: ip.n >> shift, shift };
}
const BUILTIN_OWN = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8", "169.254.0.0/16", "100.64.0.0/10", "::1/128", "fc00::/7", "fe80::/10"].map(parseNet);
/** The extra own networks from a comma/space-separated list (invalid entries are ignored). */
export function parseOwnNets(list) {
  return String(list || "").split(/[\s,;]+/).filter(Boolean).map(parseNet).filter(Boolean);
}
/** Is the (raw, not truncated) address inside the built-in private ranges or the given extra networks? */
export function isOwnAddr(addr, extra = []) {
  const ip = parseIp(addr);
  if (!ip) return false;
  return [...BUILTIN_OWN, ...extra].some((n) => n.v === ip.v && ip.n >> n.shift === n.base);
}

/**
 * Origin of a request (see the contract, first match wins): mon = health check, bot/headless/script user agent
 * (also on /api/*), own marker in the user agent or monitor client header; own = operator page/stats or a
 * private/own-network address; ext = everything else = real visitors. The telegram webhook is judged by its
 * sender address only (Telegram's servers send no browser user agent).
 */
export function originOf({ path: p, ua = "", rawAddr, client = "", ownNets = [] }) {
  const g = classify(p, ua, 200);
  if (g === "health" || g === "bot") return "mon";
  if (MARKER_UA.test(ua) || MON_CLIENT.test(String(client).trim())) return "mon";
  if (g === "admin") return "own";
  if (isOwnAddr(rawAddr, ownNets)) return "own";
  return "ext";
}

// ── Buckets ───────────────────────────────────────────────────────────────────
const emptyHist = () => ({ n: 0, h: EDGES.map(() => 0) });
function histAdd(hist, ms) {
  let i = EDGES.findIndex((e) => ms <= e);
  if (i < 0) i = EDGES.length - 1;
  hist.h[i]++; hist.n++;
}
export function percentile(h, q) {
  const n = h.reduce((a, b) => a + b, 0);
  if (!n) return null;
  let cum = 0;
  for (let i = 0; i < h.length; i++) {
    cum += h[i];
    if (cum >= q * n) return EDGES[i] === Infinity ? 20000 : EDGES[i];
  }
  return 20000;
}
const emptyBucket = () => ({ req: {}, work: {}, cache: {}, res: { gruen: 0, gelb: 0, rot: 0 }, rl: 0, rl_by: {}, e5: 0, lat_work: emptyHist(), lat_all: emptyHist(), peak_min: 0, peak_min_real: 0, cpu_ms: 0, rss_max_mb: 0, bytes_in: 0, bytes_out: 0 });
const emptySub = () => ({ req: {}, pv: 0, work: {}, rl: 0, e5: 0, bytes_in: 0, bytes_out: 0 });
const emptyOrg = () => ({ ext: emptySub(), own: emptySub(), mon: emptySub() });
const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);

function mergeSub(dst, src) {
  for (const f of ["req", "work"]) for (const [k, v] of Object.entries(src[f] || {})) inc(dst[f], k, v);
  for (const f of ["pv", "rl", "e5", "bytes_in", "bytes_out"]) dst[f] += src[f] || 0;
}
function mergeInto(dst, src) {
  for (const f of ["req", "work", "cache", "res", "rl_by"]) for (const [k, v] of Object.entries(src[f] || {})) inc(dst[f], k, v);
  for (const f of ["rl", "e5", "cpu_ms", "bytes_in", "bytes_out"]) dst[f] += src[f] || 0;
  for (const f of ["peak_min", "peak_min_real", "rss_max_mb"]) dst[f] = Math.max(dst[f], src[f] || 0);
  for (const f of ["lat_work", "lat_all"]) { const s = src[f] || emptyHist(); dst[f].n += s.n || 0; s.h?.forEach((v, i) => { dst[f].h[i] += v; }); }
  if (src.org) { dst.org = dst.org || emptyOrg(); for (const o of ORGS) mergeSub(dst.org[o], src.org[o] || emptySub()); }
  return dst;
}
const showHist = (x) => ({ n: x.n, p50: percentile(x.h, 0.5), p95: percentile(x.h, 0.95), h: x.h });
const show = (b) => ({ ...b, cpu_ms: Math.round(b.cpu_ms), lat_work: showHist(b.lat_work), lat_all: showHist(b.lat_all) });

const realOf = (req) => (req?.page || 0) + (req?.api || 0) + (req?.telegram || 0);
/** Thin per-origin figures of one bucket part. */
const thin = (s) => ({ req: sum(s.req), real: realOf(s.req), pv: s.pv || 0, work: sum(s.work), rl: s.rl || 0, bytes_in: s.bytes_in || 0, bytes_out: s.bytes_out || 0 });
/** What a day bucket holds that is not split by origin (counted before the split, or in the hour it started). */
function mixedOf(day) {
  const m = { req: sum(day.req), real: realOf(day.req), pv: day.req?.page || 0, work: sum(day.work), rl: day.rl || 0, bytes_in: day.bytes_in || 0, bytes_out: day.bytes_out || 0 };
  for (const o of ORGS) {
    const s = day.org?.[o]; if (!s) continue;
    m.req -= sum(s.req); m.real -= realOf(s.req); m.pv -= s.req?.page || 0; m.work -= sum(s.work); m.rl -= s.rl || 0; m.bytes_in -= s.bytes_in || 0; m.bytes_out -= s.bytes_out || 0;
  }
  for (const k of Object.keys(m)) m[k] = Math.max(0, m[k]);
  return m;
}
/** sep: full = every request of the day is in `org`, partial = the split started that day, none = no split. */
function sepOf(day) {
  const o = ORGS.reduce((a, k) => a + sum(day.org?.[k]?.req), 0);
  if (!o) return "none";
  return sum(day.req) - o <= 0 ? "full" : "partial";
}
function archiveRow(d, day) {
  const sep = sepOf(day);
  const row = { d, sep };
  for (const o of ORGS) { const s = day.org?.[o] || emptySub(); row[o] = { ...thin(s), ch: { ...s.work } }; }
  row.mixed = mixedOf(day);
  row.users_ext = day.users_ext || 0;
  row.users_all = day.users_all || 0;
  return row;
}

// ── Counting sketch for the visitors of the running day ───────────────────────
// Linear counting: one bit per keyed hash; the estimate follows from the share of unset bits. Memory-only
// addresses never leave the hash; the file holds the day, the random day key and the bit field.
const SKETCH_BYTES = SKETCH_BITS / 8;
function estimateFromZeros(z) {
  const m = SKETCH_BITS;
  if (z >= m) return 0;
  if (z <= 0) return Math.round(m * Math.log(m));
  return Math.round(-m * Math.log(z / m));
}

export function createMetrics({ dataDir, ownNets = process.env.OWN_NETS || "", ownNetsFile, netsCheckMs = 15000, now = () => Date.now(), cpu = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; }, rss = () => process.memoryUsage().rss / 1048576, newKey = () => crypto.randomBytes(32) } = {}) {
  const file = dataDir ? path.join(dataDir, "metrics.json") : null;
  const sketchFile = dataDir ? path.join(dataDir, "visitors-today.json") : null;
  // Own networks: OWN_NETS (fixed) plus a file (own_nets.txt in the data directory) that the operator's job keeps up
  // to date because the public address of a home connection can change. Looked at most every 15 s; a missing or
  // unreadable file keeps the last good list.
  const fixedNets = parseOwnNets(ownNets);
  let fileNets = [], fileMtime = null, fileChecked = 0;
  const netsFile = ownNetsFile === undefined ? (dataDir ? path.join(dataDir, "own_nets.txt") : null) : ownNetsFile;
  const currentNets = () => {
    const t = now();
    if (netsFile && t - fileChecked >= netsCheckMs) {
      fileChecked = t;
      try {
        const st = fs.statSync(netsFile);
        if (st.mtimeMs !== fileMtime) { fileNets = parseOwnNets(fs.readFileSync(netsFile, "utf8").slice(0, 20000)); fileMtime = st.mtimeMs; }
      } catch (e) {
        if (e && e.code === "ENOENT") { fileNets = []; fileMtime = null; }   // file removed on purpose = nothing extra
        /* anything else: keep the last list */
      }
    }
    return fileNets.length ? fixedNets.concat(fileNets) : fixedNets;
  };
  let state = { v: 1, hours: {}, days: {}, archive: {}, origin_since: null };
  if (file) try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (j && j.hours && j.days) state = j; } catch { /* fresh */ }
  state.archive = state.archive || {};
  state.origin_since = state.origin_since || null;
  for (const d of Object.values(state.days)) { if (d.users_all == null) d.users_all = d.users || 0; delete d.users; }   // rev. 1 stored the all-origin number as `users`
  const started = now();
  let lastCpu = cpu();
  let lastCpuAt = 0;
  let minuteKey = "", minuteAll = 0, minuteReal = 0;
  let usersDay = "", usersKey = null, usersSet = new Set(), usersBase = 0;
  let dirty = false;

  const hourKey = (t) => new Date(t).toISOString().slice(0, 13);
  const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
  const hour = (t = now()) => state.hours[hourKey(t)] || (state.hours[hourKey(t)] = emptyBucket());
  const orgSub = (b, o, t) => {
    if (!b.org) { b.org = emptyOrg(); if (!state.origin_since) state.origin_since = hourKey(t); }
    return b.org[o] || b.org.ext;
  };

  // The sketch of the running day: loaded from data/visitors-today.json when it is still today's, else dropped.
  let sketch = null;   // { day, key: Buffer, bits: Buffer, zeros }
  const popZeros = (bits) => { let z = SKETCH_BITS; for (const byte of bits) { let b = byte; while (b) { z -= b & 1; b >>= 1; } } return z; };
  if (sketchFile) {
    try {
      const j = JSON.parse(fs.readFileSync(sketchFile, "utf8"));
      const key = Buffer.from(String(j.key || ""), "hex"), bits = Buffer.from(String(j.bits || ""), "base64");
      if (j.day === dayKey(now()) && key.length === 32 && bits.length === SKETCH_BYTES) sketch = { day: j.day, key, bits, zeros: popZeros(bits) };
      else fs.rmSync(sketchFile, { force: true });   // an old day: only the number stays
    } catch { /* none or unreadable */ }
  }

  function sampleCpu(t = now(), force = false) {
    if (!force && t - lastCpuAt < 1000) return;
    lastCpuAt = t;
    const c = cpu();
    const b = hour(t);
    b.cpu_ms += Math.max(0, c - lastCpu);
    b.rss_max_mb = Math.max(b.rss_max_mb, Math.round(rss()));
    lastCpu = c;
    dirty = true;
  }

  /** Old all-origin sender number (memory only, continues after a restart: may over-count slightly). */
  function userAll(t, addr) {
    const d = dayKey(t);
    if (d !== usersDay) {
      usersDay = d; usersKey = crypto.randomBytes(32); usersSet = new Set();
      usersBase = state.days[d]?.users_all || 0;
    }
    if (usersSet.size < USERS_MAX) usersSet.add(crypto.createHmac("sha256", usersKey).update(String(addr)).digest("base64").slice(0, 11));
    const day = state.days[d] || (state.days[d] = { users_all: 0 });
    day.users_all = usersBase + usersSet.size;
  }

  /** Distinct visitors from outside per UTC day, over restarts (sketch file). */
  function userExt(t, addr) {
    const d = dayKey(t);
    if (!sketch || sketch.day !== d) sketch = { day: d, key: newKey(), bits: Buffer.alloc(SKETCH_BYTES), zeros: SKETCH_BITS };
    const idx = crypto.createHmac("sha256", sketch.key).update(String(addr)).digest().readUInt16BE(0);
    const mask = 1 << (idx & 7);
    if (!(sketch.bits[idx >> 3] & mask)) { sketch.bits[idx >> 3] |= mask; sketch.zeros--; }
    const day = state.days[d] || (state.days[d] = { users_all: 0 });
    day.users_ext = Math.max(day.users_ext || 0, estimateFromZeros(sketch.zeros));
  }

  const origin = (o) => originOf({ ...o, ownNets: currentNets() });

  /** One finished HTTP request. addr = counting key (IPv6 per /64), rawAddr = the address itself for the own-network test. */
  function request({ path: p, ua, status, ms, bytesIn = 0, bytesOut = 0, addr, rawAddr, client = "", org }) {
    const t = now();
    const g = classify(p, ua, status);
    const o = org || origin({ path: p, ua, rawAddr: rawAddr ?? addr, client });
    const b = hour(t);
    const s = orgSub(b, o, t);
    inc(b.req, g); inc(s.req, g);
    if (g === "page" && status < 400) s.pv++;
    if (status === 429) { b.rl++; inc(b.rl_by, g); s.rl++; }
    if (status >= 500) { b.e5++; s.e5++; }
    if (g !== "health") histAdd(b.lat_all, ms);
    if (p === "/api/check" || p === "/api/v1/check") histAdd(b.lat_work, ms);
    b.bytes_in += bytesIn; b.bytes_out += bytesOut; s.bytes_in += bytesIn; s.bytes_out += bytesOut;
    const mk = new Date(t).toISOString().slice(0, 16);
    if (mk !== minuteKey) { minuteKey = mk; minuteAll = 0; minuteReal = 0; }
    minuteAll++;
    if (REAL.has(g)) {
      minuteReal++;
      if (addr && g !== "telegram") {   // the webhook sender is Telegram itself
        userAll(t, addr);
        if (o === "ext") userExt(t, addr);
      }
    }
    b.peak_min = Math.max(b.peak_min, minuteAll);
    b.peak_min_real = Math.max(b.peak_min_real, minuteReal);
    sampleCpu(t);
    dirty = true;
    return g;
  }

  /** One finished check (any channel), counted for the origin of the request that caused it (default ext). */
  function work({ channel, verdict, cached = false, org = "ext" }) {
    const t = now();
    const b = hour(t);
    inc(b.work, channel);
    inc(orgSub(b, org, t).work, channel);
    if (cached) inc(b.cache, channel);
    if (verdict && verdict in b.res) b.res[verdict]++;
    dirty = true;
  }

  // Day buckets are recomputed from their hours (hours are pruned by whole days, so a day is either complete or
  // keeps its last stored figures), then old buckets go. The thin archive rows are rebuilt for those days and
  // created for stored days without a row; they are never pruned.
  function rollup(t = now()) {
    const dayMap = {};
    for (const [k, v] of Object.entries(state.hours)) mergeInto(dayMap[k.slice(0, 10)] || (dayMap[k.slice(0, 10)] = emptyBucket()), v);
    for (const [d, v] of Object.entries(dayMap)) { const old = state.days[d] || {}; state.days[d] = { ...v, users_all: old.users_all || 0, users_ext: old.users_ext || 0 }; }
    for (const d of Object.keys(state.days)) if (dayMap[d] || !state.archive[d]) { if (state.days[d].req) state.archive[d] = archiveRow(d, state.days[d]); }
    const hourLimit = dayKey(t - HOUR_KEEP_MS), dayLimit = dayKey(t - DAY_KEEP_MS);
    for (const k of Object.keys(state.hours)) if (k.slice(0, 10) < hourLimit) delete state.hours[k];
    for (const k of Object.keys(state.days)) if (k < dayLimit) delete state.days[k];
  }

    function flush() {
    sampleCpu(now(), true);
    if (!dirty || !file) return;
    dirty = false;
    rollup();
    try {
      const today = dayKey(now());
      if (sketch && sketch.day !== today) sketch = null;
      const tmpS = sketchFile + ".tmp", tmpM = file + ".tmp";
      fs.writeFileSync(tmpM, JSON.stringify(state));
      if (sketch) fs.writeFileSync(tmpS, JSON.stringify({ v: 1, day: sketch.day, key: sketch.key.toString("hex"), bits: sketch.bits.toString("base64") }), { mode: 0o600 });
      fs.renameSync(tmpM, file);
      if (sketch) fs.renameSync(tmpS, sketchFile); else fs.rmSync(sketchFile, { force: true });   // day over: only the number stays
    } catch (e) { console.error("metrics", String(e).slice(0, 100)); }
  }

  /**
   * The /api/stats answer (without service/version/limits, the caller adds them).
   * legacy = the older daily request counters [{d, requests}] (data/stats.json); archive = add the permanent rows.
   */
  function snapshot({ hours = 168, days = 730, archive = false, legacy = [] } = {}) {
    const t = now();
    sampleCpu(t, true);
    rollup(t);
    hours = Math.max(1, Math.min(720, Number(hours) || 168));
    days = Math.max(1, Math.min(730, Number(days) || 730));
    const hk = Object.keys(state.hours).sort();
    const fromH = hourKey(t - (hours - 1) * 3600000);
    const fromD = dayKey(t - (days - 1) * 86400000);
    const firstRow = Object.keys(state.archive).sort()[0] || "9999-12-31";
    // Days before the first stored day: only the old request counter exists, nothing else is invented.
    const legacyRows = (legacy || []).filter((x) => x && x.d < firstRow).sort((a, b) => (a.d < b.d ? -1 : 1))
      .map((x) => ({ d: x.d, sep: "none", legacy: true, mixed: { req: x.requests || 0 } }));
    const out = {
      schema_rev: SCHEMA_REV,
      generated: new Date(t).toISOString().replace(/\.\d+Z$/, "Z"),
      bucket_tz: "UTC",
      origin_since: state.origin_since,
      own_nets_extra: currentNets().length > 0,
      archive_days: legacyRows.length + Object.keys(state.archive).length,
      process: { started: new Date(started).toISOString(), uptime_s: Math.round((t - started) / 1000), cpu_ms: Math.round(cpu()), rss_mb: Math.round(rss()) },
      hours: hk.filter((k) => k >= fromH).map((k) => ({ t: k, ...show(state.hours[k]) })),
      days: Object.keys(state.days).sort().filter((d) => d >= fromD && state.days[d].req).map((d) => {
        const e = state.days[d], sep = sepOf(e);
        return { d, sep, users: sep === "full" ? e.users_ext || 0 : e.users_all || 0, users_ext: e.users_ext || 0, users_all: e.users_all || 0, ...show(mergeInto(emptyBucket(), e)) };
      }),
    };
    if (archive) out.archive = [...legacyRows, ...Object.keys(state.archive).sort().map((d) => state.archive[d])];
    return out;
  }

  return { request, work, flush, snapshot, classify, origin, rollup, _state: () => state };
}

const PRIVATE = [/^10\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^127\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^::1$/, /^f[cd][0-9a-f]{2}:/i, /^fe[89ab][0-9a-f]:/i, /^::ffff:(10|127|192\.168)\./i];
/** Address check of the contract: no X-Real-IP (direct call) or a private/Tailscale address. */
export function privateSource(realIp) {
  const ip = String(realIp || "").trim();
  if (!ip) return true;
  return PRIVATE.some((r) => r.test(ip));
}
