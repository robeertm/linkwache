# Usage figures (self-hosted build)

The Node server (`server/index.js`) keeps aggregated usage figures so the operator can see how much the service is
used and whether the machine it runs on is still enough. The Cloudflare build does not keep any.

## What is counted

Only numbers. Never stored: addresses, links, query strings, user agents, chat ids. The only per-visitor trace is the
anonymous bit pattern of the running day (see "Visitors").

| Field | Meaning |
|---|---|
| `req` | HTTP requests by group: `health`, `admin`, `telegram`, `api`, `bot`, `static`, `notfound`, `page` |
| `work` | checks by channel: `web`, `desktop`, `extension`, `android`, `v1_other`, `telegram`, `mail` |
| `cache` | part of `work` answered from the in-memory cache of the app API |
| `res` | verdicts `gruen` / `gelb` / `rot` |
| `rl`, `rl_by` | HTTP 429 answers, total and by group |
| `e5` | HTTP 5xx answers |
| `lat_work`, `lat_all` | response time histograms (ms) with `p50`/`p95`: checks, and every request except health checks |
| `peak_min`, `peak_min_real` | busiest wall-clock minute: all requests, and only `page` + `api` + `telegram` |
| `cpu_ms`, `rss_max_mb` | CPU time and peak memory of the server process |
| `bytes_in`, `bytes_out` | request and response bytes |
| `org` | the same figures split by origin (`ext`, `own`, `mon`), see below |
| `users`, `users_ext`, `users_all` (days only) | different visitors, see "Visitors" |

Groups, first match wins: `/api/health` → health; `/admin`, `/api/admin/*`, `/api/stats` → admin; `/telegram` →
telegram; empty, crawler, monitor, headless-browser or script user agent, or an own marker token → bot (since
revision 2 also for `/api/*`); other `/api/*` → api; file extensions and `/.well-known/` → static; 404 → notfound;
anything else → page.

## Origin (contract `dienst-stats/1`, revision 2)

Every request belongs to exactly one origin; first match wins:

| Origin | Rule |
|---|---|
| `mon` | health check; group `bot` (so also scripts and headless browsers on `/api/*`); user agent with an own marker token (`wk-pruefer`, `nas-dienstwache`, `systemlandkarte`); client header `x-linkwache-client: waechter/<version>` |
| `own` | operator page and stats; sender address private, loopback, link-local, shared-address-space (100.64.0.0/10, VPN) or unique-local IPv6, or inside the networks in `OWN_NETS` |
| `ext` | everything else: real visitors |

* The marker only classifies, it never grants a right. Own tools send e.g. `User-Agent: ... wk-pruefer/1`.
* `OWN_NETS` (environment, never in the repository): comma-separated CIDR blocks or single addresses (IPv4 or IPv6).
  Invalid entries are ignored; `own_nets_extra` in the answer only says that some are configured.
* `own_nets.txt` in the data directory (same format, `#` lines are comments) is read fresh when it changes (checked at most every
  15 s, no restart). The operator's job keeps it current because the public address of a home connection can change; a removed
  file means nothing extra, an unreadable one keeps the last list. Mobile networks away from home stay "outside" on purpose.
* The address is the one the rate limiter already uses (`X-Real-IP` of the reverse proxy, else the socket). The own-network
  test uses the raw address (also IPv6); counting visitors uses the IPv6 `/64`.
* The Telegram webhook is judged by its sender address (Telegram's servers send no browser agent).
* A check (`work`) counts for the origin of the request that caused it, also when it finishes in the background. Checks of the
  watchdog/monitor (`waechter/…`, marker agents) are `mon`, not real use. Rate-limit answers (`rl`) are counted per origin; only
  `org.ext.rl` is a real visitor being limited.
* `org.<origin>`: `{ "req": {group: n}, "pv", "work": {channel: n}, "rl", "e5", "bytes_in", "bytes_out" }`. `pv` (page views) =
  `req.page` answered with a status below 400 (note: a redirect counts, a 404 is not a page). Buckets counted before the split
  have no `org`; the old fields always hold the sum of everything.
* Day rows get `sep`: `full` (every request of the day is in `org`), `partial` (the split started that day) or `none`.
  `users` is `users_ext` when `sep` is `full`, else the old all-origin number `users_all`.

## Visitors

Visit days are never added up and called visitors. Distinct visitors from outside (`users_ext`) are counted once per UTC day,
also over restarts and updates, with a counting sketch (linear counting): a keyed hash (HMAC-SHA256, random key per day) of the
address (IPv6 per `/64`) sets one bit in a field of 65536 bits; the estimate is `n = -m * ln(z / m)` with `z` unset bits (at
`z = 0` capped at `m * ln(m)`, about 727,000). Error below 1 % up to several tens of thousands of visitors. Only origin `ext` and groups `page`
and `api` count (not the Telegram webhook, not bots, not files).

The field, the day key and the day live in `data/visitors-today.json` for the running day only. It is written atomically (temp
file + rename) together with `metrics.json` every minute and on shutdown, read at start when the day is the same, and deleted
or replaced at the day change: only the number stays. No address is stored; the field cannot be turned back into addresses
(a set bit only says that some address with that hash value came; the key stays in the file for that one day only). `users_all` is the older figure of all
origins: a keyed hash set in memory, never written, which continues from the stored number after a restart and may over-count
slightly.

## Storage

Buckets are UTC hours (`2026-11-16T21`) kept 30 days and UTC days kept 2 years, in `data/metrics.json`
(written every minute and on shutdown). Next to it `data/visitors-today.json` (running day only). Both live in the data
directory, so a code update or rollback (`scripts/ausrollen.sh` only swaps the source) keeps them.

### Archive

`metrics.json` also holds `archive`: one thin row per day since the first record, **never pruned** (numbers only):

```json
{"d": "2026-12-15", "sep": "partial",
 "ext": {"req": 10, "real": 8, "pv": 4, "work": 7, "rl": 0, "bytes_in": 0, "bytes_out": 99, "ch": {"web": 3}},
 "own": {}, "mon": {},
 "mixed": {"req": 40, "real": 30, "pv": 12, "work": 20, "rl": 1, "bytes_in": 0, "bytes_out": 5},
 "users_ext": 12, "users_all": 40}
```

`real` = `page` + `api` + `telegram` requests; `ch` = checks by channel; `mixed` = what was counted before the split (or in the
hour it started) and cannot be separated, never beautified (its `pv` is the page requests, whatever their status). `own` and
`mon` have the same fields as `ext`.

## API

`GET /api/stats?hours=168&days=730[&archive=1]` with `Authorization: Bearer <STATS_TOKEN or ADMIN_TOKEN>`.

- No token configured → 404. Wrong token → 401.
- Requests that came through the reverse proxy (`X-Real-IP` set) are only answered for private, loopback or
  shared-address-space (RFC 6598, used by VPNs) senders (403 otherwise), unless `STATS_PUBLIC=on`.
- 30 requests per minute per caller.

Answer (contract `dienst-stats/1`, `schema_rev` 2; new top-level fields `schema_rev`, `origin_since` (first hour with an origin
split, or null), `own_nets_extra`, `archive_days`; `archive` only with `archive=1`):

```json
{
  "schema": "dienst-stats/1", "service": "linkwache", "version": "0.7.0", "work_unit": "check",
  "generated": "2026-11-16T22:10:00Z", "bucket_tz": "UTC",
  "process": { "started": "…", "uptime_s": 3600, "cpu_ms": 51234, "rss_mb": 48 },
  "limits": { "per_minute": 10, "per_day": 150, "v1_per_minute": 60, "v1_per_day": 3000,
              "scan_budget_per_day": 200, "scans_today": 3 },
  "hours": [ { "t": "2026-11-16T21", "req": {}, "work": {}, "cache": {}, "res": {}, "rl": 0, "rl_by": {}, "e5": 0,
               "lat_work": { "n": 0, "p50": null, "p95": null, "h": [] }, "lat_all": {},
               "peak_min": 0, "peak_min_real": 0, "cpu_ms": 0, "rss_max_mb": 0, "bytes_in": 0, "bytes_out": 0 } ],
  "days": [ { "d": "2026-11-16", "sep": "full", "users": 12, "users_ext": 12, "users_all": 15, "…": "same fields as hours" } ],
  "legacy_days": [ { "d": "2026-09-19", "requests": 8123 } ],
  "archive": [ { "d": "2026-09-19", "sep": "none", "legacy": true, "mixed": { "req": 8123 } } ]
}
```

Histogram edges (ms): 10, 25, 50, 100, 250, 500, 1000, 1500, 2500, 5000, 10000, ∞. A percentile is the upper edge of
the first bucket reaching it (∞ reports 20000). `legacy_days` are the older daily request counters (`data/stats.json`)
that had no groups. In the `archive` they appear for the days before the first `metrics.json` day as thin rows (`legacy: true`,
`sep: "none"`, only `mixed.req`); nothing else is invented for them.
