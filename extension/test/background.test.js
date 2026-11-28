// The extension's service worker (background.js) end to end against an in-memory browser: what happens to a clicked link
// (allowlist, cache, local rules, server, failure), what is written to storage (cache, allowlist, install id, log) and
// which domains get blocked. The browser API is a small fake; the server is a scripted fetch.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { b64urlDecode } from "../src/logic.js";
import { extensionStrings } from "../scripts/build.mjs";
import { LANGS } from "../../src/i18n.js";

// ── fake browser ─────────────────────────────────────────────────────────────
const store = {};
const listeners = {};
const tabCalls = [];
const dnr = { rules: new Map(), updates: [] };
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const fire = (name) => ({ addListener: (fn) => { listeners[name] = fn; } });

globalThis.chrome = {
  runtime: {
    getManifest: () => ({ version: "9.9.9" }),
    getURL: (p) => "chrome-extension://lw/" + p,
    onMessage: fire("message"), onInstalled: fire("installed"), onStartup: fire("startup"),
    openOptionsPage: () => {},
  },
  storage: { local: {
    get: async (keys) => { const out = {}; for (const k of [].concat(keys)) if (k in store) out[k] = clone(store[k]); return out; },
    set: async (o) => { for (const [k, v] of Object.entries(o)) store[k] = clone(v); },
    remove: async (k) => { for (const x of [].concat(k)) delete store[x]; },
  } },
  i18n: { getUILanguage: () => "en-US" },
  permissions: { contains: async () => true },
  tabs: {
    update: async (id, o) => { tabCalls.push({ op: "update", id, ...o }); },
    create: async (o) => { tabCalls.push({ op: "create", ...o }); },
    remove: async (id) => { tabCalls.push({ op: "remove", id }); },
  },
  webNavigation: { onBeforeNavigate: fire("navigate") },
  declarativeNetRequest: {
    updateSessionRules: async (o) => {
      dnr.updates.push(o);
      for (const id of o.removeRuleIds || []) dnr.rules.delete(id);
      for (const r of o.addRules || []) dnr.rules.set(r.id, r);
    },
    getSessionRules: async () => [...dnr.rules.values()],
  },
};

const SERVER = "https://lw.example";
let fetchCalls;
let answer;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  fetchCalls.push({ url: String(url), body: init && init.body ? JSON.parse(init.body) : null });
  const a = typeof answer === "function" ? answer() : answer;
  if (a instanceof Error) throw a;
  return new Response(JSON.stringify(a.body), { status: a.status || 200, headers: { "content-type": "application/json" } });
};

// "lw-strings" only exists inside the bundle (extension/scripts/build.mjs generates it): resolve it to the same generated texts.
let tmpDir;
before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-bg-test-"));
  const strings = path.join(tmpDir, "lw-strings.mjs");
  fs.writeFileSync(strings, `export const LANGS = ${JSON.stringify(LANGS)};\nexport const STRINGS = ${JSON.stringify(extensionStrings())};\n`);
  const hook = `export async function resolve(s, c, next) { return s === "lw-strings" ? { url: ${JSON.stringify(pathToFileURL(strings).href)}, shortCircuit: true } : next(s, c); }`;
  register("data:text/javascript," + encodeURIComponent(hook));
  await import("../src/background.js");
});
after(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });
beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  store.settings = { server: SERVER, scope: "url", paused: false, lang: "en" };
  tabCalls.length = 0; dnr.rules.clear(); dnr.updates.length = 0; fetchCalls = [];
  answer = { body: { api: 1, stufe: "gruen", findings: [], server: "1", rules: 2 } };
});
process.on("exit", () => { globalThis.fetch = realFetch; });

const SENDER = { tab: { id: 7, index: 2 } };
const send = (m, sender = SENDER) => new Promise((resolve) => { listeners.message(m, sender, resolve); });
const check = (url, mode = "same") => send({ t: "check", url, mode });
const warned = () => { const u = tabCalls.find((c) => c.url && c.url.includes("warning.html#d=")); return u && b64urlDecode(u.url.split("#d=")[1]); };

// ── the click decision ───────────────────────────────────────────────────────

test("links that are not http(s) are never checked or touched", async () => {
  for (const u of ["javascript:alert(1)", "mailto:a@example.org", "ftp://example.org/", "not a url"]) {
    assert.deepEqual(await check(u), { act: "pass" });
  }
  assert.equal(fetchCalls.length, 0);
  assert.equal(tabCalls.length, 0);
});

test("paused: every link passes without a lookup", async () => {
  store.settings.paused = true;
  assert.deepEqual(await check("https://anything.example/"), { act: "pass" });
  assert.equal(fetchCalls.length, 0);
});

test("a clean answer opens the link, is cached, and the second click needs no server", async () => {
  const r = await check("https://shop.example/a?x=1#y");
  assert.deepEqual(r, { act: "open", source: "server" });
  assert.equal(fetchCalls.length, 1);
  // only scheme://host/path leaves the device: no query, no fragment
  assert.equal(fetchCalls[0].body.url, "https://shop.example/a");
  assert.equal(fetchCalls[0].url, SERVER + "/api/v1/check");
  assert.deepEqual(await check("https://shop.example/a?other=2"), { act: "open", source: "cache" });
  assert.equal(fetchCalls.length, 1, "served from the cache");
  const entry = store.cache["shop.example/a"];
  assert.equal(entry.st, "gruen");
  assert.equal(entry.ttl, 6 * 3600);
});

test("an answer from a server without a rules version is never trusted from the cache (older rules)", async () => {
  answer = { body: { api: 1, stufe: "gruen", findings: [] } };
  await check("https://shop.example/a");
  assert.equal(store.cache["shop.example/a"].r, 1);
  await check("https://shop.example/a");
  assert.equal(fetchCalls.length, 2);
});

test("yellow: the link is not opened, the warning page gets the findings, the tab is the sender's for 'same'", async () => {
  answer = { body: { api: 1, stufe: "gelb", findings: [{ key: "tld", stufe: "gelb", p: {} }, { key: "ok", stufe: "gruen", p: {} }] } };
  const r = await check("https://cheap.example/x", "same");
  assert.deepEqual(r, { act: "warn", level: "gelb" });
  const w = warned();
  assert.equal(w.u, "https://cheap.example/x");
  assert.equal(w.s, "gelb");
  assert.deepEqual(w.f.map((f) => f.key), ["tld"], "green findings are dropped");
  assert.equal(w.m, "same");
  assert.equal(tabCalls[0].op, "update");
  assert.equal(tabCalls[0].id, 7);
  assert.equal(store.cache["cheap.example/x"].ttl, 24 * 3600);
});

test("a new-tab click opens the warning in a new tab next to the opener", async () => {
  answer = { body: { api: 1, stufe: "gelb", findings: [] } };
  await check("https://cheap.example/x", "fg");
  assert.equal(tabCalls[0].op, "create");
  assert.equal(tabCalls[0].active, true);
  assert.equal(tabCalls[0].openerTabId, 7);
  assert.equal(tabCalls[0].index, 3);
  await check("https://cheap2.example/x", "bg");
  assert.equal(tabCalls[1].active, false);
});

test("a server that cannot be reached never lets the link open silently: level 'off' with the honest reason", async () => {
  answer = Object.assign(new TypeError("Load failed"), {});
  const r = await check("https://unknown.example/");
  assert.deepEqual(r, { act: "warn", level: "off" });
  const w = warned();
  assert.equal(w.s, "off");
  assert.equal(w.e, "network");
  assert.equal(w.h, "lw.example");
  assert.equal(store.cache && store.cache["unknown.example/"], undefined, "a failure is never cached as an answer");
});

test("without a server address the warning says so instead of opening", async () => {
  store.settings.server = "";
  assert.deepEqual(await check("https://unknown.example/"), { act: "warn", level: "off" });
  assert.equal(warned().e, "noserver");
  assert.equal(fetchCalls.length, 0);
});

test("a server answer that is not a v1 answer is a failure, not a green light", async () => {
  answer = { body: { stufe: "gruen" } };
  assert.deepEqual(await check("https://x.example/"), { act: "warn", level: "off" });
  assert.equal(warned().e, "server");
});

test("local red rules decide without the server: cached 24 h, domain blocked for the whole browser", async () => {
  const r = await check("https://paypal.com.secure-login.example/verify");
  assert.deepEqual(r, { act: "warn", level: "rot" });
  assert.equal(fetchCalls.length, 0);
  assert.equal(warned().s, "rot");
  const e = store.cache["paypal.com.secure-login.example/verify"];
  assert.equal(e.st, "rot");
  assert.equal(e.ttl, 24 * 3600);
  const rules = [...dnr.rules.values()];
  assert.equal(rules.length, 1);
  assert.deepEqual(rules[0].condition.requestDomains, ["secure-login.example"]);
  assert.deepEqual(rules[0].condition.resourceTypes, ["main_frame"]);
  assert.match(rules[0].action.redirect.regexSubstitution, /^chrome-extension:\/\/lw\/warning\.html#r=\\1$/);
});

test("a wrapped link is judged by its real target, and a trusted wrapper host does not whitelist it", async () => {
  answer = { body: { api: 1, stufe: "gelb", findings: [] } };
  const r = await check("https://www.google.com/url?q=" + encodeURIComponent("https://evil.example/login"));
  assert.deepEqual(r, { act: "warn", level: "gelb" });
  assert.equal(fetchCalls[0].body.url, "https://evil.example/login");
  assert.equal(warned().w, true);
});

test("allowlist: a user-allowed domain opens without any lookup; look-alikes of built-in sites do not", async () => {
  store.allow = ["friend.example"];
  assert.deepEqual(await check("https://www.friend.example/a"), { act: "open", source: "allowlist" });
  assert.equal(fetchCalls.length, 0);
  assert.deepEqual(await check("https://github.com/x"), { act: "open", source: "allowlist" });
  // builtin sites are allowed only while no red finding applies
  const r = await check("https://github.com@evil.example/");
  assert.notEqual(r.act, "open");
});

// ── choices on the warning page ──────────────────────────────────────────────

test("'open anyway' allows once for 2 minutes, writes the log, and keeps red domains out of the permanent allowlist", async () => {
  const t0 = Date.now();
  await send({ t: "proceed", domain: "b.example", always: true, stufe: "gelb" });
  await send({ t: "proceed", domain: "a.example", always: true, stufe: "gelb" });
  await send({ t: "proceed", domain: "evil.example", always: true, stufe: "rot" });
  assert.deepEqual(store.allow, ["a.example", "b.example"], "sorted, red never added");
  assert.ok(store.once["evil.example"] > t0 + 100000 && store.once["evil.example"] <= Date.now() + 120000);
  assert.deepEqual(store.log.map((l) => l.d), ["evil.example", "a.example", "b.example"]);
  assert.equal(store.log[0].ev, "open-anyway");
  assert.equal(store.log[0].st, "rot");
});

test("'open anyway' twice does not duplicate the allowlist entry; expired once-entries are dropped", async () => {
  store.once = { "old.example": Date.now() - 1000, "keep.example": Date.now() + 60000 };
  await send({ t: "proceed", domain: "a.example", always: true, stufe: "gelb" });
  await send({ t: "proceed", domain: "a.example", always: true, stufe: "gelb" });
  assert.deepEqual(store.allow, ["a.example"]);
  assert.ok(!("old.example" in store.once));
  assert.ok("keep.example" in store.once);
});

test("proceeding lifts the block of a red domain; recheck of a cached red domain after that is not blocked by navigation", async () => {
  await check("https://paypal.com.secure-login.example/verify");
  assert.equal(dnr.rules.size, 1);
  await send({ t: "proceed", domain: "secure-login.example", always: false, stufe: "rot" });
  assert.equal(dnr.rules.size, 0);
  await listeners.navigate({ frameId: 0, tabId: 3, url: "https://paypal.com.secure-login.example/verify" });
  assert.equal(tabCalls.filter((c) => c.op === "update").length, 1, "only the warning from the first click; no new redirect while allowed once");
});

test("the log keeps the last 50 events", async () => {
  for (let i = 0; i < 55; i++) await send({ t: "proceed", domain: "d" + i + ".example", always: false, stufe: "gelb" });
  assert.equal(store.log.length, 50);
  assert.equal(store.log[0].d, "d54.example");
});

test("'go' only follows http(s) links; 'close' removes the sender's tab", async () => {
  await send({ t: "go", url: "javascript:alert(1)", mode: "same" });
  await send({ t: "go", url: "data:text/html,x", mode: "same" });
  assert.equal(tabCalls.length, 0);
  await send({ t: "go", url: "https://a.example/", mode: "same" });
  assert.deepEqual(tabCalls[0], { op: "update", id: 7, url: "https://a.example/" });
  await send({ t: "close" });
  assert.deepEqual(tabCalls.at(-1), { op: "remove", id: 7 });
  assert.equal(await send({ t: "nonsense" }), undefined);
});

// ── navigation fallback and known-red cache ──────────────────────────────────

test("navigating to a cached red domain is redirected to the warning, subframes and allowed domains are not", async () => {
  await check("https://paypal.com.secure-login.example/verify");
  tabCalls.length = 0;
  await listeners.navigate({ frameId: 0, tabId: 3, url: "https://other.secure-login.example/anything" });
  assert.equal(tabCalls.length, 1);
  assert.equal(tabCalls[0].id, 3);
  assert.match(tabCalls[0].url, /warning\.html#r=https:\/\/other\.secure-login\.example\/anything$/);
  tabCalls.length = 0;
  await listeners.navigate({ frameId: 2, tabId: 3, url: "https://other.secure-login.example/x" });
  await listeners.navigate({ frameId: 0, tabId: 3, url: "https://unrelated.example/" });
  await listeners.navigate({ frameId: 0, tabId: 3, url: "chrome://settings" });
  assert.equal(tabCalls.length, 0);
  store.allow = ["secure-login.example"];
  await listeners.navigate({ frameId: 0, tabId: 3, url: "https://other.secure-login.example/x" });
  assert.equal(tabCalls.length, 0, "user-allowed domain");
});

test("an expired red cache entry no longer blocks navigation", async () => {
  store.cache = { "bad.example/": { st: "rot", f: [], at: Date.now() - 25 * 3600 * 1000, ttl: 24 * 3600, d: "bad.example", r: 2 } };
  await listeners.navigate({ frameId: 0, tabId: 3, url: "https://bad.example/" });
  assert.equal(tabCalls.length, 0);
});

// ── cache and rules ──────────────────────────────────────────────────────────

test("the cache never grows beyond 400 entries and drops the oldest first", async () => {
  const cache = {};
  for (let i = 0; i < 400; i++) cache["h" + i + ".example/"] = { st: "gruen", f: [], at: 1000 + i, ttl: 1e9, d: "h" + i + ".example", r: 2 };
  store.cache = cache;
  await check("https://fresh.example/");
  const keys = Object.keys(store.cache);
  assert.equal(keys.length, 400);
  assert.ok(keys.includes("fresh.example/"));
  assert.ok(!keys.includes("h0.example/"), "oldest entry dropped");
  assert.ok(keys.includes("h1.example/"));
});

test("a server with newer rules purges cached results of older rules and their blocks", async () => {
  store.cache = { "old.example/": { st: "rot", f: [], at: Date.now(), ttl: 86400, d: "old.example", r: 2 } };
  answer = { body: { api: 1, stufe: "gruen", findings: [], rules: 3 } };
  await check("https://new.example/");
  assert.equal(store.rulesSeen, 3);
  assert.ok(!("old.example/" in store.cache), "result of the older rules is gone");
  assert.equal(store.cache["new.example/"].r, 3);
  assert.equal(dnr.rules.size, 0);
  assert.ok(!dnr.updates.some((u) => (u.addRules || []).some((r) => r.condition.requestDomains.includes("old.example"))), "no block is rebuilt from the purged result");
});

test("an older-rules cache entry is ignored: the link is looked up again", async () => {
  store.cache = { "shop.example/": { st: "gruen", f: [], at: Date.now(), ttl: 86400, d: "shop.example" } };
  await check("https://shop.example/");
  assert.equal(fetchCalls.length, 1);
});

test("clearing the cache also removes all blocks", async () => {
  await check("https://paypal.com.secure-login.example/verify");
  assert.equal(dnr.rules.size, 1);
  assert.deepEqual(await send({ t: "clearCache" }), { ok: true });
  assert.deepEqual(store.cache, {});
  assert.equal(dnr.rules.size, 0);
});

// ── settings, install id, test button ────────────────────────────────────────

test("install: an install id of 32 hex digits is created once and sent with every check", async () => {
  await listeners.installed();
  assert.match(store.install, /^[0-9a-f]{32}$/);
  const id = store.install;
  await listeners.installed();
  assert.equal(store.install, id, "the id is stable");
  let sent;
  const prev = globalThis.fetch;
  globalThis.fetch = async (u, init) => { sent = init.headers; return prev(u, init); };
  await check("https://shop.example/");
  globalThis.fetch = prev;
  assert.equal(sent["x-linkwache-install"], id);
  assert.equal(sent["x-linkwache-client"], "extension/9.9.9");
});

test("a server that refuses the install id gets a fresh one once, then the check is repeated", async () => {
  store.install = "a".repeat(32);
  let n = 0;
  answer = () => (n++ === 0 ? { status: 400, body: { error: "err.install" } } : { body: { api: 1, stufe: "gruen", findings: [] } });
  assert.deepEqual(await check("https://shop.example/"), { act: "open", source: "server" });
  assert.equal(fetchCalls.length, 2);
  assert.match(store.install, /^[0-9a-f]{32}$/);
  assert.notEqual(store.install, "a".repeat(32));
});

test("testServer reports the host on success and the reason on failure, never through the cache", async () => {
  answer = { body: { api: 1, stufe: "gruen", findings: [], server: "0.8.9" } };
  assert.deepEqual(await send({ t: "testServer" }), { ok: true, host: "lw.example", server: "0.8.9" });
  assert.deepEqual(store.cache || {}, {});
  answer = { status: 429, body: { error: "rate" } };
  const bad = await send({ t: "testServer" });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "rate");
});

test("init reports paused state and localized strings", async () => {
  store.settings.paused = true;
  const r = await send({ t: "init" });
  assert.equal(r.paused, true);
  assert.ok(r.strings.checking && r.strings.ok);
});
