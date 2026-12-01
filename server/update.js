import fs from "node:fs";

// Update notice for the operator: asks GitHub once a day whether a newer release exists.
// The result only shows up in /api/health ("update") and in the log, never on the public pages.
// Switch off with UPDATE_CHECK=off. Nothing is installed automatically; the operator page (/admin, needs ADMIN_TOKEN) can file an update request that
// scripts/aktualisieren.sh --if-requested picks up on the host.
export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v || "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewer(latest, current) {
  const a = parseVersion(latest), b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** Reduce a GitHub release JSON to what the download page needs: tag, date and the assets (name, size, url, sha256). */
export function parseRelease(j) {
  if (!j || !parseVersion(j.tag_name)) return null;
  const assets = (Array.isArray(j.assets) ? j.assets : [])
    .filter((a) => a && typeof a.name === "string" && /^https:\/\//.test(String(a.browser_download_url || "")))
    .map((a) => {
      const m = /^sha256:([0-9a-f]{64})$/i.exec(String(a.digest || ""));
      return { name: a.name, size: Number(a.size) || 0, url: a.browser_download_url, sha256: m ? m[1].toLowerCase() : "" };
    });
  return {
    tag: String(j.tag_name),
    version: String(j.tag_name).replace(/^v/, ""),
    date: String(j.published_at || j.created_at || "").slice(0, 10),
    assets,
  };
}

/** Lines of a SHA256SUMS.txt ("<hex>  <name>" or "<hex> *<name>") -> { name: hex }. */
export function parseSums(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m) out[m[2]] = m[1].toLowerCase();
  }
  return out;
}

/** When GitHub says the anonymous limit is used up (403/429), when may we ask again? ms epoch, or 0 when it gave no hint. */
function retryAfter(r) {
  if (r.status !== 403 && r.status !== 429) return 0;
  const h = (n) => (r.headers && typeof r.headers.get === "function" ? r.headers.get(n) : null);
  const wait = Number(h("retry-after"));
  if (wait > 0) return Date.now() + wait * 1000;
  const reset = Number(h("x-ratelimit-reset"));
  return reset > 0 && String(h("x-ratelimit-remaining")) === "0" ? reset * 1000 : 0;
}

async function getJson(repo, fetchFn, token = "") {
  const headers = { accept: "application/vnd.github+json", "user-agent": "linkwache-update-check" };
  if (token) headers.authorization = "Bearer " + token;   // optional: lifts the 60-per-hour limit per address
  const r = await fetchFn(`https://api.github.com/repos/${repo}/releases/latest`, { headers, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw Object.assign(new Error("HTTP " + r.status), { retryAt: retryAfter(r) });
  return r.json();
}

const UNIT = { bytes: 1, byte: 1, kb: 1024, mb: 1048576, gb: 1073741824 };

/** Release page without the API: github.com is not subject to the anonymous API limit (which a shared address uses up).
 *  /releases/latest redirects to the tag; the expanded asset list of that tag names every file with size and sha256. */
export async function fetchReleaseWeb(repo, fetchFn = fetch) {
  const opts = { headers: { "user-agent": "linkwache-update-check" }, signal: AbortSignal.timeout(10000) };
  const r = await fetchFn(`https://github.com/${repo}/releases/latest`, { ...opts, redirect: "manual" });
  const m = /\/releases\/tag\/([^/?#\s]+)/.exec((r.headers && typeof r.headers.get === "function" && r.headers.get("location")) || "");
  if (!m) throw new Error("no release redirect");
  const tag = decodeURIComponent(m[1]);
  if (!parseVersion(tag)) return null;
  const h = await fetchFn(`https://github.com/${repo}/releases/expanded_assets/${encodeURIComponent(tag)}`, opts);
  if (!h.ok) throw new Error("HTTP " + h.status);
  const html = await h.text();
  const assets = [];
  let date = "";
  for (const li of html.match(/<li\b[\s\S]*?<\/li>/g) || []) {
    const a = /href="(\/[^"\s]+\/releases\/download\/[^"\/]+\/([^"\/]+))"/.exec(li);
    if (!a) continue;
    const d = /sha256:([0-9a-f]{64})/i.exec(li);
    const z = />\s*([\d.]+)\s*(Bytes?|KB|MB|GB)\s*</i.exec(li);
    assets.push({ name: decodeURIComponent(a[2]), size: z ? Math.round(Number(z[1]) * UNIT[z[2].toLowerCase()]) : 0, url: "https://github.com" + a[1], sha256: d ? d[1].toLowerCase() : "" });
    if (!date) date = (/datetime="(\d{4}-\d\d-\d\d)/.exec(li) || [])[1] || "";
  }
  if (!assets.length) throw new Error("no assets in the release page");
  return { tag, version: tag.replace(/^v/, ""), date, assets };
}

/** Latest release incl. assets; missing digests are filled from the SHA256SUMS.txt asset when there is one.
 *  The API is asked first; when it fails (rate limit, outage) the release page is read instead. */
export async function fetchRelease(repo, fetchFn = fetch, token = "") {
  let j;
  try { j = await getJson(repo, fetchFn, token); }
  catch (e) {
    try { return await fetchReleaseWeb(repo, fetchFn); } catch { throw e; }   // report the API failure (and its reset time)
  }
  const rel = parseRelease(j);
  if (!rel) return null;
  const sums = rel.assets.find((a) => a.name === "SHA256SUMS.txt");
  if (sums && rel.assets.some((a) => !a.sha256)) {
    try {
      const r = await fetchFn(sums.url, { headers: { "user-agent": "linkwache-update-check" }, signal: AbortSignal.timeout(10000) });
      if (r.ok) { const map = parseSums(await r.text()); for (const a of rel.assets) if (!a.sha256 && map[a.name]) a.sha256 = map[a.name]; }
    } catch { /* digest stays empty, the page then shows no checksum */ }
  }
  return rel;
}

export async function fetchLatest(repo, fetchFn = fetch, token = "") {
  const j = await getJson(repo, fetchFn, token);
  return parseVersion(j.tag_name) ? String(j.tag_name).replace(/^v/, "") : null;
}

// info.latest is set only while a newer release exists; info.release always holds the latest published release (download page).
export function startUpdateCheck(info, { current, repo, enabled = true, fetchFn = fetch, log = console.log, every = 20 * 60000, quick = 5 * 60000, token = "", cacheFile = "" } = {}) { // every 20 min: a new release (and the assets attached after it: APK, notarised macOS files) show up on the download page soon; the page read has no rate limit, the API is only asked first
  if (!enabled || !repo) return null;
  // After a start or a rate limit the page keeps showing the last release we read (kept on disk), not "being prepared".
  if (cacheFile && !info.release) {
    try { const c = JSON.parse(fs.readFileSync(cacheFile, "utf8"));   // the reduced form written below, not the raw GitHub JSON
      if (c && parseVersion(c.version) && Array.isArray(c.assets)) info.release = c; } catch { /* no cache yet */ }
  }
  // Retry after `quick`; when GitHub named the moment its limit resets, wait for exactly that (asking earlier only fails again).
  const again = (retryAt = 0) => {
    if (quick <= 0) return;
    const wait = retryAt > 0 ? Math.min(Math.max(retryAt - Date.now() + Math.min(5000, quick), quick), 70 * 60000) : quick;
    const t = setTimeout(run, wait); t.unref?.();
  };
  const run = async () => {
    try {
      const rel = await fetchRelease(repo, fetchFn, token);
      const latest = rel ? rel.version : null;
      info.release = rel || undefined;   // read by the download page; never hard-coded there
      if (rel && cacheFile) { try { fs.writeFileSync(cacheFile, JSON.stringify(rel)); } catch { /* read-only data dir: the cache is only a convenience */ } }
      const was = info.latest;
      info.checkedAt = new Date().toISOString();
      info.latest = latest && isNewer(latest, current) ? latest : undefined;
      if (info.latest && info.latest !== was) log(`Update available: ${current} -> ${info.latest} (run scripts/aktualisieren.sh)`);
      // The Android APK is signed and attached some minutes AFTER the release appears: look again every
      // few minutes until it is there, so the download page never keeps saying "being prepared" for hours.
      if (!rel || !rel.assets.some((a) => /\.apk$/i.test(a.name))) again();
    } catch (e) { again(e && e.retryAt); /* offline, rate-limited or the network is not up yet right after a start: retry soon, then at the regular check */ }
  };
  run();
  const timer = setInterval(run, every);
  timer.unref?.();
  return timer;
}
