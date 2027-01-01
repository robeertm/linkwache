# Changelog

All notable changes to Linkwache. Dates are ISO (YYYY-MM-DD).

## [Unreleased]

## 0.11.1 — 2027-01-01

### Fixed
- `scripts/apk_nachweis.py`: a broken download or GitHub request (for example "connection reset by peer") is no longer reported as an
  invalid APK. Network errors are retried three times with a pause; if they persist the result is "not measurable" (exit 3), so the
  watcher does not fail and the next run measures again. An APK with a wrong signature, certificate, digest or version is reported as
  before. The release gate is not green while the APK is unmeasured (`WAITING_INFRASTRUCTURE`, exit 3).
- `scripts/vor_auslieferung.py`: a caller that runs the test suite of the same commit itself on a separate test runner can say so
  (`LINKWACHE_TESTS_BY_CALLER=<commit>`), so the suite is not run a second time on the build host.

## 0.11.0 — 2026-12-17

### Added
- `scripts/ausrollen.sh` now also backs up the data directory (`data-vor-<version>-<time>.tar`, mode 0600) before the swap, next to the source backup and the rollback image.

## 0.10.0 — 2026-12-16

### Security
- Desktop app: `serde_json` raised from 1.0.154 to 1.0.157 in `desktop/Cargo.lock` (fixes RUSTSEC-2026-0649, -0650 and -0659, stack overflow
  when reading hostile input); the weekly dependency audit is green again.

### Added
- Own networks can also come from `data/own_nets.txt`, read fresh whenever the file changes (checked at most every 15 s, no restart). The
  public address of a home connection can change, so a small job of the operator keeps the file current; `OWN_NETS` stays for fixed
  entries. A missing file means nothing extra, an unreadable one keeps the last list. Mobile networks away from home stay "outside".

## 0.9.0 — 2026-12-15

### Added
- Usage figures (contract revision 2, `schema_rev: 2`): every request, page view, check and rate-limit answer is counted per origin
  `ext` (visitors from outside), `own` (operator page, private/VPN addresses and the networks in the new `OWN_NETS` setting) and
  `mon` (health checks, bots, scripts, headless browsers and own tools). Own tools mark themselves with `wk-pruefer`,
  `nas-dienstwache` or `systemlandkarte` in the user agent or send `x-linkwache-client: waechter/<version>`; the marker classifies
  only and never grants a right. Day rows carry `sep` (`full`, `partial`, `none`); older days stay `mixed` and are not recomputed.
- Visitors from outside are counted once per UTC day over restarts and updates with an anonymous counting sketch (65,536 bits, daily
  random key) in `data/visitors-today.json`; it exists for the running day only, is written atomically together with
  `metrics.json` and is deleted at the day change, only the number stays (`users_ext`).
- `GET /api/stats?archive=1` returns a permanent thin row per day (`archive`, kept forever in `metrics.json`), also for the days
  before the first stored day from the old request counter (`legacy: true`, request count only); new top-level fields
  `schema_rev`, `origin_since`, `own_nets_extra`, `archive_days`.

### Changed
- Bots, headless browsers and scripts on `/api/*` are now counted as `bot` instead of `api`, so test runs and monitors no longer
  look like real use. The privacy page (all eight languages) and the docs describe the anonymous daily bit pattern.

## 0.8.22 — 2026-12-13

### Fixed
- Operator page: the usage table and the 48-hour chart now show days and hours in the format of the page language instead of raw ISO text (the buckets stay UTC).

## 0.8.21 — 2026-12-12

### Fixed
- The legal pages now also answer on the short addresses `/impressum` and `/datenschutz` (and with a trailing slash); before, only the `.html` forms worked and the short ones returned 404. The links on the site already pointed to the `.html` forms and are unchanged.

## 0.8.20 — 2026-12-05

### Fixed
- Test suite: the real-server tests in `test/metrics.test.js` waited only 5 seconds for the server to start and then went on silently, so on a busy machine the first request failed with a bare connection refusal (release gate v0.8.19 turned red that way although the server was fine). They now wait up to 60 seconds and report a clear error if the server never answers; no test was weakened.

## 0.8.19 — 2026-12-05

### Security
- Reserve server: every answer, including the app API answers and the CORS preflight, now carries `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`; the hand-opened page additionally gets `frame-ancestors 'none'; base-uri 'none'; form-action 'none'` in its policy.

## 0.8.18 — 2026-12-02

### Fixed
- Release workflow "Promote to latest": a single HTTP 500 from GitHub while downloading a release file failed the whole promotion. The download is now retried up to five times; the checksum, file-list and updater-manifest checks are unchanged and never retried.

## 0.8.17 — 2026-12-01

### Fixed
- Self-hosted server: the download page looked for a newer release only every 3 hours, so for up to 3 hours after each release it still offered the files of the previous one (the release-completeness check then reported every download as missing). The check now runs every 20 minutes (the API is asked first, the unlimited release page on github.com is the fallback).

## 0.8.16 — 2026-12-01

### Tests
- Desktop CI: noted that after repeated refused re-runs of a macOS job, a fresh commit touching the workflow (new runner request) is the way to get a Desktop run for the commit under release.

## 0.8.15 — 2026-12-01

### Tests
- Desktop CI: documented that a macOS job failing with "not acquired by Runner" (hosted-runner capacity) is an infrastructure outage, not a test failure; re-run the failed job instead of touching tests.
- Documentation: `docs/DESKTOP.md` section 10 describes the macOS capacity case and how the release gate reads the Desktop run (commit run, else latest completed run on `main`).

## 0.8.14 — 2026-11-30

### Fixed
- Self-hosted server: when GitHub's anonymous rate limit (shared by every service behind the same address) was used up, the download page said "downloads are being prepared" and offered no file, and stayed that way after a restart. The server now keeps the last release it read on disk (`release-cache.json`), shows it right after a start, waits for the moment GitHub says the limit resets instead of retrying blindly, reads the release page on github.com (which has no such limit) when the API refuses, and accepts an optional `UPDATE_GITHUB_TOKEN` that lifts the limit.

## 0.8.13 — 2026-11-30

### Fixed
- Web: verdict and finding colours reach WCAG AA contrast in light mode (dedicated text colours for red/amber/green); findings carry a symbol (✕ ! ✓ i) plus a screen-reader label instead of a colour-only dot.
- Desktop app: in the smallest settings window (700 px) the history table was wider than its card in all eight languages, so the "Action" column was pushed out of view behind a sideways scroll. The date wraps over two lines, the result and action wrap, and long domains break after a dot or hyphen, so every column is visible in every language.

### Tests
- Desktop render check: `render.py --min-size` renders every window at the smallest size a user can drag it to (`--theme`, `--only` narrow the run) and now exits with an error when any text is clipped. Measured in all eight languages: settings, setup, warning and toast windows at their smallest size, the extension warning and options pages at 390 and 480 px, and the website pages at 390 px — only the history table had overflow.
- Update-check tests wait for the actual reads instead of a fixed 400 ms sleep, so a loaded build machine no longer turns them red.

## 0.8.12 — 2026-11-30

### Fixed
- Error and empty states now say what to do next, in all eight languages, on every surface:
  - Web: "check failed" gets a next step; an internal server error is a plain localized sentence instead of a raw German message; the web page gives up after 25 s with its own "taking too long" text instead of waiting forever.
  - Desktop app, Android app, browser extension: reasons "no answer in 6 s", "no connection", "server error", "installation id / origin refused" and "no server address" end with an instruction (check the connection, try again later, enter an address in the settings).
  - Empty history, empty allowlist and empty "opened despite a warning" log explain what will appear there and how to fill it.
- Web: the long example address on the shortcut page no longer sticks out of its step card on wide screens.

## 0.8.11 — 2026-11-30

### Fixed
- Web: the donation button is at least 44 px tall on phones.

### Tests
- Bot test: the per-chat rate-limit key is a daily hash, and the test rejected any key containing the digits "42" (the test chat number). On some days the hash contains those digits by chance (30 November), which turned the gate and the Desktop CI red with no code fault. The test now checks the key's shape (`tg:` + 32 hex characters) and that it is not the plain chat number.

## 0.8.10 — 2026-11-28

### Fixed
- Desktop app: two writes to the same file at the same moment inside the app (settings, history, cache) shared one temporary file name, so one save could fail or two could mix. Every write now uses its own temporary file before the atomic rename.
- Desktop app: the warning window closes as soon as "open anyway" has handed the link over, instead of waiting for the history file to be written (a disk flush that stalled for 4 s on a busy Windows runner).

### Tests
- Desktop E2E: the answer to a decision that opens a link (amber "open anyway", red second step) is waited for up to 20 s instead of 4 s, and the amber check reports the app's answer when it fails. The Windows run of the release commit failed only because that answer took 4 s (link already delivered, history write stalled).
- Android CI: the Robolectric SDK jar is cached and its download is retried when Maven Central refuses it once (the Android run of the 0.8.10 commit failed only on that download, `AndroidPartsTest` aborted in `MavenArtifactFetcher`); any other failure still fails at once.
- Gaps in the test bench closed where an error would hurt most (coverage before -> after: Node lines 97.8 % -> 98.3 %, desktop core lines 90.9 % -> 95.1 %):
  - Browser extension service worker (`extension/test/background.test.js`, 27 tests): click decision (allowlist, cache, local rules, server, unreachable server never opens silently), what is stored (cache cap 400, allowlist, log of 50, install id, rules purge), blocking of red domains, navigation fallback, "open anyway" rules. `background.js` 0 % -> 99 %, `store.js` 62 % -> 100 %.
  - Desktop HTTP client (`desktop/core/tests/api_http.rs`, 9 tests against a scripted local server): request path, headers and body, every answer and failure named correctly, failover choice, redirects never followed, time limit holds. `api.rs` 14 % -> 98 %.
  - Network checks (`test/checks_network.test.js`, 16 tests): shortener hops never request the target page, domain-age thresholds, block lists, DNS fallback, sandbox submit and result. `checks.js` 83 % -> 100 %.
  - Desktop files (`desktop/core/tests/store_files.rs`, 6 tests): atomic write, no temporary file left behind, damaged files read as missing, concurrent writers.
  - Each new test was checked against deliberately broken code and failed there.

## 0.8.9 — 2026-11-28

### Tests
- Desktop updater evidence (`desktop/core/tests/updater_chain.rs`): signature check with the same minisign verifier the updater uses (good, tampered, truncated, foreign-key and garbage signatures), shipped public key well-formed and https-only endpoints, a refused update leaves the installed app untouched, backup before install, backup offer after three failed starts, rollback copy, settings and history byte-identical throughout. Fixture signed with a throwaway key (`desktop/scripts/make_updater_fixture.py`); no release, no real key.

## 0.8.8 — 2026-11-27

### Security
- Dependencies refreshed so `npm audit` reports 0 findings for the server and the desktop tooling: `wrangler` 4.135 -> 4.168 (clears the high findings in `undici`, `sharp` and `miniflare`, dev tooling only), `esbuild` 0.28.2, `@tauri-apps/cli` 2.12.6.
- Desktop app: `cargo update` within the semver ranges, including `cookie` 0.18.3 (RUSTSEC-2026-0594) and `url` 2.5.9 (RUSTSEC-2026-0592), the two open `cargo audit` vulnerabilities. Remaining notes are unmaintained or unsound transitive crates of Tauri's GTK stack (`glib`, `zbus`/`zvariant`, `proc-macro-error`, `chrono`) with no fix available upstream yet.

### Changed
- `tldts` 6.1.86 -> 7.6.2 (major; the tests pass without code changes). `THIRD-PARTY-NOTICES.md` regenerated.

### Fixed
- Web page on phones: language selector, theme button, nav links and the share field now have 44 px touch targets and 16 px text (no zoom on focus in iOS Safari); help summaries and small buttons reach 44 px too, and buttons in a row keep equal height.

### Tests
- The extension build tests no longer inherit `LINKWACHE_*` variables from the environment (the CI repository variable for the reserve server made the "no reserve address baked in" test fail on the Safari workflow).
- Tests that start the server wait for it with a deadline instead of 50 fixed polls, so a loaded machine only slows them down.
- The hanging-provider test of the client API runs with a tightened lookup budget and releases the hanging lookup afterwards; the API test file went from about 10 s to 2 s (a pending 8 s timer kept the process alive).
- Android emulator test, updater cases: after the 30 s base wait the test keeps waiting (up to 180 s) while the app still shows "Downloading" or "Checking signature", so a slow emulator is judged by progress instead of the clock (the phone job failed once on "updater signer" after 30 s on a slow runner while the same step normally takes 9 s). A case that still fails keeps a screenshot, the screen texts and the app log in the `proof` artifact.
- The release gate (`scripts/vor_auslieferung.py`) waits for a CI run of the release commit that is still queued or running (poll every 30 s, up to 45 min, `LINKWACHE_CI_WAIT_MIN`) instead of counting it as red; only a finished run decides. The gate for 0.8.8 had started while the Android run was minutes from finishing green.

## 0.8.7 — 2026-11-26

### Added
- `THIRD-PARTY-NOTICES.md` listing the server's npm packages, the desktop app's Rust crates and the Android
  libraries with their licences, generated by `scripts/drittlizenzen.py` and checked by a test. The container
  image, the desktop packages (as bundle resources), the APK (as assets) and the browser-extension packages
  (licence only; the extension bundles no third-party code) carry `LICENSE` and the notices.
- Trademark notice in the README.

### Fixed
- README: the Impressum and privacy page templates live in `src/render.js`, not in `public/`.

## 0.8.6 — 2026-11-21

### Download page
- A failed release read (for example the network not being up yet right after a container start) is retried after five
  minutes instead of three hours. After the 0.8.5 rollout the page showed "Downloads are being prepared" until the
  container was restarted by hand.

## 0.8.5 — 2026-11-21

### Download page
- The server re-reads the release every five minutes while the latest release has no APK yet (instead of waiting for
  the regular three-hour check). The APK is attached some minutes after the release appears; before, the page could
  say "being prepared" for hours after it was there. After the APK is attached the page lists it within five minutes.

## 0.8.4 — 2026-11-21

### Android
- **Every release now carries the signed Android APK**, also when nothing changed in `android/`. Releases 0.8.2 and
  0.8.3 had none because of the old "no Android change, no APK" rule; their APKs (same version as the release, same
  signing certificate) are attached now.
- `scripts/apk_nachweis.py`: `verify` checks the published release (APK present with the release version in its
  name, listed in `SHA256SUMS.txt` with the right digest, signature valid, published certificate, `versionName` and
  `versionCode` match); `heal` signs and attaches a missing APK from the tag's green Android run and never
  overwrites an existing file. A timer on the build host runs `heal recent` every ten minutes.
- The gate before a release (`scripts/vor_auslieferung.py`) runs `verify latest`: a release without a valid APK
  blocks the next release.

### Download page
- New Android box with an install guide in all eight languages and, on a computer, a QR code that opens the page on
  the phone (inline SVG, no external resource, no inline style; only with a public https address).
- The line shown while a release has no APK yet no longer says "coming soon" but "being prepared" (the APK follows
  within minutes).
- README: QR code to the latest release, note that every release carries the APK.

### Dependencies
- `qrcode-generator` 2.0.4 (MIT, no dependencies) for the QR code.

## 0.8.3 — 2026-11-21

### Tests
- New language checks in the gate: `test/android_i18n.test.js` (Android app texts: same keys, non-empty, same
  placeholders in all eight languages, every `R.string.lw_*` used by the Kotlin code exists, generated resources up to
  date) and `test/i18n_parity.test.js` (merged server/extension/desktop table: same keys and placeholders in every
  language). Together with the existing extension and desktop checks, all surfaces are covered. No gaps found.

## 0.8.2 — 2026-11-21

### Security
- Mail intake: `postal-mime` 3.0.0 -> 4.2.1 (fixes a high-severity quadratic CPU use when decoding a header with many
  encoded words, GHSA-f2hq-32vh-53cc). The parser API is unchanged; all tests pass.
- New CI workflow `security.yml`: `npm audit` (high/critical fail), `cargo audit` on the desktop lockfile and a
  secret scan of the whole history; runs on dependency changes, weekly and on demand.

## 0.8.1 — 2026-11-18

### Changed — the reserve server is live
- The reserve server runs. This is the first release whose desktop app, browser extensions and Android app are
  built with `LINKWACHE_FALLBACK_SERVER` set, so they switch to the reserve when the main server is unreachable.
  Verified against the live reserve: same verdicts as the main server, and a real outage test with the extension
  (main server unreachable → reserve, note shown, main server probed and used again once it answers).

### Fixed
- `deploy/cloudflare/deploy.sh` works on a brand-new Cloudflare account: it retries the deploy while the freshly
  registered workers.dev subdomain and the new script are not yet visible to every API call, and switches the
  workers.dev route on explicitly.
- `deploy.sh --set-repo-variable` uses the REST API, so it also works with older `gh` releases that lack
  `gh variable`.

### Docs
- `docs/FALLBACK.md`: deploying with a token, and monitors must send their own user agent (Cloudflare refuses some
  library defaults with 403). `SETUP.md`: the deploy script replaces the manual wrangler steps.

## 0.8.0 — 2026-11-18

### Added — reserve server when the main server is unreachable
- The desktop app, the browser extension (Chromium, Firefox, Safari) and the Android app know a second check
  server. When the main server does not answer (timeout, no connection, server error, a gateway page instead of an
  answer), the same check goes straight to the reserve server; the whole check stays within 8 seconds.
- The apps remember for five minutes that the main server is down and go to the reserve directly, probe the main
  server in the background at most once a minute and switch back as soon as it answers.
- An answer from the reserve shows a quiet note "Checked via the reserve server" (all eight languages).
- No switch for answers the reserve would give the same way: a refused installation id (the app makes a new one
  and repeats once on the same server), other request errors, a refused origin, too many checks.
- Only for the built-in server address: a server address entered by the user never gets a foreign reserve.
- Build variable `LINKWACHE_FALLBACK_SERVER` (repository variable, empty = no reserve, nothing in the source).
  Contract: `docs/FALLBACK.md`.
- Reserve server: the same check code as a Cloudflare Worker that serves only the app API (`src/reserve.js`,
  `deploy/cloudflare/wrangler.toml`): no website, nothing stored, no sandbox scans (so it cannot use up the main
  server's urlscan budget), per-minute limits per installation and per IP, a tighter lookup budget. Runs on the free
  plan.

### Added — watchdog probe
- `POST /api/v1/check` with `"probe": true` runs the whole request path with heuristics only: no outside lookup, not
  cached, not counted as use. The operator's watchdog uses it every minute.

### Changed
- DNS-over-HTTPS is asked by name when the code runs on Cloudflare Workers (direct IP fetches are refused there).
- The client API's lookup budget can be tightened with `LITE_BUDGET_MS` (used by the reserve).

### Privacy
- Privacy page, imprint and download page in all eight languages: in normal operation nothing goes to the reserve;
  only when the main server fails, the app sends the same reduced request (scheme, host, path, language, scope,
  random installation id, app version) to the reserve server operated by Cloudflare, Inc. as processor.

## 0.7.1 — 2026-11-18

### Fixed — "could not be checked" on every click in Safari
- The extension no longer reports every failed check as "no connection or no answer from the server". It tells the
  reasons apart (no server address, no site access for the check server, no connection, timeout, installation id
  refused, request refused, too many checks, server error) and the warning page names the reason and the check
  server, in all eight languages.
- The server answers the CORS preflight of `POST /api/v1/check` for extension origins and adds
  `access-control-allow-origin` to every answer to an extension page. Safari applies CORS to an extension's
  background page whenever the server's host is not granted; until now it blocked the request before it was sent.
- Self-healing: when the server refuses the installation id, the extension makes a new one and repeats the check
  once; a passing network failure is repeated once. An empty server field checks against the built-in address.
- Warning page: **Check again**; when the browser blocks the server, **Allow access** (asks the browser for the
  check server's site access) with the steps for Safari and Chromium, and **Open settings**.
- Settings page: **Test connection** runs one real check and answers in plain words.
- `safari/scripts/build-local.sh` unregisters and deletes the build copy after installing, so Safari no longer lists
  the extension twice.

### Privacy
- Tokens and signatures in a link's query (for example `jwt`, `token`, `sig`, `X-Amz-Signature`, long opaque values)
  are removed before the website check asks outside services (Safe Browsing, URLhaus, PhishTank, urlscan). The app
  API never received the query in the first place.
- The warning page shows such values shortened (`jwt=eyJh…`) instead of in full.

### Notes
- Desktop app and Android app already named these reasons (no server, timeout, no connection, server, too many
  checks) and keep a valid installation id locally; unchanged in this release.

## 0.7.0 — 2026-11-16

### Added — usage figures for the operator (self-hosted build)
- Aggregated usage metrics in `data/metrics.json`: per hour (kept 30 days) and per day (kept 2 years) the requests by
  group (health check, operator, Telegram webhook, API, bots, static files, unknown paths, pages), checks by channel
  (website, desktop app, browser extension, Android, Telegram, mail, other apps) with the part answered from the app
  API cache, verdicts green/amber/red, rate-limit answers, server errors, response times (p50/p95 of checks and of
  everything except health checks), the busiest minute (all and real use only), CPU time and memory of the server
  process, bytes in and out, and an approximate number of different senders per day.
- Every check path now counts: the previous daily counter only saw website checks; app API, Telegram and mail checks
  are counted per channel. Health checks, bots and static files are reported apart from real use.
- `GET /api/stats` (contract `dienst-stats/1`, `docs/STATS.md`): read-only token `STATS_TOKEN` (or `ADMIN_TOKEN`),
  through the reverse proxy only from a private or VPN address unless `STATS_PUBLIC=on`, disabled without a token.
- Operator page `/admin`: after signing in it also shows the real requests of the last 48 hours, a table of the last
  14 days (real requests, background, checks, senders, p95, busiest minute, rejected, CPU) and the checks by channel,
  in all eight languages.

### Privacy
- Nothing personal is stored: no addresses, links, query strings, user agents or chat ids. The distinct-sender count
  uses a keyed hash with a random key per day that exists only in memory; only the number is written. The privacy
  page says so in all eight languages.

## 0.6.0 — 2026-11-16

### Added — Safari
- Browser extension for Safari on the Mac, built from the same source as the Chromium and Firefox extension
  (`node extension/scripts/build.mjs safari`): same rules, same warning page, same eight languages.
- "Linkwache for Safari": a small container app (`safari/`, Xcode project, macOS 12+, Safari 16.4+) that carries the
  extension, shows whether Safari reports it as switched on, opens Safari's extension settings and explains the
  steps in all eight languages.
- Free, build-it-yourself variant without a paid developer account: `safari/scripts/build-local.sh` builds the
  app with the free "Personal Team" of an Apple ID (or ad hoc with `--adhoc`), verifies the signature, replaces the
  installed copy with a backup until the copy succeeded and opens it. No team id or Apple ID is stored in the
  repository.
- Update notice: the container app asks the public release list once a day (switchable) and announces a newer
  version with a link to the guide; rebuilding is one script run. The free build cannot replace itself.
- Download page: Safari section "build it yourself" with the steps and a link to the guide, all eight languages.
- `Safari` workflow on a macOS runner (on demand and for changes under `safari/` or `extension/` on main):
  extension tests, Swift tests of the update check, unsigned and ad-hoc builds, bundle, version, sandbox and
  signature checks, registration of the extension with the system, window screenshots of the container app, the
  ad-hoc signed app as a zip artifact.

### Changed — extension
- The extension decides per browser what it can use: Safari never asks for native messaging (Safari only reaches
  the extension's own app, not the desktop app) and does not use `declarativeNetRequest`; known-red domains are
  still caught by the navigation fallback. New tabs are retried without opener fields where a browser rejects them;
  request timeouts fall back to an `AbortController`. The settings page explains in Safari why the desktop app
  cannot be connected.
- WebKit check of the Safari build's pages (`extension/test/e2e/webkit.py`).

## 0.5.3 — 2026-11-16

### Fixed — server
- False alarm on real sites: a fraud list now makes a link red only when it names exactly this URL (scheme ignored,
  host lower case, path and query as reported). PhishTank still lists the plain start page of a large payment
  provider from 2016 as a verified phish, and that entry turned every check of the site red. Start pages of
  well-known sites (popularity list plus banks, payment, parcel and public services) listed in a fraud list are now
  an informational "outdated entry"; phishing pages hosted on big platforms stay red because they are exact URLs.
- URLhaus is asked for the exact URL as well; its host lookup and urlscan.io verdicts for other pages of the same
  domain are a hint (amber, on well-known sites info), never red on their own.
- `http://` links to well-known sites are an informational hint instead of amber.
- Results carry a rules version (`rules` in `/api/v1/check` and `/api/health`); the server cache never reuses results
  of older rules.
- Download page: the release date is shown in the reader's language (for example `16. Nov. 2026`, `Nov 16, 2026`)
  instead of ISO, in the version line and on every package card, in all 8 languages (`Intl`, UTC so the day never
  shifts).

### Fixed — apps
- Desktop app, browser extension and Android app never use cached answers of older server rules: a false alarm
  fixed on the server no longer lives on for up to 24 hours (installations from 0.5.2 and older drop their cache
  entries on the update; a newer rules version from the server drops older entries at once).
- The apps follow the server's level when the server reported every local finding itself (so an `http` hint the
  server softened no longer turns the result amber locally).
- Desktop: the warning for a dangerous link comes to the front even though Linkwache is not the active app. On
  macOS the app is activated and the window joins every Space including full-screen ones (before, the window could
  stay invisible behind or beside a full-screen browser); on Windows and Linux it stays on top and asks for
  attention when the system refuses the focus.

### Added
- Desktop: the setup assistant and the settings (Browser tab) explain that clicks inside the browser need the
  browser extension and open the installation guide on the download page, in all eight languages. `/download#ext`
  opens that guide directly.

## 0.5.2 — 2026-11-16

### Fixed
- Desktop app, browser extension and Android app follow the built-in server address instead of freezing it: the
  desktop settings and the extension storage now record whether the address is the preset. When a release ships a
  new preset, installations that follow it move along; an address the user entered stays untouched.
  Installations from 0.5.0/0.5.1 move from the earlier presets listed in the build-time variable
  `LINKWACHE_PRESET_MIGRATE_FROM` (repository variable, never in the source). On Android a stored copy of an earlier
  preset is dropped at start.
- The browser extension packages of 0.5.0/0.5.1 were built without the preset server address; the release job now
  passes it (and the migration list) to the extension build. An empty address from those packages gets the preset.
- Pages name the configured public address only: new `rel="canonical"`, `hreflang` (plus `x-default`) and
  `og:url` come from `PUBLIC_URL` (the older `SITE_URL` still works).
- Outgoing requests (link shortener lookups, page fetches) name the project page in the user agent instead of a
  domain that is not part of the project.

### Added
- `LEGACY_HOSTS` (operator setting): HTML pages requested under an earlier host name answer 301 to the public
  address. The API, the Telegram webhook, the admin page and all files are never redirected, so installed apps keep
  working with the address they were built with.
- The Android release smoke test confirms the green check came from the preset server (compared as a hash, the
  address never appears in logs).

## 0.5.1 — 2026-11-16

### Changed
- Download page: heading and introduction name the Android app as well (an Android visitor is offered the APK and
  read "for your computer" before), in all eight languages.
- The server looks for new release files every 3 hours instead of once a day, so files attached after a release (the
  Android APK, notarised macOS builds) appear on the download page soon.

### Fixed
- Rollout and update scripts run on GNU systems too (`mktemp` templates); the APK publishing script works with older
  GitHub CLI versions.

## 0.5.0 — 2026-11-16

### Added — Desktop app (Windows, macOS, Linux)
- Background app (`desktop/`, Tauri 2) that becomes the system's handler for web links in the "browser picker" pattern:
  every link clicked in a mail program, office document, PDF or messenger is checked first and then handed to the
  browser chosen during setup (never back to the system default, so links cannot loop). Only `http`/`https` links are
  checked; local HTML files pass through, other schemes are never taken over.
- Check notice in a screen corner ("Linkwache is checking … *domain*" → "No warning signs – opening"); warning window
  with the findings in plain language: suspicious links can be opened after a warning ("Open anyway" active after
  3 s), dangerous links are blocked and open only through a deliberate second step (logged locally), "Could not be
  checked" when the server is unreachable — nothing ever opens silently.
- Fast path: allowlist with look-alike protection, on-device cache, offline heuristics (Rust port pinned by shared test
  vectors), local unwrapping of mail link wrappers (Safe Links, Google, Facebook, Instagram, YouTube, Slack, LinkedIn).
- Setup assistant (language, server, forward browser, default handler per system with verification, native-messaging
  hosts, autostart), settings (server, privacy scope, browser, allowlist, history, pause, updates, language), tray icon
  with status and menu. Windows: per-user browser registration, the assistant opens *Default apps* and verifies the
  user's choice; XML for DISM/GPO default associations. macOS: confirmation dialog via Launch Services. Linux:
  `xdg-settings`/`xdg-mime`.
- Updater from the first version: signed update manifests (verified before anything is replaced, independent of
  code signing), one-click install from tray or settings, backup of the previous version, settings kept, check
  switchable.
- CI (`.github/workflows/desktop.yml`): builds for Windows (NSIS, MSI), macOS (universal DMG), Linux x64/arm64
  (AppImage, deb, rpm); `cargo test`; end-to-end tests on real Windows, macOS and Linux runners (links opened through
  the system, a fake browser records what arrives: green opens, red stays blocked, amber after the delay, offline opens
  nothing), once against a stand-in and once against the real server; native screenshots. Release job attaches all
  packages, `latest.json` and `SHA256SUMS.txt` to a pre-release. Hooks for Windows code signing and macOS
  notarisation (see `docs/DESKTOP.md`, `desktop/README.md`).

### Added — Browser extension (Chromium, Firefox)
- Manifest V3 extension (`extension/`, `npm run build:extension`): intercepts clicks on links to other sites (webmail!),
  shows an in-page notice, opens green links as intended (same tab, new tab, background tab) and shows its own warning
  page for suspicious, dangerous and unreachable cases with the same rules as the desktop app. Known dangerous domains
  are also blocked by session rules. Talks to the desktop app over native messaging, works alone over the server API.
- Options page (server, privacy scope, allowlist, pause, language, desktop app status). Fixed extension ids.

### Added — Server
- `POST /api/v1/check` for the apps and the extension (`docs/API.md`): limits per random installation id and per
  address (a household behind one address is not locked out), translated findings, no urlscan sandbox submissions
  (search only when the first pass is not green), no certificate-log lookup, a hard time budget per lookup so a slow
  provider can never push the answer past the apps' timeout, 10-minute in-memory cache, results never stored. `/api/health` reports `api: [1]`.
- Download page `/download` (8 languages): suggests the package for the visitor's system and lists every package with
  version, date, size and SHA-256 from the daily release query (files stay on the release storage of the code host);
  guidance for unsigned Windows/macOS builds and for loading the extension yourself. Quiet hint on the home page.
- Privacy policy (8 languages): desktop app, Android app, extension, update checks and download page.

### Added — Android app
- Android app (`android/`, Android 8.0+): chosen as the default browser app, it checks every tapped web link (mail,
  messengers, text messages, PDFs) before it opens and hands it to the real browser picked during setup — always with
  an explicit package name, so a link can never loop back. Also "Share → Check with Linkwache" and the text selection menu.
- Check sheet over the calling app: "checking", "No warning signs – opening" (opens after ~0.7 s), suspicious (findings
  in plain language, "Open anyway" active after 3 s), dangerous (blocked; opening only via a deliberate second step),
  "Could not be checked" (reason and local assessment; nothing opens on its own; a locally red link stays blocked).
- Check flow shared with the desktop app: link wrappers unwrapped locally, offline heuristics ported to Kotlin and
  pinned by the shared test vectors, allowlist (never matching look-alikes), on-device cache, `POST /api/v1/check` with a
  hard 6 s timeout. Query string and fragment never leave the phone; "Domain only" sends just the host.
- Custom Tabs: Linkwache answers the default browser's tab service (without preloading anything), so links that apps
  show in a Custom Tab are checked too and then open as a Custom Tab of the real browser.
- Setup assistant (five steps) that requests the browser role through Android's own dialog and verifies the result;
  settings for browser, server, privacy scope, pause, allowlist, local history (last 200) and installation ID.
- Updater from the first version: notice when the GitHub release marked "latest" carries a newer APK (switchable);
  one tap downloads it, verifies SHA-256, package name, version and the signing certificate, then hands it to the
  system installer. Settings are kept.
- Eight languages; verdict and finding texts are generated from the server translations, a test fails on missing texts.
- CI (`.github/workflows/android.yml`): unit and Robolectric tests, lint, unsigned release build, end-to-end test on an
  Android 14 emulator with a stand-in server and browser, screenshots of every state (light/dark, phone/tablet).
  The release APK is signed outside CI (`android/scripts/sign-release.sh`); see `docs/ANDROID.md`.

### Fixed
- Brand owners' own domains are no longer reported as imitations (web mail on `outlook.office.com`, the sign-in page
  on `login.microsoftonline.com` were rated dangerous).

## 0.4.0 — 2026-11-14

### Added
- Updater for the self-hosted build. Operator page `/admin` (enabled by setting `ADMIN_TOKEN`; hidden otherwise) shows the
  running version and whether a newer release exists, in all eight languages, light and dark. One click files an update
  request (`update-request.json` in the data directory). The page never installs anything itself.
- `scripts/aktualisieren.sh`: fetches a published release tag, refuses it unless `package.json` carries the tag's version,
  runs its tests, then hands over to `scripts/ausrollen.sh` (backup of source and image, health check, automatic rollback).
  `--if-requested` acts only when the operator page filed a request and removes the request afterwards; `DRY_RUN=1` changes nothing.
- The daily update check records when it last ran (`checkedAt`, visible on the operator page); still switchable with `UPDATE_CHECK=off`.
- Tests: worker API (check, result, pages, share target, health), network failure cases (timeout, redirect loop, invalid
  certificate, failing providers), chat bot webhook (secret, language, per-chat limit), mailbox part with hand-made messages
  and no real credentials, operator page and API (key, rate limit, request file mode), update script against a local repository.

### Fixed
- Mailbox: links that appear only as `href` targets in an HTML mail were dropped together with their tag and never checked.

## 0.3.0 — 2026-11-11

### Added
- `scripts/ausrollen.sh`: one-command rollout to the self-hosted container. Runs the tests, backs up the running source
  and image, swaps the source, builds, restarts, checks `/api/health` (expected version) and the Docker health state,
  and restores the previous version automatically if anything fails.
- Update notice for the operator: once a day the server asks GitHub for a newer release and reports it as `update` in
  `/api/health` and in the log. Never shown on the public pages. Disable with `UPDATE_CHECK=off`.
- Server tests: rate limiter (per minute, per day, stale keys), forged `X-Forwarded-For`, foreign origin, content type,
  body size, `/api/health` version, and the update check.

### Changed
- The rate limiter and the update check live in their own modules (`server/ratelimit.js`, `server/update.js`);
  limits can be overridden with `PER_MINUTE` / `PER_DAY` (defaults unchanged: 10 and 150).
- README and setup guide no longer name a private host; the setup guide is written for any operator.

## 0.2.1 — 2026-10-31

### Added
- `/api/health` now reports the running `version` (read from `package.json`), so monitoring can see which release is live.

## 0.2.0 — 2026-10-16

### Security
- **Rate limits can't be bypassed any more.** The self-hosted server took the sender's address from the first
  `X-Forwarded-For` entry, which the sender controls. It now uses the address the reverse proxy sets (`X-Real-IP`),
  and IPv6 addresses count per /64.
- Daily limit per sender in addition to the per-minute limit (10 per minute, 150 per day).
- Daily budget for sandbox scans (`SCANS_PER_DAY`, default 200); after that, links are checked without the sandbox.
- No inline JavaScript any more: the content security policy no longer allows `'unsafe-inline'`, and the result page
  passes its data as JSON. A crafted result link could previously run script on the page.
- Requests from other websites are rejected, and the API only accepts JSON.
- Request bodies are limited while they are read (a huge request could exhaust memory).
- Telegram bot: requires the webhook secret, limits checks per chat per day (counted as a hash, never the chat ID
  itself) and no longer sends internal error text to the chat.
- Error responses are generic; details go to the server log only.

### Changed
- Privacy policy (all eight languages): requests are counted per minute and per day; Telegram messages are counted
  per chat for one day. Last updated 2026-10-16.

## 0.1.0 — 2026-09-18 to 2026-09-19

### Added
- Check a suspicious link without opening it: traffic light in plain language, eight languages, no sign-up.
- Sub-pages (legal notice, privacy, shortcut, 404) in all eight languages; day and night mode.
- Self-hosted server with gzip responses and daily traffic counters.
