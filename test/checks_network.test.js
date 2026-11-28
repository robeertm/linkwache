// The network checks of src/checks.js against a scripted fetch. The point of the product is "check a link without
// opening it": the target page must never be requested, only shortener hops (HEAD), lookup services and the sandbox.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  unwrapShortener, dnsFacts, dnsFindings, rdapFacts, rdapFindings, ctFacts, safeBrowsing, urlhaus, urlhausUrl, phishtank,
  dbFindings, urlscanSearch, urlscanSubmit, urlscanResult,
} from "../src/checks.js";

const realFetch = globalThis.fetch;
let calls;
/** Install a fetch that answers by URL substring (first matching rule), records every request. */
function script(rules) {
  calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const [needle, answer] of rules) {
      if (needle instanceof RegExp ? needle.test(String(url)) : String(url).includes(needle)) {
        const a = typeof answer === "function" ? answer(String(url), init) : answer instanceof Response ? answer.clone() : answer;
        if (a instanceof Error) throw a;
        return a;
      }
    }
    throw new Error("unexpected request to " + url);
  };
}
beforeEach(() => { calls = []; });
afterEach(() => { globalThis.fetch = realFetch; });

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const redirect = (to) => new Response(null, { status: 301, headers: { location: to } });
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();

// ── shortener resolution ─────────────────────────────────────────────────────

test("unwrapShortener follows shortener hops with HEAD and never requests the final target", async () => {
  script([
    ["bit.ly/abc", redirect("https://tinyurl.com/xyz")],
    ["tinyurl.com/xyz", redirect("https://evil.example/login")],
  ]);
  const r = await unwrapShortener("https://bit.ly/abc");
  assert.equal(r.finalUrl, "https://evil.example/login");
  assert.deepEqual(r.chain, ["https://bit.ly/abc", "https://tinyurl.com/xyz", "https://evil.example/login"]);
  assert.equal(calls.length, 2, "only the two shortener hops are requested");
  assert.ok(calls.every((c) => c.init.method === "HEAD" && c.init.redirect === "manual"));
  assert.ok(!calls.some((c) => c.url.includes("evil.example")), "the target page is never opened");
});

test("unwrapShortener leaves a non-shortener link alone without any request", async () => {
  script([]);
  const r = await unwrapShortener("https://example.org/a");
  assert.equal(r.finalUrl, "https://example.org/a");
  assert.equal(calls.length, 0);
});

test("unwrapShortener stops after 5 hops (redirect loop) and on errors or a missing Location", async () => {
  script([["bit.ly", redirect("https://bit.ly/again")]]);
  const loop = await unwrapShortener("https://bit.ly/a");
  assert.equal(calls.length, 5);
  assert.equal(loop.chain.length, 6);

  script([["bit.ly", new Error("network down")]]);
  assert.equal((await unwrapShortener("https://bit.ly/a")).finalUrl, "https://bit.ly/a");

  script([["bit.ly", new Response(null, { status: 200 })]]);
  assert.equal((await unwrapShortener("https://bit.ly/a")).chain.length, 1);
});

// ── DNS ──────────────────────────────────────────────────────────────────────

const dnsAnswer = (...a) => json({ Answer: a });

test("dnsFacts reads A/AAAA/NS/MX, strips trailing dots and detects Cloudflare by name server or address", async () => {
  script([[/type=A$/, dnsAnswer({ type: 1, data: "203.0.113.5" })], ["type=AAAA", dnsAnswer()],
    ["type=NS", dnsAnswer({ type: 2, data: "Anna.NS.Cloudflare.com." })], ["type=MX", dnsAnswer({ type: 15, data: "10 mail.example.org." })]]);
  const d = await dnsFacts("www.example.org", "example.org");
  assert.deepEqual(d.ips, ["203.0.113.5"]);
  assert.deepEqual(d.ns, ["anna.ns.cloudflare.com"]);
  assert.equal(d.cloudflare, true);
  assert.equal(d.resolves, true);
  assert.equal(d.mx.length, 1);

  script([[/type=A$/, dnsAnswer({ type: 1, data: "104.18.2.3" })], ["type=AAAA", dnsAnswer()], ["type=NS", dnsAnswer()], ["type=MX", dnsAnswer()]]);
  assert.equal((await dnsFacts("a.example", "a.example")).cloudflare, true, "Cloudflare address range");
  script([[/type=A$/, dnsAnswer({ type: 1, data: "203.0.113.5" })], ["type=AAAA", dnsAnswer()], ["type=NS", dnsAnswer()], ["type=MX", dnsAnswer()]]);
  assert.equal((await dnsFacts("a.example", "a.example")).cloudflare, false);
});

test("dnsFacts asks the second resolver when the first fails; both failing is an error, not 'does not exist'", async () => {
  script([["1.1.1.1", new Error("blocked")], [/8\.8\.8\.8.*type=A$/, dnsAnswer({ type: 1, data: "203.0.113.9" })], ["8.8.8.8", dnsAnswer()]]);
  const d = await dnsFacts("a.example", "a.example");
  assert.deepEqual(d.ips, ["203.0.113.9"]);
  assert.ok(calls.some((c) => c.url.includes("8.8.8.8")));

  script([["1.1.1.1", new Error("blocked")], ["8.8.8.8", new Error("blocked")]]);
  await assert.rejects(() => dnsFacts("a.example", "a.example"));
});

test("dnsFindings: failed lookup is only info, missing name is info, no MX is info — never a verdict on its own", () => {
  assert.deepEqual(dnsFindings({ error: true }).map((f) => f.key), ["dns-error"]);
  assert.deepEqual(dnsFindings({ resolves: false, mx: [], cloudflare: false }).map((f) => f.key), ["nxdomain"]);
  assert.deepEqual(dnsFindings({ resolves: true, mx: [], cloudflare: true }).map((f) => f.key), ["cloudflare", "no-mx"]);
  assert.deepEqual(dnsFindings({ resolves: true, mx: ["m"], cloudflare: false }), []);
  for (const f of [...dnsFindings({ resolves: false, mx: [], cloudflare: true })]) assert.equal(f.stufe, "info");
});

// ── domain age (RDAP) ────────────────────────────────────────────────────────

test("rdapFacts extracts registration date, registrar name and status; other statuses are reported as not ok", async () => {
  script([["rdap.org/domain/", json({
    events: [{ eventAction: "registration", eventDate: "2020-01-02T00:00:00Z" }, { eventAction: "last changed", eventDate: "2024-01-01T00:00:00Z" }],
    entities: [{ roles: ["abuse"] }, { roles: ["registrar"], vcardArray: ["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", "Example Registrar"]]] }],
    status: ["client transfer prohibited"],
  })]]);
  const r = await rdapFacts("example.org");
  assert.equal(r.ok, true);
  assert.equal(r.created, "2020-01-02T00:00:00Z");
  assert.equal(r.registrar, "Example Registrar");
  assert.deepEqual(r.status, ["client transfer prohibited"]);

  script([["rdap.org", json({}, 404)]]);
  assert.deepEqual(await rdapFacts("nope.example"), { ok: false, status: 404 });
  assert.ok(calls[0].url.includes("rdap.org/domain/nope.example"));
});

test("rdapFindings: age thresholds are exact — 30 days red, 31 yellow, 180 yellow, 181 none, 3 years green", () => {
  const key = (d) => rdapFindings({ ok: true, created: daysAgo(d) }).map((f) => `${f.key}:${f.stufe}`);
  assert.deepEqual(key(0), ["age-fresh:rot"]);
  assert.deepEqual(key(30), ["age-fresh:rot"]);
  assert.deepEqual(key(31), ["age-young:gelb"]);
  assert.deepEqual(key(180), ["age-young:gelb"]);
  assert.deepEqual(key(181), []);
  assert.deepEqual(key(365 * 3 - 1), []);
  assert.deepEqual(key(365 * 3), ["age-old:gruen"]);
  assert.deepEqual(rdapFindings({ ok: true, created: null }), []);
  assert.deepEqual(rdapFindings({ ok: false }).map((f) => f.key), ["rdap-none"]);
  assert.equal(rdapFindings({ ok: false })[0].stufe, "info", "an unreachable registry never raises a warning");
});

test("ctFacts: first certificate date is the minimum; empty or non-array answers are 'none'; HTTP errors are not ok", async () => {
  script([["crt.sh", json([{ not_before: "2024-05-01T00:00:00" }, { not_before: "2023-02-01T00:00:00" }, { not_before: "2025-01-01T00:00:00" }])]]);
  assert.deepEqual(await ctFacts("example.org"), { ok: true, count: 3, first: "2023-02-01T00:00:00" });
  script([["crt.sh", json([])]]);
  assert.deepEqual(await ctFacts("example.org"), { ok: true, count: 0, first: null });
  script([["crt.sh", json({ error: "x" })]]);
  assert.deepEqual(await ctFacts("example.org"), { ok: true, count: 0, first: null });
  script([["crt.sh", json([], 503)]]);
  assert.deepEqual(await ctFacts("example.org"), { ok: false });
});

// ── block lists ──────────────────────────────────────────────────────────────

test("safeBrowsing: no key means skipped without any request; matches list the threat types; HTTP errors carry the status", async () => {
  script([]);
  assert.deepEqual(await safeBrowsing("https://a.example/", ""), { ok: false, skipped: true });
  assert.equal(calls.length, 0);

  script([["threatMatches:find", json({ matches: [{ threatType: "SOCIAL_ENGINEERING" }, { threatType: "MALWARE" }] })]]);
  const r = await safeBrowsing("https://bad.example/x", "KEY");
  assert.deepEqual(r, { ok: true, matches: ["SOCIAL_ENGINEERING", "MALWARE"] });
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.threatInfo.threatEntries, [{ url: "https://bad.example/x" }]);

  script([["threatMatches:find", json({})]]);
  assert.deepEqual(await safeBrowsing("https://a.example/", "KEY"), { ok: true, matches: [] });
  script([["threatMatches:find", json({}, 403)]]);
  assert.deepEqual(await safeBrowsing("https://a.example/", "KEY"), { ok: false, status: 403 });
});

test("urlhaus host and url lookups send the key only when set and read listing state", async () => {
  script([["/v1/host/", json({ query_status: "ok", url_count: "7" })]]);
  assert.deepEqual(await urlhaus("evil.example", "K"), { ok: true, listed: true, count: 7 });
  assert.equal(calls[0].init.headers["Auth-Key"], "K");
  assert.equal(calls[0].init.body, "host=evil.example");

  script([["/v1/host/", json({ query_status: "no_results" })]]);
  assert.deepEqual(await urlhaus("fine.example", ""), { ok: true, listed: false, count: 0 });
  assert.equal(calls[0].init.headers["Auth-Key"], undefined);

  script([["/v1/url/", json({ query_status: "ok", url_status: "online" })]]);
  assert.deepEqual(await urlhausUrl("https://evil.example/a?b=c", "K"), { ok: true, listed: true, status: "online" });
  assert.equal(calls[0].init.body, "url=" + encodeURIComponent("https://evil.example/a?b=c"));

  script([["/v1/url/", json({}, 401)]]);
  assert.deepEqual(await urlhausUrl("https://a.example/", ""), { ok: false, status: 401 });
});

test("phishtank: listing, validity and verification flags are read separately", async () => {
  script([["phishtank", json({ results: { in_database: true, valid: true, verified: false, url: "https://x.example/" } })]]);
  assert.deepEqual(await phishtank("https://x.example/"), { ok: true, listed: true, valid: true, verified: false, url: "https://x.example/" });
  script([["phishtank", json({ results: { in_database: false } })]]);
  assert.deepEqual(await phishtank("https://x.example/"), { ok: true, listed: false, valid: false, verified: false, url: "" });
  script([["phishtank", json({}, 509)]]);
  assert.deepEqual(await phishtank("https://x.example/"), { ok: false, status: 509 });
});

test("dbFindings: a hit is red; a listed-but-invalid phishing entry is not; clean lists only count the ones that answered", () => {
  assert.deepEqual(dbFindings({ sb: { ok: true, matches: ["MALWARE", "SOCIAL_ENGINEERING"] } }).map((f) => [f.key, f.stufe, f.p.types]),
    [["safebrowsing", "rot", "MALWARE, SOCIAL_ENGINEERING"]]);
  assert.equal(dbFindings({ uh: { ok: true, listed: true, count: 3 } })[0].key, "urlhaus");
  assert.equal(dbFindings({ pt: { ok: true, listed: true, valid: true, verified: true } })[0].p.verified, true);
  assert.equal(dbFindings({ us: { ok: true, malicious: true } })[0].key, "urlscan-verdict");
  // a phishing entry that was marked invalid (false alarm) must not turn red
  assert.deepEqual(dbFindings({ pt: { ok: true, listed: true, valid: false } }).map((f) => f.key), ["db-clean"]);
  assert.deepEqual(dbFindings({ sb: { ok: true, matches: [] }, uh: { ok: true, listed: false }, pt: { ok: false } }).map((f) => [f.key, f.p.n]), [["db-clean", 2]]);
  assert.deepEqual(dbFindings({ sb: { ok: false }, uh: { ok: false } }), [], "no list answered: no claim of 'clean'");
});

// ── urlscan sandbox ──────────────────────────────────────────────────────────

test("urlscanSearch maps hits and flags a malicious verdict; failures are not ok", async () => {
  script([["urlscan.io/api/v1/search", json({ total: 2, results: [
    { task: { time: "t1", url: "https://a.example/", uuid: "u1" }, verdicts: { overall: { malicious: false } } },
    { task: { time: "t2", url: "https://a.example/x", uuid: "u2" }, verdicts: { overall: { malicious: true } } }] })]]);
  const r = await urlscanSearch("a.example");
  assert.equal(r.ok, true);
  assert.equal(r.total, 2);
  assert.equal(r.malicious, true);
  assert.equal(r.hits[1].uuid, "u2");
  script([["urlscan.io", json({}, 429)]]);
  assert.deepEqual(await urlscanSearch("a.example"), { ok: false });
});

test("urlscanSubmit needs a key, submits unlisted, and keeps only a short error text", async () => {
  script([]);
  assert.deepEqual(await urlscanSubmit("https://a.example/", ""), { ok: false, skipped: true });
  assert.equal(calls.length, 0);

  script([["/scan/", json({ uuid: "u9", api: "https://urlscan.io/api/v1/result/u9/", result: "https://urlscan.io/result/u9/" })]]);
  const r = await urlscanSubmit("https://a.example/", "K");
  assert.deepEqual([r.ok, r.uuid, r.status], [true, "u9", "pending"]);
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.visibility, "unlisted");
  assert.equal(calls[0].init.headers["API-Key"], "K");

  script([["/scan/", new Response("x".repeat(500), { status: 400 })]]);
  const bad = await urlscanSubmit("https://a.example/", "K");
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);
  assert.equal(bad.text.length, 200);
});

test("urlscanResult: 404 means still pending; a finished scan keeps its screenshot only when the image exists", async () => {
  script([["/result/", new Response("", { status: 404 })]]);
  assert.deepEqual(await urlscanResult("u1", ""), { ok: true, status: "pending" });
  script([["/result/", new Response("", { status: 500 })]]);
  assert.deepEqual(await urlscanResult("u1", ""), { ok: false, status: 500 });

  const done = { page: { title: "T", url: "https://a.example/", ip: "203.0.113.1", country: "DE" },
    verdicts: { overall: { malicious: true, score: 100, categories: ["phishing"], brands: [{ name: "Bank" }] } },
    stats: { requests: 4 }, data: { requests: [{ response: { failed: { type: "Document", errorText: "net::ERR_NAME_NOT_RESOLVED" } } }] } };
  script([["/result/", json(done)], ["/screenshots/", new Response(null, { status: 200 })]]);
  const ok = await urlscanResult("u1", "K");
  assert.equal(ok.malicious, true);
  assert.deepEqual(ok.brands, ["Bank"]);
  assert.equal(ok.screenshot, "https://urlscan.io/screenshots/u1.png");
  assert.equal(ok.loadError, "net::ERR_NAME_NOT_RESOLVED");
  assert.equal(calls.find((c) => c.url.includes("/screenshots/")).init.method, "HEAD");

  // the 404 placeholder image of a page the sandbox could not load must not be shown as "this is what the page looks like"
  script([["/result/", json(done)], ["/screenshots/", new Response(null, { status: 404 })]]);
  assert.equal((await urlscanResult("u1", "")).screenshot, null);
  // a failing HEAD keeps the image rather than hiding it
  script([["/result/", json(done)], ["/screenshots/", new Error("boom")]]);
  assert.equal((await urlscanResult("u1", "")).screenshot, "https://urlscan.io/screenshots/u1.png");
});
