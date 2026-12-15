import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import net from "node:net";
import { waitFor } from "./helpers/wait.js";
import { createMetrics, classify, originOf, isOwnAddr, parseOwnNets, percentile, privateSource, EDGES } from "../server/metrics.js";
import { v1Channel } from "../src/api_v1.js";

test("metrics: request groups follow the contract (first match wins)", () => {
  const ua = "Mozilla/5.0 (Windows NT 10.0) Firefox/140.0";
  const cases = [
    ["/api/health", "curl/8", 200, "health"],
    ["/admin", ua, 200, "admin"], ["/api/admin/status", ua, 401, "admin"], ["/api/stats", "", 200, "admin"],
    ["/telegram", "", 200, "telegram"],
    ["/api/check", ua, 200, "api"], ["/api/v1/check", "Linkwache-Android/0.5.0", 200, "api"], ["/api/v1/check", "", 200, "bot"],
    ["/api/check", "HeadlessChrome/131", 200, "bot"], ["/api/check", "python-requests/2", 200, "bot"], ["/api/v1/check", "Mozilla/5.0 wk-pruefer/1", 200, "bot"],
    ["/telegram", "Mozilla/5.0 wk-pruefer/1", 200, "telegram"],
    ["/", "Googlebot/2.1", 200, "bot"], ["/", "", 200, "bot"], ["/style.css", "python-requests/2", 200, "bot"],
    ["/style.css", ua, 200, "static"], ["/.well-known/security.txt", ua, 200, "static"], ["/icon.svg", ua, 200, "static"],
    ["/wp-login.php", ua, 404, "notfound"],
    ["/", ua, 200, "page"], ["/r/abc123", ua, 200, "page"], ["/download", ua, 200, "page"],
  ];
  for (const [p, u, s, g] of cases) assert.equal(classify(p, u, s), g, `${p} ${u} ${s}`);
});

test("metrics: v1 channel only keeps the kind of client", () => {
  assert.equal(v1Channel("desktop/0.5.1"), "desktop");
  assert.equal(v1Channel("extension/0.6.0"), "extension");
  assert.equal(v1Channel("safari/0.6.0"), "extension");
  assert.equal(v1Channel("android/0.5.0"), "android");
  assert.equal(v1Channel(""), "v1_other");
  assert.equal(v1Channel("evil<script>"), "v1_other");
});

test("metrics: histogram percentiles use the upper bucket edge", () => {
  const h = EDGES.map(() => 0);
  assert.equal(percentile(h, 0.5), null);
  h[2] = 50; h[6] = 45; h[11] = 5;          // 50 ≤50 ms, 45 ≤1000 ms, 5 beyond 10 s
  assert.equal(percentile(h, 0.5), 50);
  assert.equal(percentile(h, 0.95), 1000);
  assert.equal(percentile(h, 0.99), 20000);
});

test("metrics: hour and day buckets, peaks, cache, verdicts, users without addresses", () => {
  let t = Date.parse("2026-11-16T10:00:05Z"), c = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-metrics-"));
  const m = createMetrics({ dataDir: dir, now: () => t, cpu: () => c, rss: () => 50 });
  const ua = "Mozilla/5.0 Firefox/140";
  for (let i = 0; i < 5; i++) m.request({ path: "/", ua, status: 200, ms: 20, addr: "203.0.113.7" });
  m.request({ path: "/", ua, status: 200, ms: 20, addr: "203.0.113.8" });
  for (let i = 0; i < 3; i++) m.request({ path: "/api/health", ua: "curl/8", status: 200, ms: 1, addr: "10.0.0.1" });
  m.request({ path: "/api/v1/check", ua: "x", status: 200, ms: 800, addr: "198.51.100.1" });
  m.request({ path: "/api/v1/check", ua: "x", status: 429, ms: 2, addr: "198.51.100.1" });
  m.request({ path: "/x", ua, status: 500, ms: 3, addr: "198.51.100.1" });
  m.work({ channel: "desktop", verdict: "gruen" }); m.work({ channel: "desktop", verdict: "gelb", cached: true });
  m.work({ channel: "telegram", verdict: "rot" });
  c = 1500; t += 2000;
  m.request({ path: "/", ua, status: 200, ms: 20, addr: "203.0.113.7" });
  t = Date.parse("2026-11-16T11:30:00Z");
  m.request({ path: "/", ua, status: 200, ms: 20, addr: "203.0.113.9" });
  m.flush();
  const s = m.snapshot({ hours: 48 });
  assert.equal(s.hours.length, 2);
  const h = s.hours[0];
  assert.equal(h.t, "2026-11-16T10");
  assert.equal(h.req.page, 8, "/x answered 500 is a page"); assert.equal(h.req.health, 3); assert.equal(h.req.api, 2); assert.equal(h.req.notfound, undefined);
  assert.equal(h.rl, 1); assert.equal(h.rl_by.api, 1); assert.equal(h.e5, 1);
  assert.deepEqual(h.work, { desktop: 2, telegram: 1 }); assert.deepEqual(h.cache, { desktop: 1 });
  assert.deepEqual(h.res, { gruen: 1, gelb: 1, rot: 1 });
  assert.equal(h.lat_work.n, 2); assert.equal(h.lat_all.n, 10);
  assert.equal(h.peak_min, 13); assert.equal(h.peak_min_real, 10);
  assert.equal(h.cpu_ms, 1500); assert.equal(h.rss_max_mb, 50);
  const d = s.days.at(-1);
  assert.equal(d.d, "2026-11-16"); assert.equal(d.req.page, 9); assert.equal(d.users, 4, "distinct senders of page/api only");
  assert.equal(d.sep, "full"); assert.equal(d.users_ext, 4);
  assert.equal(d.peak_min, 13);
  const raw = fs.readFileSync(path.join(dir, "metrics.json"), "utf8");
  assert.ok(!/\d+\.\d+\.\d+\.\d+/.test(raw), "no address in the file");
  assert.ok(!raw.includes("Firefox") && !raw.includes("curl"), "no user agent in the file");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("metrics: retention 30 days for hours, 2 years for days, days survive pruned hours", () => {
  let t = Date.parse("2026-01-01T12:00:00Z");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-metrics-"));
  const m = createMetrics({ dataDir: dir, now: () => t, cpu: () => 0, rss: () => 1 });
  m.request({ path: "/", ua: "Mozilla/5.0", status: 200, ms: 5, addr: "a" });
  m.flush();
  t = Date.parse("2026-02-15T12:00:00Z");
  m.request({ path: "/", ua: "Mozilla/5.0", status: 200, ms: 5, addr: "a" });
  m.flush();
  const s = m.snapshot({ hours: 720, days: 730 });
  assert.equal(s.hours.length, 1, "the January hour is gone");
  assert.deepEqual(s.days.map((d) => [d.d, d.req.page]), [["2026-01-01", 1], ["2026-02-15", 1]]);
  t = Date.parse("2028-03-01T12:00:00Z");
  m.flush(); m.request({ path: "/", ua: "Mozilla/5.0", status: 200, ms: 5, addr: "a" });
  assert.deepEqual(m.snapshot({ days: 730 }).days.map((d) => d.d), ["2028-03-01"]);
  // a restart reads the file back
  m.flush();
  const m2 = createMetrics({ dataDir: dir, now: () => t, cpu: () => 0, rss: () => 1 });
  assert.equal(m2.snapshot().days.at(-1).req.page, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("metrics: private source check of /api/stats", () => {
  const v4 = (...p) => p.join(".");                 // built at run time: no address literals in the repository
  for (const ip of ["", v4(10, 1, 2, 3), v4(172, 20, 0, 1), v4(192, 168, 2, 5), v4(127, 0, 0, 1), v4(100, 83, 1, 2), "::1", "fd00::1", "fe80::1"]) assert.equal(privateSource(ip), true, ip);
  for (const ip of [v4(203, 0, 113, 7), v4(9, 9, 9, 9), v4(100, 128, 0, 1), v4(172, 32, 0, 1), "2001:db8::/64", "2001:db8::1"]) assert.equal(privateSource(ip), false, ip);
});

// ── the real server ──
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
async function start(extra) {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-stats-srv-"));
  const proc = spawn(process.execPath, ["server/index.js"], { env: { PATH: process.env.PATH, PORT: String(port), DATA_DIR: dataDir, UPDATE_CHECK: "off", SITE_URL: `http://localhost:${port}`, ...extra }, stdio: "ignore" });
  const base = `http://127.0.0.1:${port}`;
  // Deadline instead of a fixed number of polls (see test/helpers/wait.js): a busy machine, e.g. the
  // release gate next to npm ci, only makes the test slower, and a server that never comes up fails clearly.
  try { await waitFor(async () => (await fetch(base + "/api/health")).ok, { timeoutMs: 60000, what: "server " + base }); }
  catch (e) { proc.kill(); throw e; }
  return { base, dataDir, stop: async () => { const done = new Promise((r) => proc.once("exit", r)); proc.kill(); await done; fs.rmSync(dataDir, { recursive: true, force: true }); } };
}
const TOKEN = "t".repeat(32);

test("server: /api/stats is off without a token", async () => {
  const s = await start({});
  try { assert.equal((await fetch(s.base + "/api/stats")).status, 404); } finally { await s.stop(); }
});

test("server: /api/stats auth matrix and contract fields", async () => {
  const s = await start({ STATS_TOKEN: TOKEN });
  try {
    const get = (h = {}) => fetch(s.base + "/api/stats?hours=24", { headers: h });
    assert.equal((await get()).status, 401);
    assert.equal((await get({ authorization: "Bearer wrong-token-wrong-token" })).status, 401);
    assert.equal((await get({ authorization: "Bearer " + TOKEN, "x-real-ip": "203.0.113.7" })).status, 403, "public sender through the proxy");
    assert.equal((await get({ authorization: "Bearer " + TOKEN, "x-real-ip": "192.168.2.10" })).status, 200);
    await fetch(s.base + "/", { headers: { "user-agent": "Mozilla/5.0 Firefox/140", "x-real-ip": "203.0.113.7" } });
    await fetch(s.base + "/style.css", { headers: { "user-agent": "Mozilla/5.0 Firefox/140" } });
    const r = await get({ authorization: "Bearer " + TOKEN });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "no-store");
    const j = await r.json();
    for (const k of ["schema", "service", "version", "generated", "bucket_tz", "work_unit", "process", "limits", "hours", "days", "legacy_days"]) assert.ok(k in j, k);
    assert.equal(j.schema, "dienst-stats/1"); assert.equal(j.service, "linkwache"); assert.equal(j.work_unit, "check");
    assert.ok(j.limits.scan_budget_per_day > 0);
    const h = j.hours.at(-1);
    assert.ok(h.req.page >= 1 && h.req.static >= 1 && h.req.health >= 1);
    assert.ok(!JSON.stringify(j).includes("203.0.113.7"));
  } finally { await s.stop(); }
});

test("server: STATS_PUBLIC=on lifts only the address check; ADMIN_TOKEN works too", async () => {
  const s = await start({ ADMIN_TOKEN: TOKEN, STATS_PUBLIC: "on" });
  try {
    assert.equal((await fetch(s.base + "/api/stats", { headers: { authorization: "Bearer " + TOKEN, "x-real-ip": "203.0.113.7" } })).status, 200);
    assert.equal((await fetch(s.base + "/api/stats", { headers: { "x-real-ip": "203.0.113.7" } })).status, 401);
  } finally { await s.stop(); }
});

// ── contract dienst-stats/1 revision 2: origin, page views, visitors over restarts, archive ──
const v4 = (...p) => p.join(".");                     // built at run time: no address literals in the repository
const BROWSER = "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0";
const mkdir = () => fs.mkdtempSync(path.join(os.tmpdir(), "lw-metrics-"));
const mk = (dir, t, extra = {}) => createMetrics({ dataDir: dir, now: () => t.v, cpu: () => 0, rss: () => 1, ...extra });
const ext = (n) => `203.0.${Math.floor(n / 250)}.${(n % 250) + 1}`;   // documentation-range style, distinct per n

test("origin: headless browsers, scripts and marker agents on /api are monitoring, never visitors", () => {
  const o = (p, ua, rawAddr = v4(203, 0, 113, 7), client = "") => originOf({ path: p, ua, rawAddr, client });
  assert.equal(o("/api/check", BROWSER), "ext");
  assert.equal(o("/", BROWSER), "ext");
  assert.equal(o("/api/check", "HeadlessChrome/131.0"), "mon");
  assert.equal(o("/api/v1/check", "python-requests/2.32"), "mon");
  assert.equal(o("/api/v1/check", ""), "mon");
  assert.equal(o("/api/health", BROWSER), "mon");
  for (const marker of ["wk-pruefer/1", "nas-dienstwache/2", "systemlandkarte/1"]) assert.equal(o("/", `${BROWSER} ${marker}`), "mon", marker);
  assert.equal(o("/api/v1/check", BROWSER, v4(203, 0, 113, 7), "waechter/1.2"), "mon", "monitor client header");
  assert.equal(o("/api/v1/check", BROWSER, v4(203, 0, 113, 7), "android/0.5"), "ext");
  assert.equal(o("/admin", BROWSER), "own"); assert.equal(o("/api/stats", BROWSER), "own");
  assert.equal(o("/telegram", ""), "ext", "the webhook is judged by its sender, not by a browser agent");
});

test("origin: own network is separate; extra networks only from the environment", () => {
  for (const ip of [v4(10, 0, 0, 5), v4(172, 16, 3, 3), v4(192, 168, 1, 1), v4(127, 0, 0, 1), v4(100, 64, 0, 1), v4(100, 127, 255, 254), v4(169, 254, 1, 1), "::1", "fd12:3456::1", "fe80::2", "::ffff:" + v4(10, 1, 1, 1), "[::1]"]) assert.equal(isOwnAddr(ip), true, ip);
  for (const ip of [v4(203, 0, 113, 7), v4(100, 128, 0, 1), v4(100, 63, 255, 255), v4(172, 32, 0, 1), "2001:db8::1", "::ffff:" + v4(203, 0, 113, 7), "", "x", undefined]) assert.equal(isOwnAddr(ip), false, String(ip));
  const extra = parseOwnNets(`${v4(198, 51, 100, 0)}/24, 2001:db8:77::/48 ${v4(203, 0, 113, 9)} nonsense, 1.2.3.4/99`);
  assert.equal(extra.length, 3, "invalid entries are ignored");
  assert.equal(isOwnAddr(v4(198, 51, 100, 200), extra), true);
  assert.equal(isOwnAddr(v4(198, 51, 101, 1), extra), false);
  assert.equal(isOwnAddr("2001:db8:77:1::5", extra), true);
  assert.equal(isOwnAddr("2001:db8:78::5", extra), false);
  assert.equal(isOwnAddr(v4(203, 0, 113, 9), extra), true);
  assert.equal(isOwnAddr(v4(203, 0, 113, 10), extra), false);
  const t = { v: Date.parse("2026-12-15T10:00:00Z") }, dir = mkdir();
  try {
    const m = mk(dir, t, { ownNets: `${v4(198, 51, 100, 0)}/24` });
    m.request({ path: "/", ua: BROWSER, status: 200, ms: 5, addr: v4(198, 51, 100, 4), rawAddr: v4(198, 51, 100, 4) });
    m.request({ path: "/", ua: BROWSER, status: 200, ms: 5, addr: v4(203, 0, 113, 4), rawAddr: v4(203, 0, 113, 4) });
    const s = m.snapshot();
    assert.equal(s.own_nets_extra, true);
    assert.equal(s.hours[0].org.own.req.page, 1); assert.equal(s.hours[0].org.ext.req.page, 1);
    assert.equal(s.days[0].users_ext, 1, "the own network is no visitor");
    assert.equal(mk(mkdir(), t).snapshot().own_nets_extra, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("origin: own networks file is read fresh, a changed address replaces the old one, a missing file keeps the fixed list", () => {
  const t = { v: Date.parse("2026-12-15T10:00:00Z") }, dir = mkdir();
  try {
    const m = mk(dir, t, { ownNets: `${v4(198, 51, 100, 0)}/24`, netsCheckMs: 0 });
    const hit = (ip) => m.request({ path: "/", ua: BROWSER, status: 200, ms: 5, addr: ip, rawAddr: ip });
    const f = path.join(dir, "own_nets.txt");
    hit(v4(203, 0, 113, 9));                                   // no file yet: outside
    fs.writeFileSync(f, `# own connection\n${v4(203, 0, 113, 9)}\n2001:db8:1:20::/60\n`);
    hit(v4(203, 0, 113, 9)); hit("2001:db8:1:2f::5"); hit("2001:db8:1:30::5");
    fs.writeFileSync(f, `${v4(203, 0, 113, 77)}\n`); fs.utimesSync(f, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    hit(v4(203, 0, 113, 77)); hit(v4(203, 0, 113, 9));
    fs.unlinkSync(f);
    hit(v4(203, 0, 113, 77)); hit(v4(198, 51, 100, 7));
    const h = m.snapshot().hours[0].org;
    assert.equal(h.own.req.page, 4, "own: file address, /60 address, new address, fixed net");
    assert.equal(h.ext.req.page, 4, "ext: before the file, outside the /60, the old address after the change, the new address after the file was removed");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("origin buckets: page views, requests, checks, 429 and errors per origin; old fields keep the totals", () => {
  const t = { v: Date.parse("2026-12-15T10:00:00Z") }, dir = mkdir();
  try {
    const m = mk(dir, t);
    const req = (o) => m.request({ ms: 5, status: 200, ua: BROWSER, rawAddr: v4(203, 0, 113, 7), addr: v4(203, 0, 113, 7), ...o });
    req({ path: "/" }); req({ path: "/" }); req({ path: "/r/abc", status: 404 });
    req({ path: "/", status: 301 });
    req({ path: "/api/v1/check", status: 429 });
    req({ path: "/api/check", status: 500, bytesOut: 10 });
    req({ path: "/", ua: "HeadlessChrome/131" }); req({ path: "/api/check", ua: "curl/8" }); req({ path: "/api/check", ua: "curl/8", status: 429 });
    req({ path: "/", addr: v4(10, 0, 0, 2), rawAddr: v4(10, 0, 0, 2), bytesOut: 7 });
    req({ path: "/api/health", ua: "curl/8", addr: v4(10, 0, 0, 2), rawAddr: v4(10, 0, 0, 2) });
    m.work({ channel: "web", verdict: "gruen", org: "ext" }); m.work({ channel: "desktop", verdict: "rot", org: "ext" });
    m.work({ channel: "v1_other", verdict: "gruen", org: "mon" });
    const h = m.snapshot().hours[0];
    assert.equal(h.org.ext.pv, 3, "page views = page requests answered below 400 (the 301 counts, the 404 is not a page)");
    assert.equal(h.org.ext.req.page, 3); assert.equal(h.org.ext.req.api, 2); assert.equal(h.org.ext.req.notfound, 1);
    assert.equal(h.org.ext.rl, 1); assert.equal(h.org.mon.rl, 1, "429 per origin");
    assert.equal(h.org.ext.e5, 1); assert.equal(h.org.ext.bytes_out, 10);
    assert.equal(h.org.own.pv, 1); assert.equal(h.org.own.bytes_out, 7);
    assert.equal(h.org.mon.req.bot, 3); assert.equal(h.org.mon.req.health, 1);
    assert.deepEqual(h.org.ext.work, { web: 1, desktop: 1 }); assert.deepEqual(h.org.mon.work, { v1_other: 1 });
    assert.equal(h.rl, 2); assert.equal(h.work.web, 1);
    const total = Object.values(h.req).reduce((a, b) => a + b, 0);
    assert.equal(total, ["ext", "own", "mon"].reduce((a, o) => a + Object.values(h.org[o].req).reduce((x, y) => x + y, 0), 0));
    assert.equal(m.snapshot().days[0].sep, "full");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("visitors: a restart in the middle of the day does not count the same visitor again", () => {
  const t = { v: Date.parse("2026-12-15T08:00:00Z") }, dir = mkdir();
  try {
    const hit = (m, a) => m.request({ path: "/", ua: BROWSER, status: 200, ms: 5, addr: a, rawAddr: a });
    const m1 = mk(dir, t);
    for (let i = 0; i < 40; i++) hit(m1, ext(i));
    m1.flush();
    assert.ok(fs.existsSync(path.join(dir, "visitors-today.json")));
    t.v += 3600000;
    const m2 = mk(dir, t);                                  // restart
    for (let i = 20; i < 60; i++) hit(m2, ext(i));          // 20 old, 20 new visitors
    const day = m2.snapshot().days[0];
    assert.equal(day.users_ext, 60, "40 + 20 new, not 40 + 40");
    assert.equal(day.users, 60);
    m2.flush();
    // the next day: the file is replaced, only the number stays
    t.v = Date.parse("2026-12-16T00:05:00Z");
    const m3 = mk(dir, t);
    assert.ok(!fs.existsSync(path.join(dir, "visitors-today.json")), "yesterday's field is deleted at start");
    for (let i = 0; i < 5; i++) hit(m3, ext(i));
    const days = m3.snapshot().days;
    assert.deepEqual(days.map((d) => [d.d, d.users_ext]), [["2026-12-15", 60], ["2026-12-16", 5]]);
    m3.flush();
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "visitors-today.json"), "utf8")).day, "2026-12-16");
    // the day changes while the server keeps running and nobody comes: the next flush removes the field
    t.v = Date.parse("2026-12-17T00:01:00Z");
    m3.flush();
    assert.ok(!fs.existsSync(path.join(dir, "visitors-today.json")));
    assert.equal(m3.snapshot().days.find((d) => d.d === "2026-12-16").users_ext, 5, "the number stays");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("visitors: only origin ext counts, never monitoring, own network or the Telegram webhook", () => {
  const t = { v: Date.parse("2026-12-15T08:00:00Z") }, dir = mkdir();
  try {
    const m = mk(dir, t);
    const a = v4(203, 0, 113, 50);
    m.request({ path: "/api/check", ua: "HeadlessChrome/1", status: 200, ms: 1, addr: v4(203, 0, 113, 51), rawAddr: v4(203, 0, 113, 51) });
    m.request({ path: "/", ua: BROWSER, status: 200, ms: 1, addr: v4(10, 0, 0, 3), rawAddr: v4(10, 0, 0, 3) });
    m.request({ path: "/telegram", ua: "", status: 200, ms: 1, addr: v4(203, 0, 113, 52), rawAddr: v4(203, 0, 113, 52) });
    m.request({ path: "/style.css", ua: BROWSER, status: 200, ms: 1, addr: v4(203, 0, 113, 53), rawAddr: v4(203, 0, 113, 53) });
    assert.equal(m.snapshot().days[0].users_ext, 0);
    m.request({ path: "/api/check", ua: BROWSER, status: 200, ms: 1, addr: a, rawAddr: a });
    m.request({ path: "/", ua: BROWSER, status: 200, ms: 1, addr: a, rawAddr: a });
    assert.equal(m.snapshot().days[0].users_ext, 1);
    assert.equal(m.snapshot().days[0].users_all, 2, "the old all-origin number counts page/api senders of every origin, not bots");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("visitors: sketch accuracy within 3 % for 500 and 5000 addresses", () => {
  for (const n of [500, 5000]) {
    const t = { v: Date.parse("2026-12-15T08:00:00Z") }, dir = mkdir();
    try {
      const m = mk(dir, t);
      for (let i = 0; i < n; i++) { const a = `198.${i >> 16 & 255}.${i >> 8 & 255}.${i & 255}`; m.request({ path: "/", ua: BROWSER, status: 200, ms: 1, addr: a, rawAddr: a }); m.request({ path: "/", ua: BROWSER, status: 200, ms: 1, addr: a, rawAddr: a }); }
      const est = m.snapshot().days[0].users_ext;
      assert.ok(Math.abs(est - n) / n < 0.03, `${n} -> ${est}`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test("visitors: a full field is capped at m*ln(m), an empty one is zero", () => {
  const t = { v: Date.parse("2026-12-15T08:00:00Z") }, dir = mkdir();
  try {
    const bits = Buffer.alloc(8192, 0xff);
    fs.writeFileSync(path.join(dir, "visitors-today.json"), JSON.stringify({ v: 1, day: "2026-12-15", key: "ab".repeat(32), bits: bits.toString("base64") }));
    const m = mk(dir, t);
    m.request({ path: "/", ua: BROWSER, status: 200, ms: 1, addr: "x", rawAddr: "x" });
    assert.equal(m.snapshot().days[0].users_ext, Math.round(65536 * Math.log(65536)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("visitors: no address appears in the sketch file, the key file or metrics.json", () => {
  const t = { v: Date.parse("2026-12-15T08:00:00Z") }, dir = mkdir();
  try {
    const m = mk(dir, t);
    const addrs = Array.from({ length: 30 }, (_, i) => v4(203, 0, 113, i + 1)).concat(["2001:db8:1:2::/64"]);
    for (const a of addrs) m.request({ path: "/", ua: BROWSER + " visitor-agent-token", status: 200, ms: 1, addr: a, rawAddr: a });
    m.flush();
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    assert.deepEqual(files.sort(), ["metrics.json", "visitors-today.json"]);
    for (const f of files) {
      const raw = fs.readFileSync(path.join(dir, f), "utf8");
      for (const a of addrs) assert.ok(!raw.includes(a), `${f} contains an address`);
      assert.ok(!/\d+\.\d+\.\d+\.\d+/.test(raw) && !raw.includes("visitor-agent-token") && !raw.includes("Firefox"), f);
    }
    const sk = JSON.parse(fs.readFileSync(path.join(dir, "visitors-today.json"), "utf8"));
    assert.deepEqual(Object.keys(sk).sort(), ["bits", "day", "key", "v"]);
    assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")).length, 0, "atomic write leaves no temp file");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("archive: thin permanent day rows, split start is partial, old days stay mixed", () => {
  const t = { v: Date.parse("2026-12-10T10:00:00Z") }, dir = mkdir();
  try {
    // a metrics.json written before the split: two days of old counters, no org, no archive
    const old = { v: 1, hours: { "2026-12-10T09": { ...emptyOld(), req: { page: 7, api: 2, bot: 1 }, work: { web: 3 }, rl: 1, bytes_out: 500 } }, days: { "2026-12-09": { ...emptyOld(), req: { page: 5, health: 4 }, users: 3 }, "2026-12-10": { ...emptyOld(), req: { page: 7, api: 2, bot: 1 }, work: { web: 3 }, rl: 1, bytes_out: 500, users: 6 } } };
    fs.writeFileSync(path.join(dir, "metrics.json"), JSON.stringify(old));
    const m = mk(dir, t);
    m.request({ path: "/", ua: BROWSER, status: 200, ms: 5, addr: v4(203, 0, 113, 1), rawAddr: v4(203, 0, 113, 1) });
    m.work({ channel: "web", verdict: "gruen", org: "ext" });
    m.request({ path: "/api/check", ua: "curl/8", status: 429, ms: 5, addr: v4(203, 0, 113, 2), rawAddr: v4(203, 0, 113, 2) });
    t.v = Date.parse("2026-12-11T10:00:00Z");
    m.request({ path: "/", ua: BROWSER, status: 200, ms: 5, addr: v4(203, 0, 113, 1), rawAddr: v4(203, 0, 113, 1) });
    const s = m.snapshot({ archive: true });
    assert.equal(s.schema_rev, 2); assert.equal(s.origin_since, "2026-12-10T10"); assert.equal(s.archive_days, 3);
    assert.deepEqual(s.archive.map((r) => [r.d, r.sep]), [["2026-12-09", "none"], ["2026-12-10", "partial"], ["2026-12-11", "full"]]);
    const [d9, d10, d11] = s.archive;
    assert.deepEqual(d9.mixed, { req: 9, real: 5, pv: 5, work: 0, rl: 0, bytes_in: 0, bytes_out: 0 });
    assert.equal(d9.ext.req, 0); assert.equal(d9.users_all, 3); assert.equal(d9.users_ext, 0);
    assert.equal(d10.ext.req, 1); assert.equal(d10.ext.pv, 1); assert.equal(d10.ext.work, 1); assert.deepEqual(d10.ext.ch, { web: 1 });
    assert.equal(d10.mon.req, 1); assert.equal(d10.mon.rl, 1);
    assert.deepEqual(d10.mixed, { req: 10, real: 9, pv: 7, work: 3, rl: 1, bytes_in: 0, bytes_out: 500 }, "what was counted before the split in that day, not beautified");
    assert.equal(d11.sep, "full"); assert.deepEqual(d11.mixed, { req: 0, real: 0, pv: 0, work: 0, rl: 0, bytes_in: 0, bytes_out: 0 }); assert.equal(d11.users_ext, 1);
    const days = s.days;
    assert.equal(days[1].sep, "partial"); assert.equal(days[1].users, 7, "partial day shows the old all-origin number (6 stored + 1 new sender)"); assert.equal(days[2].users, 1);
    // rows survive the pruning of hour and day buckets and a restart
    m.flush();
    t.v = Date.parse("2029-01-01T00:00:00Z");
    const m2 = mk(dir, t);
    m2.flush(); m2.request({ path: "/", ua: BROWSER, status: 200, ms: 5, addr: "a", rawAddr: "a" }); m2.flush();
    const s2 = m2.snapshot({ archive: true, days: 5 });
    assert.deepEqual(s2.archive.map((r) => r.d), ["2026-12-09", "2026-12-10", "2026-12-11", "2029-01-01"]);
    assert.ok(!s2.days.some((d) => d.d === "2026-12-10"));
    assert.equal(m2.snapshot().archive, undefined, "rows only on request");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
function emptyOld() { return { req: {}, work: {}, cache: {}, res: { gruen: 0, gelb: 0, rot: 0 }, rl: 0, rl_by: {}, e5: 0, lat_work: { n: 0, h: [] }, lat_all: { n: 0, h: [] }, peak_min: 0, peak_min_real: 0, cpu_ms: 0, rss_max_mb: 0, bytes_in: 0, bytes_out: 0 }; }

test("archive: days before the first stored day come from legacy_days as thin mixed rows, nothing invented", () => {
  const t = { v: Date.parse("2026-12-11T10:00:00Z") }, dir = mkdir();
  try {
    const m = mk(dir, t);
    m.request({ path: "/", ua: BROWSER, status: 200, ms: 5, addr: "a", rawAddr: "a" });
    const legacy = [{ d: "2026-09-19", requests: 8123 }, { d: "2026-09-20", requests: 40 }, { d: "2026-12-11", requests: 99 }];
    const s = m.snapshot({ archive: true, legacy });
    assert.equal(s.archive_days, 3);
    assert.deepEqual(s.archive[0], { d: "2026-09-19", sep: "none", legacy: true, mixed: { req: 8123 } });
    assert.deepEqual(Object.keys(s.archive[1]).sort(), ["d", "legacy", "mixed", "sep"]);
    assert.equal(s.archive[2].d, "2026-12-11"); assert.ok(!s.archive[2].legacy, "a day with real rows is not replaced by the old counter");
    assert.equal(m.snapshot({ legacy }).archive_days, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("server: origin split, archive and visitors file over the real HTTP path", async () => {
  const s = await start({ STATS_TOKEN: TOKEN });
  try {
    const auth = { authorization: "Bearer " + TOKEN };
    const h = { "user-agent": BROWSER };
    for (let i = 0; i < 3; i++) await fetch(s.base + "/", { headers: { ...h, "x-real-ip": v4(203, 0, 113, 7) } });
    await fetch(s.base + "/", { headers: { ...h, "x-real-ip": v4(203, 0, 113, 8) } });
    await fetch(s.base + "/", { headers: { ...h, "x-real-ip": "2001:db8:1:2:aaaa::1" } });
    await fetch(s.base + "/", { headers: { ...h, "x-real-ip": "2001:db8:1:2:bbbb::9" } });   // same /64
    await fetch(s.base + "/", { headers: { ...h, "x-real-ip": v4(192, 168, 2, 9) } });
    await fetch(s.base + "/", { headers: { "user-agent": "HeadlessChrome/131", "x-real-ip": v4(203, 0, 113, 9) } });
    await fetch(s.base + "/api/check", { method: "POST", headers: { "content-type": "application/json", "user-agent": "python-requests/2", "x-real-ip": v4(203, 0, 113, 10) }, body: "{}" });
    await fetch(s.base + "/missing-page", { headers: { ...h, "x-linkwache-client": "waechter/1", "x-real-ip": v4(203, 0, 113, 11) } });
    const j = await (await fetch(s.base + "/api/stats?archive=1", { headers: auth })).json();
    assert.equal(j.schema, "dienst-stats/1"); assert.equal(j.schema_rev, 2);
    assert.equal(j.own_nets_extra, false);
    const hh = j.hours.at(-1);
    assert.equal(hh.org.ext.pv, 6, "3 + 1 + 2 (one /64)"); assert.equal(hh.org.own.pv, 1);
    assert.equal(hh.org.mon.req.bot, 2); assert.equal(hh.org.mon.req.notfound, 1, "monitor header: counted as monitoring although the agent is a browser");
    assert.equal(j.days.at(-1).users_ext, 3, "two IPv4 visitors and one IPv6 /64");
    assert.equal(j.days.at(-1).sep, "full");
    assert.equal(j.archive.at(-1).d, j.days.at(-1).d); assert.equal(j.archive.at(-1).ext.pv, 6);
    assert.equal(j.archive_days, j.archive.length);
    assert.equal((await (await fetch(s.base + "/api/stats", { headers: auth })).json()).archive, undefined);
    assert.ok(!JSON.stringify(j).includes("2001:db8"));
  } finally { await s.stop(); }
});

test("server: a check is counted for the origin of the request that caused it", async () => {
  const s = await start({ STATS_TOKEN: TOKEN });
  try {
    const install = "a".repeat(32);
    const post = (client, ua, url) => fetch(s.base + "/api/v1/check", { method: "POST", headers: { "content-type": "application/json", "x-linkwache-install": install, "x-linkwache-client": client, "user-agent": ua, "x-real-ip": v4(203, 0, 113, 5) }, body: JSON.stringify({ url, lang: "en" }) });
    assert.equal((await post("android/1", "Linkwache-Android/1", "http://example-one.invalid/")).status, 200);
    assert.equal((await post("waechter/1", BROWSER, "http://example-two.invalid/")).status, 200);
    assert.equal((await post("desktop/1", "python-requests/2", "http://example-three.invalid/")).status, 200);
    const h = (await (await fetch(s.base + "/api/stats", { headers: { authorization: "Bearer " + TOKEN } })).json()).hours.at(-1);
    assert.deepEqual(h.org.ext.work, { android: 1 });
    assert.deepEqual(h.org.mon.work, { v1_other: 1, desktop: 1 }, "monitor header and script agent are monitoring, whatever the channel");
    assert.deepEqual(h.org.own.work, {});
  } finally { await s.stop(); }
});
