// Seiten und Textfassungen — alles übersetzt zur Anzeigezeit.
import { esc, defang } from "./util.js";
import { STUFE_EMOJI } from "./verdict.js";
import { t, findingText, verdictText, LANGS, LANG_NAMES } from "./i18n.js";
import { PAGES } from "./i18n_pages.js";
import { classify, detectOS, recommend, formatSize, REPO_RELEASES, SAFARI_GUIDE } from "./downloads.js";
import qrcode from "qrcode-generator";

/** Spendenlink: PayPal.me-Name oder eine PayPal-Mailadresse (klassischer Zahlungslink, geht mit jedem Konto). */
export function paypalLink(env) {
  if (env.PAYPAL_ME) return "https://paypal.me/" + encodeURIComponent(env.PAYPAL_ME);
  if (env.PAYPAL_MAIL) return "https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=" + encodeURIComponent(env.PAYPAL_MAIL) + "&item_name=" + encodeURIComponent("Linkwache — Kaffee") + "&currency_code=EUR";
  return "";
}

/** QR code as inline SVG (presentation attributes only, so the page CSP needs no inline style). */
export function qrSvg(text, label) {
  const q = qrcode(0, "M");
  q.addData(text);
  q.make();
  const n = q.getModuleCount(), quiet = 4;
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
  const size = n + 2 * quiet;
  return `<svg class="qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(label)}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

/** The public address of this installation (operator setting PUBLIC_URL / SITE_URL), without a trailing slash. */
export function siteUrl(env) {
  return String(env.SITE_URL || "").replace(/\/+$/, "");
}

function langSwitch(lang, path) {
  // kein Inline-JavaScript mehr: der Pfad steckte in onchange und ließ sich über /r/<id> zu Code machen (XSS)
  return `<select class="lang" aria-label="Language" data-path="${esc(path)}">` +
    LANGS.map((l) => `<option value="${l}"${l === lang ? " selected" : ""}>${LANG_NAMES[l]}</option>`).join("") + `</select>`;
}

export function page({ lang, title, body, env, noindex = false, extraHead = "", path = "/", client = {} }) {
  const cfg = { lang, ...client, s: { checking: t(lang, "home.checking"), check: t(lang, "home.check"), copied: t(lang, "r.copied"), copy: t(lang, "r.copy"),
    wait: t(lang, "wait.check"), clip: t(lang, "err.clip"), net: t(lang, "err.net"), fail: t(lang, "err.fail"), timeout: t(lang, "err.timeout") } };
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(t(lang, "site.desc"))}">
${noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${esc(siteUrl(env))}${esc(path)}?lang=${lang}">` + LANGS.map((l) => `<link rel="alternate" hreflang="${l}" href="${esc(siteUrl(env))}${esc(path)}?lang=${l}">`).join("") + `<link rel="alternate" hreflang="x-default" href="${esc(siteUrl(env))}${esc(path)}">`}
<link rel="stylesheet" href="/style.css?v=${esc(env.ASSET_VER || "1")}"><script src="/theme.js?v=${esc(env.ASSET_VER || "1")}"></script><link rel="icon" href="/icon.svg"><link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#0c0d16">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(t(lang, "site.desc"))}"><meta property="og:url" content="${esc(siteUrl(env))}${esc(path)}">
${extraHead}<script type="application/json" id="lw">${JSON.stringify(cfg).replace(/</g, "\\u003c")}</script></head><body>
<header class="top"><a class="brand" href="/?lang=${lang}"><span class="wappen"><img src="/icon.svg" alt=""></span><span>${esc(env.SITE_NAME || "Linkwache")}<small>${esc(t(lang, "site.tagline"))}</small></span></a>
<nav><a href="/?lang=${lang}#so-gehts">${esc(t(lang, "nav.how"))}</a><a href="/download?lang=${lang}">${tp(lang, "dl.nav", env)}</a><a href="/impressum.html">${esc(t(lang, "nav.legal"))}</a><button class="theme" id="theme" type="button" aria-label="Theme">🌙</button>${langSwitch(lang, path)}</nav></header>
<main>${body}</main>
<footer><p>${esc(t(lang, "foot.note"))}</p>
${paypalLink(env) ? `<p><a class="btn coffee" href="${esc(paypalLink(env))}" rel="noopener" target="_blank">${esc(t(lang, "foot.coffee"))}</a></p>` : ""}
<p class="small"><a href="/impressum.html?lang=${lang}">${esc(t(lang, "nav.legal"))}</a> · <a href="/datenschutz.html?lang=${lang}">${esc(t(lang, "foot.privacy"))}</a> · <a href="https://github.com/robeertm/linkwache" rel="noopener">${esc(t(lang, "foot.source"))}</a></p></footer>
<script src="/app.js?v=${esc(env.ASSET_VER || "1")}" defer></script></body></html>`;
}

export function homePage(lang, env) {
  const mail = env.CONTACT_MAIL || ("pruefen@" + String(env.SITE_URL || "linkwache.de").replace(/^https?:\/\//, ""));
  const bot = env.TELEGRAM_BOT ? `<a href="https://t.me/${esc(env.TELEGRAM_BOT)}" rel="noopener">@${esc(env.TELEGRAM_BOT)}</a>` : "Telegram";
  const step = (h, p) => `<div class="step"><h3>${esc(t(lang, h))}</h3><p>${p}</p></div>`;
  const body = `
  <h1>${esc(t(lang, "home.h1"))}</h1>
  <p class="lead">${esc(t(lang, "home.lead"))}</p>
  <form class="paste" id="form">
    <label for="url" class="small">${esc(t(lang, "home.label"))}</label>
    <textarea id="url" name="url" placeholder="${esc(t(lang, "home.placeholder"))}" autocomplete="off" autocapitalize="off" spellcheck="false"></textarea>
    <div class="row"><button class="btn big" id="go" type="submit">${esc(t(lang, "home.check"))}</button>
    <button class="btn ghost" id="pastebtn" type="button">${esc(t(lang, "home.paste"))}</button></div>
    <p class="hint">${esc(t(lang, "home.hint"))}</p>
  </form>
  <div id="out" class="result" hidden></div>
  <section id="so-gehts">
    <h2>${esc(t(lang, "home.how.h"))}</h2>
    <div class="steps">${step("home.s1.h", esc(t(lang, "home.s1.p")))}${step("home.s2.h", esc(t(lang, "home.s2.p")))}${step("home.s3.h", esc(t(lang, "home.s3.p")))}</div>
    <h2>${esc(t(lang, "home.fast.h"))}</h2>
    <div class="steps">
      ${step("home.android.h", esc(t(lang, "home.android.p")))}
      ${step("home.ios.h", esc(t(lang, "home.ios.p")) + ` <a href="/kurzbefehl.html?lang=${lang}">${esc(t(lang, "home.ios.link"))}</a>`)}
      ${env.MAIL_IN !== "off" ? step("home.mail.h", esc(t(lang, "home.mail.p", { mail: "{m}" })).replace("{m}", `<a href="mailto:${esc(mail)}">${esc(mail)}</a>`)) : ""}
      ${env.TELEGRAM_BOT ? step("home.tg.h", esc(t(lang, "home.tg.p", { bot: "{b}" })).replace("{b}", bot)) : ""}
    </div>
    <p class="appnote">${tp(lang, "home.app.p", env)}</p>
    <h2>${esc(t(lang, "home.what.h"))}</h2>
    <p class="small">${esc(t(lang, "home.what.p"))}</p>
  </section>`;
  return page({ lang, title: `${env.SITE_NAME || "Linkwache"} — ${t(lang, "site.tagline")}`, body, env, path: "/" });
}

export function resultCard(r, env, lang) {
  const v = verdictText(lang, r.verdict);
  const f = r.findings || [];
  const scan = r.scan || {};
  const shareUrl = `${env.SITE_URL}/r/${r.id}`;
  const facts = r.facts || {};
  const rd = facts.rdap || {};
  const dns = facts.dns || {};
  const li = f.map((x) => { const tx = findingText(lang, x); return `<li class="f ${x.stufe}"><span class="dot" aria-hidden="true"></span><div><b>${["rot","gelb","gruen"].includes(x.stufe) ? `<span class="vh">${esc(t(lang, "stufe." + x.stufe))}: </span>` : ""}${esc(tx.titel)}</b>${esc(tx.text)}</div></li>`; }).join("");
  const scanBlock = scan.status === "done" && !scan.screenshot
    ? `<div class="pending noshot">${esc(t(lang, "r.noshot"))}${scan.loadError ? " " + esc(t(lang, "r.noshot.err", { e: scan.loadError })) : ""} <a href="${esc(scan.reportUrl)}" rel="noopener" target="_blank">${esc(t(lang, "r.shot.report"))}</a></div>`
    : scan.status === "done"
    ? `<figure class="shot"><img src="${esc(scan.screenshot)}" alt="Screenshot" loading="lazy">
       <figcaption>${esc(t(lang, "r.shot"))}${scan.title ? " " + esc(t(lang, "r.shot.title", { t: scan.title })) : ""}${scan.country ? " " + esc(t(lang, "r.shot.server", { c: scan.country })) : ""} <a href="${esc(scan.reportUrl)}" rel="noopener" target="_blank">${esc(t(lang, "r.shot.report"))}</a></figcaption></figure>`
    : scan.status === "pending" ? `<div class="pending" data-poll="${esc(r.id)}">${esc(t(lang, "r.pending"))}</div>`
      : scan.status === "timeout" ? `<div class="pending">${esc(t(lang, "r.timeout"))}</div>` : "";
  const dbTxt = (x, fn) => (!x || x.error) ? t(lang, "r.na") : x.skipped ? t(lang, "r.notsetup") : !x.ok ? t(lang, "r.na") : fn(x);

  return `<section class="verdict ${r.verdict.stufe}">
<div class="ampel">${STUFE_EMOJI[r.verdict.stufe]}</div>
<div><div class="stufe">${esc(v.stufe)}</div><h1>${esc(v.kurz)}</h1><p class="rat">${esc(v.rat)}</p></div>
</section>
<p class="url"><span class="lbl">${esc(t(lang, "r.checked"))}</span> <code>${esc(defang(r.url))}</code>${r.chain && r.chain.length > 1 ? `<br><span class="small">${esc(t(lang, "r.unwrapped"))}: ${r.chain.map(defang).map(esc).join(" → ")}</span>` : ""}</p>
<ul class="findings">${li}</ul>
${scanBlock}
<details class="facts"><summary>${esc(t(lang, "r.facts"))}</summary><table>
<tr><td>${esc(t(lang, "r.domain"))}</td><td>${esc(r.host.domain)}${r.host.sub ? ` (${esc(t(lang, "r.subdomain"))}: ${esc(r.host.sub)})` : ""}</td></tr>
<tr><td>${esc(t(lang, "r.registered"))}</td><td>${rd.created ? esc(String(rd.created).slice(0, 10)) : esc(t(lang, "r.unknown"))}${rd.registrar ? " · " + esc(rd.registrar) : ""}</td></tr>
<tr><td>${esc(t(lang, "r.ips"))}</td><td>${(dns.ips || []).map(esc).join(", ") || esc(t(lang, "r.none"))}${dns.cloudflare ? " (Cloudflare)" : ""}</td></tr>
<tr><td>${esc(t(lang, "r.ns"))}</td><td>${(dns.ns || []).map(esc).join(", ") || "–"}</td></tr>
<tr><td>${esc(t(lang, "r.mx"))}</td><td>${(dns.mx || []).length ? esc(t(lang, "r.present")) : esc(t(lang, "r.none"))}</td></tr>
<tr><td>${esc(t(lang, "r.certs"))}</td><td>${facts.ct?.ok ? (facts.ct.count ? esc(t(lang, "r.certs.n", { n: facts.ct.count, d: String(facts.ct.first).slice(0, 10) })) : esc(t(lang, "r.none"))) : esc(t(lang, "r.na"))}</td></tr>
<tr><td>${esc(t(lang, "r.dbs"))}</td><td>Safe Browsing: ${dbTxt(facts.safebrowsing, (x) => t(lang, x.matches?.length ? "r.hit" : "r.nohit"))} · URLhaus: ${dbTxt(facts.urlhaus, (x) => t(lang, x.listed ? "r.listed" : "r.nohit"))} · PhishTank: ${dbTxt(facts.phishtank, (x) => t(lang, x.listed ? "r.listed" : "r.nohit"))} · urlscan: ${dbTxt(facts.urlscanSearch, (x) => x.total ? t(lang, "r.scans", { n: x.total }) : t(lang, "r.noscans"))}</td></tr>
<tr><td>${esc(t(lang, "r.when"))}</td><td>${esc(String(r.checked).replace("T", " ").slice(0, 16))} UTC</td></tr>
</table>${facts.safebrowsing?.ok ? `<p class="small">Safe Browsing: <a href="https://developers.google.com/safe-browsing/v4/advisory" rel="noopener" target="_blank">Advisory provided by Google</a>.</p>` : ""}</details>
<div class="share"><label class="lbl" for="share">${esc(t(lang, "r.share.lbl"))}</label><input id="share" readonly value="${esc(shareUrl)}"><button class="btn" data-copy="#share">${esc(t(lang, "r.copy"))}</button>
<a class="btn ghost" href="https://wa.me/?text=${encodeURIComponent(t(lang, "r.wa.text", { kurz: v.kurz, url: shareUrl }))}" rel="noopener" target="_blank">${esc(t(lang, "r.wa"))}</a></div>`;
}

/** Kurzfassung für Telegram und Mail. */
export function resultText(r, env, lang) {
  const v = verdictText(lang, r.verdict);
  const lines = [
    `${STUFE_EMOJI[r.verdict.stufe]} ${v.stufe.toUpperCase()} — ${v.kurz}`, ``,
    t(lang, "txt.checked", { url: defang(r.url) }), ``,
    ...r.findings.filter((f) => f.stufe === "rot" || f.stufe === "gelb").slice(0, 5).map((f) => `${f.stufe === "rot" ? "‼️" : "⚠️"} ${findingText(lang, f).titel}`),
    ``, v.rat, ``,
    t(lang, "txt.details", { url: `${env.SITE_URL}/r/${r.id}?lang=${lang}` }),
  ];
  return lines.join("\n");
}


/** Unterseiten-Text: HTML erlaubt (aus dem Quelltext), Platzhalter werden escaped eingesetzt. */
function tp(lang, key, env, extra = {}) {
  const d = PAGES[lang] || PAGES.de;
  let s = d[key] ?? PAGES.de[key] ?? key;
  const site = String(env.SITE_URL || "").replace(/\/$/, "");
  const vals = { lang, site, host: site.replace(/^https?:\/\//, ""), mail: env.CONTACT_MAIL || "", place: env.LEGAL_PLACE || env.LEGAL_CITY || "Deutschland", ...extra };
  for (const [k, v] of Object.entries(vals)) s = s.split("{" + k + "}").join(k === "lang" ? v : esc(String(v)));
  return s;
}

export function legalPage(lang, env) {
  const name = env.LEGAL_NAME || "[Name eintragen]", street = env.LEGAL_STREET || "[Straße eintragen]", city = env.LEGAL_CITY || "[PLZ Ort eintragen]";
  const body = `<div class="legal">
  <h1>${tp(lang, "legal.h1", env)}</h1>
  <p>${tp(lang, "legal.intro", env)}</p>
  <p><b>${esc(name)}</b><br>${esc(street)}<br>${esc(city)}<br>Deutschland</p>
  ${env.CONTACT_MAIL ? `<p>${tp(lang, "legal.mail", env)}: <a href="mailto:${esc(env.CONTACT_MAIL)}">${esc(env.CONTACT_MAIL)}</a></p>` : ""}
  <h2>${tp(lang, "legal.note.h", env)}</h2><p>${tp(lang, "legal.note.p1", env)}</p><p>${tp(lang, "legal.note.p2", env)}</p>
  <h2>${tp(lang, "legal.services.h", env)}</h2><p>${tp(lang, "legal.services.p", env)}</p>
  </div>`;
  return page({ lang, title: `${tp(lang, "legal.title", env)} · ${env.SITE_NAME || "Linkwache"}`, body, env, noindex: true, path: "/impressum.html" });
}

export function privacyPage(lang, env) {
  const P = (k) => tp(lang, k, env);
  const body = `<div class="legal">
  <h1>${P("privacy.h1")}</h1><p>${P("privacy.resp")}</p>
  <h2>${P("privacy.host.h")}</h2><p>${P("privacy.host.p")}</p>
  <h2>${P("privacy.reserve.h")}</h2><p>${P("privacy.reserve.p")}</p><p>${P("privacy.reserve.p2")}</p>
  <h2>${P("privacy.store.h")}</h2><ul><li>${P("privacy.store.1")}</li><li>${P("privacy.store.2")}</li><li>${P("privacy.store.3")}</li></ul>
  <h2>${P("privacy.logs.h")}</h2><p>${P("privacy.logs.p")}</p><p>${P("privacy.stats.p")}</p>
  <h2>${P("privacy.flow.h")}</h2><p>${P("privacy.flow.p")}</p><ul><li>${P("privacy.flow.1")}</li><li>${P("privacy.flow.2")}</li><li>${P("privacy.flow.3")}</li><li>${P("privacy.flow.4")}</li><li>${P("privacy.flow.5")}</li></ul><p>${P("privacy.basis")}</p>
  <h2>${P("privacy.app.h")}</h2><p>${P("privacy.app.p")}</p><ul><li>${P("privacy.app.1")}</li><li>${P("privacy.app.2")}</li><li>${P("privacy.app.3")}</li><li>${P("privacy.app.4")}</li><li>${P("privacy.app.5")}</li></ul>
  <h2>${P("privacy.dl.h")}</h2><p>${P("privacy.dl.p")}</p>
  <h2>${P("privacy.paypal.h")}</h2><p>${P("privacy.paypal.p")}</p>
  <h2>${P("privacy.cookies.h")}</h2><p>${P("privacy.cookies.p")}</p>
  <h2>${P("privacy.rights.h")}</h2><p>${P("privacy.rights.p")}</p>
  <p class="small">${P("privacy.stand")}</p></div>`;
  return page({ lang, title: `${P("privacy.title")} · ${env.SITE_NAME || "Linkwache"}`, body, env, noindex: true, path: "/datenschutz.html" });
}

export function shortcutPage(lang, env) {
  const P = (k) => tp(lang, k, env);
  const body = `<div class="legal">
  <h1>${P("sc.h1")}</h1><p class="lead">${P("sc.lead")}</p>
  <div class="paste"><h3 style="margin:0 0 .4rem">${P("sc.onetap.h")}</h3><p class="small" style="margin:0 0 .8rem">${P("sc.onetap.p")}</p>
  <div class="row"><a class="btn big" href="/Linkwache.shortcut" download="Linkwache.shortcut">${P("sc.onetap.btn")}</a></div>
  <p class="hint">${P("sc.onetap.hint")}</p></div>
  <h2>${P("sc.manual.h")}</h2>
  <div class="steps"><div class="step"><h3>${P("sc.s1.h")}</h3><p>${P("sc.s1.p")}</p></div><div class="step"><h3>${P("sc.s2.h")}</h3><p>${P("sc.s2.p")}</p></div><div class="step"><h3>${P("sc.s3.h")}</h3><p>${P("sc.s3.p")}</p></div></div>
  <p class="small">${P("sc.after")}</p>
  <p><a class="btn ghost" href="/?lang=${lang}">${P("sc.back")}</a></p></div>`;
  return page({ lang, title: `${P("sc.title")} · ${env.SITE_NAME || "Linkwache"}`, body, env, path: "/kurzbefehl.html" });
}

export function notFoundPage(lang, env) {
  const P = (k) => tp(lang, k, env);
  const body = `<div class="legal"><h1>${P("nf.h1")}</h1><p>${P("nf.p")}</p><p><a class="btn" href="/?lang=${lang}">${P("nf.back")}</a></p></div>`;
  return page({ lang, title: `${P("nf.title")} · ${env.SITE_NAME || "Linkwache"}`, body, env, noindex: true, path: "/" });
}

// ── Download page ────────────────────────────────────────────────────────────
const SYSTEMS = ["windows", "macos", "linux"];

function pkgLabel(lang, p, env) {
  const base = tp(lang, "dl.pkg." + p.id, env);
  return p.arch ? `${base} · ${tp(lang, "dl.arch." + p.arch, env)}` : base;
}

function shaBlock(lang, p, env, n) {
  if (!p.sha256) return "";
  return `<div class="sha"><span class="lbl">${tp(lang, "dl.sha", env)}</span><code class="shaval" id="sha${n}">${esc(p.sha256)}</code><button class="btn ghost small" type="button" data-copy="#sha${n}" data-label="${tp(lang, "dl.copy", env)}" data-done="${tp(lang, "dl.copied", env)}">${tp(lang, "dl.copy", env)}</button></div>`;
}

// "2026-11-16" -> "16.11.2026" / "16 Nov 2026" per language (UTC, so the day never shifts). Unparsable input is returned unchanged.
export function formatDate(lang, iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  if (!m) return String(iso || "");
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (Number.isNaN(d.getTime())) return String(iso);
  try { return new Intl.DateTimeFormat(lang, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d); } catch { return String(iso); }
}

function pkgCard(lang, p, env, rel, n, { primary = false, label = "" } = {}) {
  const meta = [formatSize(p.size), rel.version ? "v" + rel.version : "", formatDate(lang, rel.date)].filter(Boolean).join(" · ");
  return `<div class="pkg${primary ? " primary" : ""}">
  <div class="pkg-head"><div><b>${esc(label || pkgLabel(lang, p, env))}</b><span class="small">${esc(p.name)}${meta ? " · " + esc(meta) : ""}</span></div>
  <a class="btn${primary ? " big" : " ghost"}" href="${esc(p.url)}" rel="noopener" download>${tp(lang, "dl.get", env)}</a></div>
  ${shaBlock(lang, p, env, n)}</div>`;
}

const cmd = (s) => `<pre class="cmd"><code>${esc(s)}</code></pre>`;
const steps = (lang, env, keys) => `<ol class="how">${keys.map((k) => `<li>${tp(lang, k, env)}</li>`).join("")}</ol>`;

/** Illustration of the SmartScreen notice as HTML/CSS (not a screenshot), localized and labelled as an illustration. */
function smartscreenMock(lang, env) {
  const P = (k) => tp(lang, k, env);
  return `<figure class="ss" aria-label="${esc(String(P("dl.win.mock.label")).replace(/<[^>]*>/g, ""))}">
  <div class="ss-win"><div class="ss-bar"></div>
  <div class="ss-body"><h4>${P("dl.win.mock.title")}</h4><p>${P("dl.win.mock.body")}</p><p class="ss-more"><u>${P("dl.win.mock.more")}</u></p>
  <p class="ss-pub">${P("dl.win.mock.pub")}</p>
  <div class="ss-btns"><span class="ss-btn on">${P("dl.win.mock.run")}</span><span class="ss-btn">${P("dl.win.mock.dont")}</span></div></div></div>
  <figcaption class="small">${P("dl.win.mock.label")}</figcaption></figure>`;
}

function helpFor(sys, lang, env, pkgs) {
  const P = (k) => tp(lang, k, env);
  const by = (g) => pkgs.filter((p) => p.group === g);
  const name = (id) => (pkgs.find((p) => p.id === id) || {}).name;
  if (sys === "windows") {
    const f = name("win-exe") || name("win-msi") || "Linkwache-setup.exe";
    return `<div class="help"><h3>${P("dl.win.h")}</h3><p>${P("dl.win.p")}</p>${smartscreenMock(lang, env)}${steps(lang, env, ["dl.win.s1", "dl.win.s2"])}
    <h4>${P("dl.verify.h")}</h4><p class="small">${P("dl.verify.win")}</p>${cmd("Get-FileHash .\\" + f + " -Algorithm SHA256")}<p class="small">${P("dl.verify.p")}</p></div>`;
  }
  if (sys === "macos") {
    const f = (by("macos")[0] || {}).name || "Linkwache.dmg";
    return `<div class="help"><h3>${P("dl.mac.h")}</h3><p>${P("dl.mac.p")}</p>${steps(lang, env, ["dl.mac.s1", "dl.mac.s2"])}
    <h4>${P("dl.verify.h")}</h4><p class="small">${P("dl.verify.mac")}</p>${cmd("shasum -a 256 " + f)}<p class="small">${P("dl.verify.p")}</p></div>`;
  }
  const app = name("linux-appimage-x64") || name("linux-appimage-arm64") || "Linkwache.AppImage";
  const deb = name("linux-deb-x64") || name("linux-deb-arm64") || "linkwache.deb";
  const rpm = name("linux-rpm-x64") || name("linux-rpm-arm64") || "linkwache.rpm";
  return `<div class="help"><h3>${P("dl.linux.h")}</h3>
    <p class="small">${P("dl.linux.appimage")}</p>${cmd("chmod +x " + app + "\n./" + app)}
    <p class="small">${P("dl.linux.deb")}</p>${cmd("sudo apt install ./" + deb)}
    <p class="small">${P("dl.linux.rpm")}</p>${cmd("sudo dnf install ./" + rpm)}
    <h4>${P("dl.verify.h")}</h4><p class="small">${P("dl.verify.linux")}</p>${cmd("sha256sum " + app)}<p class="small">${P("dl.verify.p")}</p></div>`;
}

export function downloadPage(lang, env, { ua = "", os = "" } = {}) {
  const P = (k) => tp(lang, k, env);
  const rel = env.UPDATE_INFO?.release;
  const pkgs = rel ? classify(rel.assets) : [];
  const sys = ["windows", "macos", "linux", "android", "ios"].includes(os) ? os : detectOS(ua);
  let n = 0;
  let body = `<div class="dl"><h1>${P("dl.h1")}</h1><p class="lead">${P("dl.lead")}</p>`;
  if (!rel || !pkgs.length) {
    body += `<div class="karte none"><h2>${P("dl.none.h")}</h2><p>${P("dl.none.p")}</p><p><a class="btn" href="${esc(REPO_RELEASES)}" rel="noopener">${P("dl.none.link")}</a></p></div></div>`;
    return page({ lang, title: `${P("dl.title")} · ${env.SITE_NAME || "Linkwache"}`, body, env, path: "/download" });
  }
  body += `<p class="small rel">${tp(lang, "dl.rel", env, { v: rel.version, d: formatDate(lang, rel.date) })}</p>`;
  const rec = recommend(sys, pkgs, ua);
  if (rec) body += `<h2>${P("dl.rec")}</h2>` + pkgCard(lang, rec, env, rel, ++n, { primary: true, label: P("dl.for." + rec.group) });
  else if (sys === "android") body += `<div class="karte note"><h3>${P("dl.android.soon")}</h3><p class="small">${P("dl.android.soon.p")}</p></div>`;
  else if (sys === "ios") body += `<div class="karte note"><h3>${P("dl.ios.h")}</h3><p>${P("dl.ios.p")}</p><p><a class="btn" href="/kurzbefehl.html?lang=${lang}">${P("dl.ios.link")}</a></p></div>`;
  // help for the detected system first, the others folded
  const order = SYSTEMS.includes(sys) ? [sys, ...SYSTEMS.filter((s) => s !== sys)] : SYSTEMS;
  body += `<h2>${P("dl.all.h")}</h2>`;
  const groups = ["windows", "macos", "linux", "extension", "android"];
  for (const g of groups) {
    const list = pkgs.filter((p) => p.group === g);
    if (g === "android" && !list.length) { body += `<section class="grp"><h3>${P("dl.grp.android")}</h3><p class="small">${P("dl.android.soon")}</p></section>`; continue; }
    if (!list.length) continue;
    body += `<section class="grp"><h3>${P("dl.grp." + g)}</h3>${list.map((p) => pkgCard(lang, p, env, rel, ++n)).join("")}</section>`;
  }
  body += `<section class="helps">`;
  for (const s of order) {
    if (!pkgs.some((p) => p.group === s)) continue;
    body += `<details class="karte helpbox"${s === sys ? " open" : ""}><summary>${P(s === "windows" ? "dl.win.h" : s === "macos" ? "dl.mac.h" : "dl.linux.h")}</summary>${helpFor(s, lang, env, pkgs)}</details>`;
  }
  if (pkgs.some((p) => p.group === "android")) {
    const site = siteUrl(env);
    const qr = sys !== "android" && /^https:\/\//.test(site)
      ? `<figure class="qrbox">${qrSvg(`${site}/download?lang=${lang}`, String(P("dl.and.qr.alt")))}<figcaption class="small">${P("dl.and.qr")}</figcaption></figure>` : "";
    body += `<details class="karte helpbox" id="android"${sys === "android" ? " open" : ""}><summary>${P("dl.and.h")}</summary><div class="help"><p>${P("dl.and.p")}</p>${steps(lang, env, ["dl.and.s1", "dl.and.s2", "dl.and.s3"])}${qr}</div></details>`;
  }
  if (pkgs.some((p) => p.group === "extension")) {
    body += `<details class="karte helpbox" id="ext"><summary>${P("dl.ext.h")}</summary><div class="help"><p>${P("dl.ext.lead")}</p>
    <h4>${P("dl.ext.chrome.h")}</h4>${steps(lang, env, ["dl.ext.c1", "dl.ext.c2", "dl.ext.c3", "dl.ext.c4"])}
    <h4>${P("dl.ext.firefox.h")}</h4>${steps(lang, env, ["dl.ext.f1", "dl.ext.f2", "dl.ext.f3"])}<p class="small">${P("dl.ext.f.note")}</p>
    <h4>${P("dl.ext.safari.h")}</h4><p>${P("dl.ext.s.lead")}</p>${steps(lang, env, ["dl.ext.s1", "dl.ext.s2", "dl.ext.s3"])}<p class="small">${P("dl.ext.s.note")}</p><p><a href="${SAFARI_GUIDE}" rel="noopener">${P("dl.ext.s.src")}</a></p></div></details>`;
  }
  body += `</section><p class="small">${P("dl.ios.p")} <a href="/kurzbefehl.html?lang=${lang}">${P("dl.ios.link")}</a></p><p class="small">${P("dl.reserve")}</p></div>`;
  return page({ lang, title: `${P("dl.title")} · ${env.SITE_NAME || "Linkwache"}`, body, env, path: "/download" });
}
