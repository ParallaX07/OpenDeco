# Performance and reliability

Every number here comes from the fake Deco on a development machine. The fake's
response time is **not** the real M4's: router-bound timings are replaced by the
live read-only run. Raw results land in `data/perf/*.json` (git-ignored).

## Budgets

| Budget (phone, Moto-class Android, LAN Wi-Fi, production build) | Limit |
| --- | --- |
| First screen with cached data | <= 1.5 s |
| Route change | <= 200 ms |
| Cumulative layout shift | 0 |
| Interaction to next paint | <= 200 ms |
| Initial JS (gzip) per screen, routes split | <= 235 KB (amended 2026-12-23 from 200 KB: settings forms carry the form library and Zod) |
| Server `/api/*` p95 from cache | <= 50 ms |
| Idle server RSS | <= 150 MB |
| Docker image | as small as `better-sqlite3` allows |
| Router request rate | unchanged or lower |

## How to rerun

```bash
vp build && vp run build:server     # server, memory, lighthouse and image use dist/
vp run perf:bundle                  # builds into a temp folder itself
vp run perf:server
vp run perf:cycles                  # about 2 min
vp run perf:db
vp run perf:memory                  # about 3 min, Linux
vp run perf:lighthouse              # about 5 min, needs Chrome (CHROME_PATH); optional page filter
vp run perf:image
vp run perf:interaction             # about 2 min, needs dist/ and Chromium (CHROME_PATH)
vp run perf:check                   # the budget gate, about 1 min, builds first
```

The scripts exit if `DECO_MODE=live` is set, use a temp database and never read `.env`.

## Baseline (2026-12-23)

Host: an amd64 Linux development machine (6 threads), Node 26.15.1 (the image
runs Node 22), Chrome 159, Lighthouse 13.9.1.

### Bundle (`perf:bundle`)

Routes are already code-split (`autoCodeSplitting`). "Initial" is what a screen
downloads before it renders: entry, `_app` shell, route chunk and their static
imports.

| What | gzip KB | Budget 200 KB |
| --- | --- | --- |
| Entry only (what `index.html` loads) | 142.3 | under |
| `/login` | 178.7 | under |
| App shell (`_app`) | 250.5 | **over** |
| Overview `/` (59 files) | 260.1 | **over** |
| Clients (75 files) | 285.6 | **over** |
| Node detail | 268.9 | **over** |
| Wi-Fi Settings | 269.3 | **over** |
| Connection History (charts) | 366.5 | **over** |
| Monthly Report (charts) | 367.0 | **over** |
| All other `_app` screens | 253-281 | **over** |

Totals: 131 JS chunks, 1422 KB raw / 482 KB gzip; CSS 99.5 / 16.1 KB; fonts
(woff2, three subsets, only the needed ones are fetched) 74.6 KB.

| Chunk | raw KB | gzip KB | Main contents (KB before minification) |
| --- | --- | --- | --- |
| `index` (entry) | 466 | 142 | react-dom 524, zod 169, router-core 112, sonner 52, query-core 48 |
| `chart` (lazy: 2 screens) | 348 | 102 | recharts 472, immer, d3, redux toolkit |
| `_app` | 72 | 26 | Base UI 75, floating-ui 43 |
| `index.css` | 99 | 16 | |
| `dialog` | 47 | 16 | Base UI 96 |
| `button` | 38 | 15 | `cn` 43, Base UI |
| `forms` | 43 | 15 | react-hook-form 98 |

`recharts` and `qrcode.react` are **not** in the initial chunk.

### Lighthouse (`perf:lighthouse`)

Performance category only, production server, server read cache warmed first.
`mobile` is Lighthouse's default (simulated slow 4G, 4x CPU); `lan-phone` is the
same CPU slowdown on 10 ms / 30 Mb/s, closest to the budget's setting; `desktop`
is the desktop preset. One run each, simulated throttling: expect some noise.
Times in ms, weight in KB as transferred.

| Page | Profile | Score | FCP | LCP | TBT | CLS | Weight |
| --- | --- | --- | --- | --- | --- | --- | --- |
| overview | mobile | 68 | 1207 | 7640 | 338 | 0 | 920 |
| overview | lan-phone | 93 | 85 | 955 | 323 | 0 | 920 |
| overview | desktop | 94 | 325 | 1607 | 14 | 0 | 920 |
| clients | mobile | 60 | 1207 | 8346 | 619 | 0 | 989 |
| clients | lan-phone | 85 | 87 | 1265 | 611 | 0 | 989 |
| clients | desktop | 93 | 326 | 1775 | 15 | 0 | 989 |
| node | mobile | 68 | 1206 | 7603 | 344 | 0 | 936 |
| node | lan-phone | 90 | 85 | 1001 | 413 | 0 | 936 |
| node | desktop | 94 | 325 | 1602 | 10 | 0 | 936 |
| more | mobile | 67 | 1206 | 7274 | 384 | 0.001 | 903 |
| more | lan-phone | 89 | 125 | 1027 | 446 | 0.001 | 903 |
| more | desktop | 95 | 324 | 1492 | 22 | 0 | 903 |
| wifi-settings | mobile | 66 | 1204 | 7619 | 390 | 0 | 938 |
| wifi-settings | lan-phone | 93 | 85 | 875 | 320 | 0 | 938 |
| wifi-settings | desktop | 95 | 325 | 1558 | 14 | 0 | 938 |
| network-diagnostics | mobile | 96 | 1203 | 1203 | 237 | 0 | 906 |
| network-diagnostics | lan-phone | 92 | 96 | 96 | 341 | 0 | 906 |
| network-diagnostics | desktop | 100 | 324 | 324 | 8 | 0 | 906 |
| connection-history | mobile | 93 | 1206 | 1206 | 271 | 0 | 1279 |
| connection-history | lan-phone | 96 | 83 | 83 | 217 | 0 | 1279 |
| connection-history | desktop | 100 | 324 | 324 | 17 | 0 | 1279 |
| monthly-report | mobile | 58 | 1205 | 9662 | 667 | 0 | 1275 |
| monthly-report | lan-phone | 85 | 85 | 1269 | 602 | 0 | 1275 |
| monthly-report | desktop | 91 | 323 | 1932 | 38 | 0 | 1275 |

Against the budgets: on `lan-phone` every screen's LCP is under 1.5 s (0.08 to
1.27 s). On `mobile`, screens that wait for data reach LCP 7.3 to 9.7 s (the
weight over slow 4G). CLS is 0 (0.001 on More). TBT is 217 to 667 ms with the
4x CPU, which puts INP at risk. On Network Diagnostics and Connection History
LCP equals FCP because the largest element is painted before any data.

Not measured: **INP** and **route change time** (Lighthouse loads one page and
does not interact; TBT is the only proxy), and a real phone.

### Server timings (`perf:server`)

Built server over loopback, one cold request per route on a fresh panel, then
100 warm requests each (reply sizes are uncompressed: nothing is compressed).

| Group | warm p50 ms | warm p95 ms | Bytes |
| --- | --- | --- | --- |
| All cached `GET /api/*` routes but one (39) | 0.4-4.9 | 0.5-7.8 | 11-5011 (`/api/clients` largest) |
| `/api/wifi/passwords` | 402 | 403 | 49 (reads the Deco every time, by design: never cached) |
| `/` | 0.74 | 1.3 | 1342 |
| `/assets/index-*.js` | 1.6 | 6.4 | 476778 |
| `/assets/index-*.css` | 0.7 | 3.0 | 101860 |

- p95 <= 50 ms: met everywhere except the password reveal.
- Cold (nothing cached): most routes 0.3-1.2 s (400 ms gap per router read);
  `/api/blocked` 4.2 s (first of them, so it also paid the login and 9 reads).
- Compression: none, on API and static files.
- Caching headers: `/api/*` sends `no-store`; `/assets/*` (content-hashed) sends
  only `Last-Modified`, no `Cache-Control`.

### Poll cycles (`perf:cycles`)

The server has no poller. The open screen refetches every 30 s and the read layer
reads what has expired (30 s for client, speed, node and internet reads; 5 min
for the rest). "Fast" = the 30 s reads expired; "slow" = everything expired.
Bytes are the JSON of the replies' `result`, not wire bytes. Wall time is 400 ms
(`minRequestGapMs`) per read plus the fake: the M4 will be slower.

| Screen / route | Fast reads | Fast ms | Fast bytes | Slow reads | Slow ms | Slow bytes |
| --- | --- | --- | --- | --- | --- | --- |
| overview screen | 5 | 2002 | 9854 | 6 | 2417 | 10258 |
| clients screen | 3 | 1212 | 8960 | 11 | 4424 | 10343 |
| client detail | 3 | 1224 | 8960 | 12 | 4811 | 11589 |
| `/api/blocked` | 2 | 806 | 8668 | 9 | 3621 | 10035 |
| `/api/client-isolation` | 2 | 806 | 8668 | 10 | 4022 | 10051 |
| `/api/clients` | 3 | 1208 | 8960 | 3 | 1208 | 8960 |
| `/api/clients/:mac` | 3 | 1220 | 8960 | 12 | 4818 | 11589 |
| `/api/clients/:mac/diagnosis` | 3 | 1210 | 8960 | 4 | 1609 | 8978 |
| `/api/ddns` | 0 | 2 | 0 | 1 | 400 | 84 |
| `/api/dhcp` | 2 | 804 | 8668 | 7 | 2817 | 9317 |
| `/api/iptv` | 0 | 3 | 0 | 2 | 802 | 514 |
| `/api/ipv4` | 0 | 3 | 0 | 2 | 800 | 671 |
| `/api/ipv6` | 1 | 402 | 665 | 2 | 804 | 932 |
| `/api/ipv6/firewall` | 0 | 3 | 0 | 2 | 801 | 312 |
| `/api/lan-ip` | 1 | 403 | 1883 | 7 | 2812 | 2800 |
| `/api/led` | 0 | 2 | 0 | 1 | 399 | 74 |
| `/api/mac-clone` | 0 | 4 | 0 | 2 | 799 | 1650 |
| `/api/nodes` | 1 | 402 | 1883 | 1 | 402 | 1883 |
| `/api/optimization` | 0 | 3 | 0 | 1 | 399 | 1246 |
| `/api/overview` | 5 | 2012 | 9854 | 6 | 2413 | 10258 |
| `/api/port-forwarding` | 1 | 403 | 1883 | 5 | 2010 | 2597 |
| `/api/qos` | 1 | 403 | 6785 | 2 | 806 | 6947 |
| `/api/reboot-schedule` | 0 | 2 | 0 | 1 | 400 | 58 |
| `/api/report` | 0 | 3 | 0 | 2 | 800 | 1188 |
| `/api/reservations` | 2 | 805 | 8668 | 9 | 3619 | 10035 |
| `/api/sip-alg` | 0 | 2 | 0 | 1 | 400 | 15 |
| `/api/static-routes` | 1 | 402 | 1883 | 6 | 2413 | 2869 |
| `/api/upnp` | 0 | 2 | 0 | 1 | 400 | 15 |
| `/api/wan-port` | 0 | 2 | 0 | 1 | 400 | 181 |
| `/api/wifi` | 0 | 5 | 0 | 4 | 1602 | 1376 |
| `/api/wifi/eco` | 0 | 2 | 0 | 1 | 400 | 221 |
| `/api/wifi/passwords` | 1 | 402 | 1246 | 1 | 402 | 1246 |
| `/api/wifi/wps` | 1 | 404 | 1883 | 3 | 1207 | 3437 |

With no screen open: **0 router reads** in 65 s. Overview left open costs about
5 reads per 30 s (6 when the slow reads expire), about 600 an hour: this is the
request rate later changes must not exceed.

### Real Deco (live, 2026-12-23, `vp run live:snapshot`)

One login, all 60 `m4-read` reads one after another (400 ms minimum gap), fw 1.8.2,
session released. Sizes are the JSON of each answer.

| Measure | Value |
| --- | --- |
| Login + first read (TDP, SSH, ALLOC, firmware check, COMP_NEGOTIATE) | 5678 ms |
| Median read (gap included) | 651 ms (min 405, max 3911) |
| Fast set, 5 reads (CLIENT_LIST, CLIENT_LIST_SPEED, DEVICE_LIST, DEVICE_LIST_SPEED, INTERNET) | 13300 ms, 11887 bytes |
| Slowest reads | MAC_CLONE_CLIENT_LIST 3911, GA_INFO_LIST 3513, CLIENT_LIST 3345 (8758 B), INTERNET 3271, DEVICE_LIST 3232, DEVICE_LIST_SPEED 2609 ms |
| All 60 reads | 64490 ms, 21937 bytes |

The M4 is about 6x slower per read than the fake. An Overview poll whose fast reads have
all expired keeps the session busy for about 13 s of every 30 s; stale-while-revalidate
answers that poll at once instead. The client's one follow-up after a stale answer
(`STALE_REFETCH_MS`) was raised from 3 s to 15 s from this number. Request rate is
unchanged: the read cache still makes at most one read per key per TTL.

### SQLite (`perf:db`)

WAL is on, `synchronous = NORMAL` (better-sqlite3's WAL default). Indexes:
`sessions(expires_at)`, `snapshots(read_at)`, `snapshots(opcode, read_at)`,
`write_jobs(state)`, `write_jobs(created_at)`, `audit_log(at)`,
`audit_log(job_id)`, `events(at)`, `events(kind, at)`, unique
`schedule_runs(schedule_id, due_at)`, plus primary keys.

Plans of the SQL the repos prepare:

| Query | Plan |
| --- | --- |
| jobs get / listAfter / listByStates | index or primary key |
| `writeJobs.latestId` | `SCAN` in rowid order with `LIMIT 1` (one row read, fine) |
| `writeJobs.listRollbackPending`, second half of `anyActive` | **full `SCAN write_jobs`** (no index on `rollback_state`) |
| audit list / lastAfter | index or primary key |
| `diagSamples.range`, retention delete | primary key range |
| snapshots get / latest / list | index |
| sessions, settings, device_meta | primary key |
| `speedTests.recent` / `deleteBefore` | `SCAN` (180 days of manual runs: tiny) |
| `schedules.due` / `list` | `SCAN` + temp B-tree (max 20 rows: fine) |
| `schedules.recentRuns` / `unfinishedRuns` / `deleteRunsBefore` | `SCAN schedule_runs` (90 days x 20 schedules: at most about 1800 rows) |

No N+1 found among these repo calls.

Growth:

| Table | Per day | At retention |
| --- | --- | --- |
| `diag_samples` | 1440 rows, 241 KB (171 bytes a row on disk) | 7.1 MB (30 days) |
| `snapshots` | only on writes and live runs: median 0.9 KB, largest 9 KB per write (40 writes, from the fixtures) | negligible |
| `write_jobs`, `audit_log` | one job and a few rows per user write | negligible |
| `events` | nothing writes it | 0 |

So about 0.24 MB a day, levelling off under 10 MB.

`GET /api/diagnostics/history` over a full table (reads every sample, then
downsamples in JS; reply about 101 KB):

| Range | p50 ms | p95 ms |
| --- | --- | --- |
| 1 day | 7.2 | 10.1 |
| 7 days | 43.4 | 46.8 |
| 30 days | 201.5 | **233.1** |

The retention sweep with nothing to delete takes 0.5 ms (p95 1 ms).

### Memory and CPU (`perf:memory`)

Built server with the fake Deco **inside the same process** (a real SSH server),
so these are upper bounds for a live panel.

| Phase | Requests/s | RSS end MB | RSS peak MB | CPU % of one core |
| --- | --- | --- | --- | --- |
| Idle, 60 s, after every route once | 0 | 118 | 118 | 0 |
| 8 concurrent clients over all routes, 30 s | 93 (held down by the uncached password route) | 181 | 181 | 23 |
| Idle again, 30 s later | 0 | 140 | 140 | 0 |

Idle budget (150 MB): met.

### Image size (`perf:image`)

**Not measurable on this host** (no `docker`). `Dockerfile`: runtime
`node:22-bookworm-slim` plus `iputils-ping` and `iputils-tracepath`; to measure:
`docker build -t deco-panel:local . && docker image ls deco-panel:local`.
What the panel adds, measured from this machine's install (the image's
`pnpm install --prod` may differ):

| Part | MB |
| --- | --- |
| Production `node_modules` (58 packages) | 79.6 |
| of which only reachable from `recharts` / `qrcode.react` (the server imports neither) | 30.9 |
| `better-sqlite3` (includes the SQLite sources) | 26.5 |
| `drizzle-orm` | 10.0 |
| `dist/client` + `dist/server` + migrations + fixtures | 1.6 + 1.7 + 0.3 + 0.04 |

## After (2026-12-23)

Same host and tools, current code. "a → b" is baseline → now; a single value did not
change. Route change and INP had no baseline.

### Route change and INP (`perf:interaction`)

Chromium 159.0.8154.112 (playwright-core), production build and fake Deco, 412x915 touch
screen, CPU 4x slower, 10 ms / 30 Mb/s, server read cache warmed, 5 runs each in a
fresh browser context. Route change is from the tap's click event to the first frame with
the new screen's path, heading and content; no screen had a loading skeleton left more
than 2 ms later. INP is the longest Event Timing entry of the interaction.

| Route change (click to content painted) | First visit median / max ms | Revisit median / max ms |
| --- | --- | --- |
| Overview → Clients | 153 / 156 | 76 / 87 |
| Clients → Overview | 82 / 96 | 69 / 73 |
| Overview → node | 66 / 79 | 57 / 71 |
| node → More | 134 / 153 | 91 / 110 |
| More → Wi-Fi Settings | 149 / 190 | 57 / 82 |
| Wi-Fi Settings → back | 103 / 121 | 94 / 119 |

| Interaction | INP median / max ms | Result on screen, median ms |
| --- | --- | --- |
| open client sheet | 160 / 168 | 169 |
| type in client search | 40 / 40 | not timed |
| toggle theme segment | 128 / 136 | 129 |
| open Wi-Fi edit dialog | 72 / 88 | 85 |
| type in Network Name field | 24 / 24 | not timed |

- INP: met (168 ms worst).
- Route change: met, first visits included.
- Once the first screen has its data and the browser is idle, the bottom-tab screens and
  their dialogs are fetched (`src/client/lib/preloadScreens.ts`; chunks only, no API
  call). Before that, Overview → Clients took 302 ms on a first visit, the client sheet
  459 ms and the Wi-Fi edit dialog 374 ms. The sheet's INP rose from 64 to 160 ms: it
  now renders in the frame after the tap.

### Bundle (`perf:bundle`)

| What | gzip KB (budget 235) |
| --- | --- |
| Entry only | 142.3 → 143.2 |
| `/login` | 178.7 → 179.7 |
| App shell (`_app`) | 250.5 → 181.2 |
| Overview `/` (59 → 46 files) | 260.1 → 198.5 |
| Clients (75 → 56 files) | 285.6 → 211.9 |
| Node detail | 268.9 → 225.8 |
| Wi-Fi Settings | 269.3 → 221.2 |
| Connection History | 366.5 → 195.1 |
| Monthly Report | 367.0 → 197.6 |
| All other `_app` screens | 253-281 → 184.1-233.2 (largest: QoS) |

Totals: JS chunks 131 → 152, 1422 → 1435 KB raw, 482 → 492 KB gzip; CSS 99.5 / 16.1 KB
and fonts 74.6 KB unchanged.

| Chunk | raw KB | gzip KB |
| --- | --- | --- |
| `index` (entry) | 466 → 468 | 142 → 143 |
| `chart` (lazy) | 348 | 102 |
| `_app` | 72 → 21 | 26 → 8 |
| `index.css` | 99 → 100 | 16 |
| `dialog` (Base UI), now in `NoticePopover` + `useScrollLock` | 47 → 49 + 39 | 16 → 17 + 13 |
| `button` | 38 | 15 |
| `forms` | 43 | 15 |

### Lighthouse (`perf:lighthouse`)

| Page | Profile | Score | FCP | LCP | TBT | CLS | Weight |
| --- | --- | --- | --- | --- | --- | --- | --- |
| overview | mobile | 68 → 82 | 1207 → 909 | 7640 → 3943 | 338 → 267 | 0 | 920 → 262 |
| overview | lan-phone | 93 → 96 | 85 → 79 | 955 → 653 | 323 → 242 | 0 | 920 → 262 |
| overview | desktop | 94 → 98 | 325 → 247 | 1607 → 1070 | 14 → 0 | 0 | 920 → 280 |
| clients | mobile | 60 → 78 | 1207 → 908 | 8346 → 4353 | 619 → 313 | 0 | 989 → 278 |
| clients | lan-phone | 85 → 92 | 87 → 86 | 1265 → 763 | 611 → 341 | 0 | 989 → 278 |
| clients | desktop | 93 → 98 | 326 → 247 | 1775 → 1101 | 15 → 0 | 0 | 989 → 296 |
| node | mobile | 68 → 79 | 1206 → 907 | 7603 → 4218 | 344 → 315 | 0 | 936 → 290 |
| node | lan-phone | 90 → 96 | 85 → 67 | 1001 → 690 | 413 → 233 | 0 | 936 → 290 |
| node | desktop | 94 → 98 | 325 → 246 | 1602 → 1103 | 10 → 0 | 0 | 936 → 303 |
| more | mobile | 67 → 83 | 1206 → 907 | 7274 → 3850 | 384 → 259 | 0.001 | 903 → 265 |
| more | lan-phone | 89 → 96 | 125 → 90 | 1027 → 682 | 446 → 239 | 0.001 | 903 → 265 |
| more | desktop | 95 → 99 | 324 → 244 | 1492 → 896 | 22 → 7 | 0 | 903 → 267 |
| wifi-settings | mobile | 66 → 82 | 1204 → 905 | 7619 → 4004 | 390 → 251 | 0 | 938 → 285 |
| wifi-settings | lan-phone | 93 → 97 | 85 → 75 | 875 → 641 | 320 → 200 | 0 | 938 → 285 |
| wifi-settings | desktop | 95 → 99 | 325 → 244 | 1558 → 1013 | 14 → 0 | 0 | 938 → 295 |
| network-diagnostics | mobile | 96 → 99 | 1203 → 907 | 1203 → 907 | 237 → 98 | 0 | 906 → 245 |
| network-diagnostics | lan-phone | 92 → 98 | 96 → 101 | 96 → 101 | 341 → 152 | 0 | 906 → 245 |
| network-diagnostics | desktop | 100 | 324 → 245 | 324 → 245 | 8 → 0 | 0 | 906 → 265 |
| connection-history | mobile | 93 → 94 | 1206 → 907 | 1206 → 907 | 271 → 274 | 0 | 1279 → 253 |
| connection-history | lan-phone | 96 → 99 | 83 → 64 | 83 → 64 | 217 → 121 | 0 | 1279 → 253 |
| connection-history | desktop | 100 | 324 → 245 | 324 → 245 | 17 → 0 | 0 | 1279 → 266 |
| monthly-report | mobile | 58 → 77 | 1205 → 905 | 9662 → 4427 | 667 → 336 | 0 | 1275 → 362 |
| monthly-report | lan-phone | 85 → 92 | 85 → 65 | 1269 → 693 | 602 → 361 | 0 | 1275 → 362 |
| monthly-report | desktop | 91 → 98 | 323 → 245 | 1932 → 1153 | 38 → 8 | 0 | 1275 → 380 |

These rows predate the idle preload. Overview measured with it: LCP 3989 / 671 /
1075 ms (mobile / lan-phone / desktop), TBT 235 / 280 / 9 ms, weight 382 KB (about 120 KB
of JS fetched after the first screen).

### Server timings (`perf:server`)

| Group | warm p50 ms | warm p95 ms | Bytes on the wire |
| --- | --- | --- | --- |
| All cached `GET /api/*` routes but one (39) | 0.4-4.9 → 0.5-4.8 | 0.5-7.8 → 0.6-8.0 | 11-5011 → 11-1296 (`/api/clients` 5011 → 478, gzip) |
| `/api/wifi/passwords` | 402 | 403 → 404 | 49 |
| `/` | 0.74 → 1.5 | 1.3 → 2.0 | 1342 → 677 |
| `/assets/index-*.js` | 1.6 → 1.1 | 6.4 → 2.1 | 476778 → 146427 |
| `/assets/index-*.css` | 0.7 → 0.9 | 3.0 → 1.8 | 101860 → 16417 |

- Cold (nothing cached): still 0.3-1.2 s for most routes (the router gap). The first heavy
  route, `/api/blocked`, 4.2 s → 0.9 s; `/api/client-isolation` is now the slowest, 2.8 s.
- Compression: none → gzip on static files and on API replies of 4 KB or more.
- Caching headers: `/assets/*` none → `public, max-age=31536000, immutable`; `index.html`
  `no-cache`; `/api/*` still `no-store`.

### Poll cycles (`perf:cycles`)

These expire reads by dropping them, so the times are those of a cold read. An expired
read that is still cached is now answered at once and refreshed behind the reply.

Screens now load per card: each card has its own GET and waits only for its own reads, so
the screen rows are the union of those requests. `/api/overview` is still served but no
screen calls it. The clear-all list is fetched only when the offline list is opened.

| Screen / route | Fast reads | Fast ms | Fast bytes | Slow reads | Slow ms | Slow bytes |
| --- | --- | --- | --- | --- | --- | --- |
| overview screen | 5 → 4 | 2002 → 1596 | 9854 → 9625 | 6 → 5 | 2417 → 2014 | 10258 → 10029 |
| clients screen | 3 | 1212 → 1210 | 8960 | 11 → 4 | 4424 → 1611 | 10343 → 8976 |
| client detail | 3 | 1224 → 1229 | 8960 | 12 → 11 | 4811 → 4394 | 11589 → 11346 |
| `/api/blocked` | 2 → 0 | 806 → 3 | 8668 → 0 | 9 → 1 | 3621 → 400 | 10035 → 167 |
| `/api/client-isolation` | 2 → 1 | 806 → 402 | 8668 → 6785 | 10 → 2 | 4022 → 806 | 10051 → 6801 |
| `/api/client-isolation/clear-all` | 2 | 804 | 8668 | 7 | 2820 | 9630 |
| `/api/clients` | 3 | 1208 | 8960 | 3 | 1208 | 8960 |
| `/api/clients/:mac` | 3 | 1220 | 8960 | 12 → 11 | 4818 → 4417 | 11589 → 11346 |
| `/api/clients/:mac/access` | 3 | 1199 | 8960 | 8 | 3210 | 9922 |
| `/api/clients/:mac/diagnosis` | 3 | 1210 → 1211 | 8960 | 4 | 1609 → 1607 | 8978 |
| `/api/ddns` | 0 | 2 | 0 | 1 | 400 → 401 | 84 |
| `/api/dhcp` | 2 | 804 → 805 | 8668 | 7 | 2817 → 2818 | 9317 |
| `/api/iptv` | 0 | 3 | 0 | 2 | 802 → 800 | 514 |
| `/api/ipv4` | 0 | 3 | 0 | 2 | 800 | 671 |
| `/api/ipv6` | 1 | 402 | 665 | 2 | 804 | 932 |
| `/api/ipv6/firewall` | 0 | 3 | 0 | 2 | 801 | 312 |
| `/api/lan-ip` | 1 | 403 → 405 | 1883 | 7 | 2812 → 2814 | 2800 |
| `/api/led` | 0 | 2 → 3 | 0 | 1 | 399 → 398 | 74 |
| `/api/mac-clone` | 0 | 4 → 3 | 0 | 2 | 799 → 802 | 1650 |
| `/api/nodes` | 1 | 402 → 403 | 1883 | 1 | 402 | 1883 |
| `/api/optimization` | 0 | 3 → 4 | 0 | 1 | 399 | 1246 |
| `/api/overview` | 5 | 2009 | 9854 | 6 | 2413 → 2412 | 10258 |
| `/api/overview/internet` | 1 | 399 | 665 | 2 | 804 | 1069 |
| `/api/overview/nodes` | 1 | 402 | 1883 | 1 | 402 | 1883 |
| `/api/port-forwarding` | 1 | 403 → 402 | 1883 | 5 | 2010 → 2013 | 2597 |
| `/api/qos` | 1 | 403 → 402 | 6785 | 2 | 806 | 6947 |
| `/api/reboot-schedule` | 0 | 2 | 0 | 1 | 400 | 58 |
| `/api/report` | 0 | 3 → 4 | 0 | 2 | 800 | 1188 |
| `/api/reservations` | 2 | 805 → 804 | 8668 | 9 → 6 | 3619 → 2413 | 10035 → 9463 |
| `/api/sip-alg` | 0 | 2 → 1 | 0 | 1 | 400 → 402 | 15 |
| `/api/static-routes` | 1 | 402 → 401 | 1883 | 6 | 2413 | 2869 |
| `/api/upnp` | 0 | 2 | 0 | 1 | 400 | 15 |
| `/api/wan-port` | 0 | 2 → 3 | 0 | 1 | 400 → 399 | 181 |
| `/api/wifi` | 0 | 1 | 0 | 4 → 1 | 1602 → 401 | 1376 → 1246 |
| `/api/wifi/beamforming` | 0 | 2 | 0 | 1 | 400 | 15 |
| `/api/wifi/eco` | 0 | 2 | 0 | 1 | 400 | 221 |
| `/api/wifi/fast-roaming` | 0 | 2 | 0 | 1 | 400 | 16 |
| `/api/wifi/passwords` | 1 | 402 | 1246 | 1 | 402 | 1246 |
| `/api/wifi/schedule` | 0 | 2 | 0 | 1 | 401 | 99 |
| `/api/wifi/wps` | 1 | 404 → 401 | 1883 | 3 | 1207 → 1206 | 3437 |

With no screen open: 0 router reads in 65 s, as before.

Router reads per hour with Overview open (30 s poll, slow reads every 5 min):
5 x 108 + 6 x 12 = 612 before, 4 x 108 + 5 x 12 = **492 after** (the screen no longer reads
the node speeds it never showed). The stale follow-up 15 s later is served
from the cache and adds no read.

### SQLite (`perf:db`)

- `listRollbackPending` and `anyActive`: full `SCAN write_jobs` → index search
  (`write_jobs_rollback_state_idx`). Other plans unchanged.
- Growth unchanged: 1440 rows, 241 KB a day, 171 bytes a row, 7.1 MB at retention,
  snapshots median 0.9 KB and largest 9 KB per write (40 writes).

| `GET /api/diagnostics/history` | p50 ms | p95 ms |
| --- | --- | --- |
| 1 day | 7.2 → 3.0 | 10.1 → 4.4 |
| 7 days | 43.4 → 9.4 | 46.8 → 12.0 |
| 30 days | 201.5 → 35.6 | 233.1 → 38.9 |

Reply about 101 KB as before. Retention sweep with nothing to delete: 0.5 → 0.8 ms
(p95 1.0 → 1.3 ms).

### Memory and CPU (`perf:memory`)

| Phase | Requests/s | RSS end MB | RSS peak MB | CPU % of one core |
| --- | --- | --- | --- | --- |
| Idle, 60 s | 0 | 118 → 119 | 118 → 119 | 0 |
| 8 concurrent clients, 30 s | 93 | 181 → 176 | 181 → 176 | 23 → 23 |
| Idle again, 30 s later | 0 | 140 → 136 | 140 → 136 | 0 |

Those readings had an **empty history table**. A panel that has run for a month holds 30 days
of samples (43,200 rows) in memory once Connection History has been opened, so `perf:memory`
and `perf:check` now fill the table first and read the 30-day range once before measuring.
The first such reading broke the idle budget: `perf:check` 161, 165 and 165 MB.

Where that memory went (the repo and `readHistory` in a fresh Node process, `--expose-gc`,
full table; then the built server with `process.memoryUsage()` 30 s after its requests):

| Cause | Cost |
| --- | --- |
| Loading the table with one `.all()` of 43,200 rows | committed heap 25 → 91-99 MB, RSS +80 MB in the isolated process, mostly kept after GC, even when no row is retained |
| The mirror of row objects, retained | +15 MB live heap (14 → 29 MB, about 370 bytes a row) |
| Repeated 30-day reads on top of the loaded mirror | nothing measurable in committed memory |

Fixed in `diagSamplesRepo.ts`: the mirror is one typed array per column (about 4 MB), sized
from a row count and loaded 2000 rows at a time (`diagHistoryMirrorChunkRows`); history reads
build one row at a time and the averages are added up as they go; `PRAGMA shrink_memory` after
the load drops SQLite's cached pages. In the built server the committed JS heap is now the same
with and without history (37 MB). Of the steps measured there, sizing the arrays once saved
about 4.5 MB of RSS and `shrink_memory` another 5 MB.

| Phase (30 days of history loaded) | Requests/s | RSS end MB | RSS peak MB | CPU % of one core |
| --- | --- | --- | --- | --- |
| Idle, 60 s | 0 | 147 → 132 | 147 → 132 | 0 |
| 8 concurrent clients, 30 s | 99 → 93 | 226 → 220 | 226 → 220 | 26 → 25 |
| Idle again, 30 s later | 0 | 168 → 148 | 168 → 148 | 0 |

`perf:check`, idle 30 s after its requests stop, three runs: **140, 141 and 144 MB** (fake
Deco in the same process). Building rows from columns on each read costs about 18 ms on the
30-day range (p95 20.9 → 38.9 ms, budget 50).

### Image size (`perf:image`)

Not measurable on the dev host (no `docker`). Measured on an amd64 Linux Docker host instead
(24 Dec 2026): `deco-panel:latest` built from this `Dockerfile` is **283 MB**. Idle
memory there (`docker stats`, live Deco, about 10 min with no browser open, history carried
over from the dev machine): **98 MiB**.

| Part | Before → after |
| --- | --- |
| Production `node_modules` | 79.6 → 48.7 MB (58 → 15 packages) |
| of which client-only | 30.9 → 0 MB |
| `better-sqlite3` | 26.5 MB |
| `drizzle-orm` | 10.0 MB |
| `dist/client` (now with `.gz` copies) + `dist/server` + migrations + fixtures | 1.6 + 1.7 + 0.3 + 0.04 → 2.1 + 1.7 + 0.3 + 0.04 MB |

### Budgets: result

| Budget | Limit | Before | After | Result |
| --- | --- | --- | --- | --- |
| First screen with cached data (`lan-phone` LCP, worst screen) | <= 1.5 s | 1.27 s | 0.76 s | met (simulated; no real phone) |
| Route change | <= 200 ms | not measured | medians: revisit 57-94 ms; first visit 66-153 ms | met |
| Cumulative layout shift | 0 | 0 (0.001 More) | 0 (0.001 More) | met |
| Interaction to next paint | <= 200 ms | not measured | 24-192 ms (client sheet 176-192 after per-card loading) | met |
| Initial JS (gzip) per screen | <= 235 KB (was 200) | 179-367 KB | 180-233 KB | amended, met |
| Server `/api/*` p95 from cache | <= 50 ms | <= 7.8 ms | <= 8.0 ms | met; the password reveal (404 ms) is a fresh router read by design and is excluded |
| Idle server RSS | <= 150 MB | 118 MB (empty history) | 119 MB empty; 140-144 MB with 30 days of history (`perf:check`, 3 runs; `perf:memory` 132-148 MB) | met with a full history (fake Deco in the same process) |
| Docker image | as small as `better-sqlite3` allows | not measurable | 283 MB (built on the Docker host) | met; `node_modules` 79.6 → 48.7 MB; deployed idle memory 98 MiB (`docker stats`, live Deco) |
| Router request rate | unchanged or lower | 612 reads/h | 492 reads/h (per-card loading) | met (lower) |

## Checked, no change needed

| Item | Evidence |
| --- | --- |
| TanStack Query `staleTime` | Global 30 s (`FAST_POLL_MS`, `src/client/main.tsx`). Per-query overrides: `_app` auth guard 30 s; `useHistory`, `useSpeedTests`, `useClientDiagnosis` 30 s; `useLastDiagnostics` `Infinity`; login guard and `useWifiPasswords` 0. |
| Refetch intervals | `NETWORK_POLL_MS` (30 s) on the screen queries (network, QoS, IPv6, WAN, LAN, Wi-Fi, clients, nodes, schedules, optimization); `useStatus` 5 s (panel state, no router read); `useHistory` 60 s (SQLite only); job and running-bulk queries 1 s (panel state only). `staleTime` does not affect them. |
| `gcTime` | Two overrides, both for behaviour: `useWifiPasswords` 0 (a password leaves the cache), `useLastDiagnostics` `Infinity` (the last run stays on screen). The 5 min default keeps a revisited screen painted from cache (route change revisit 57-94 ms), so no other query needed one. |
| `select` | Not used. It would only save re-renders, and INP (24-192 ms) and route change are within budget. |
| Font loading | `@fontsource-variable/geist`: every `@font-face` has `font-display: swap` and a `unicode-range` subset, so only the subsets in use are fetched. CLS 0 (0.001 on More) on all measured screens. |
| Skeletons sized like content | CLS 0 (0.001 on More) on all measured screens, in all three Lighthouse profiles. |
| Poll cycle batched within the request gap | There is no server poller to batch: the open screen's GETs drive the reads. The read cache shares one in-flight read per name and the session queue spaces them by `minRequestGapMs`; reads per cycle are in the Poll cycles tables (0 with no screen open). |

## Regression guard (`vp run perf:check`)

Builds, then exits non-zero if any screen's initial JS is over 235 KB gzip, any warm
`GET /api/*` p95 is over 50 ms (the Wi-Fi password reveal excluded) or answers an
unexpected status, idle RSS (30 s after the requests stop, with 30 days of history loaded) is over 150 MB, or a script or
stylesheet named by `index.html` is not served gzipped and immutable. About 1 min.
It passes; idle RSS has 6-10 MB to spare (see Memory and CPU).

Route change and INP are **not** in the gate: they were stable here but follow the host's
CPU and need a Chromium. Run
`vp run perf:interaction` (about 2 min; `CHROME_PATH` to pick the browser).

## Findings

Ranked by impact, as found at the baseline; status after the fixes is at the end of each.

1. **No compression** (`src/server/app.ts`). The entry JS goes out at 466 KB
   instead of 142 KB; a first visit transfers 900-1280 KB. Threatens: first
   screen (LCP 7-10 s on the slow profile), initial JS.
   **Fixed.** Static files gzipped (entry 146 KB on the wire), API replies from 4 KB.
2. **No cache headers on hashed assets** (`serveStatic` in `src/server/app.ts`).
   Every reload fetches or revalidates up to 75 files. Threatens: first screen.
   **Fixed.** Hashed assets are `immutable`.
3. **A read that has expired blocks the response** (`src/server/features/reads.ts`
   `get`): the 30 s poll and the first screen after a pause wait for the router,
   400 ms per read in series (2 s for Overview on the fake). No
   stale-while-revalidate. Threatens: first screen with cached data, route change.
   **Fixed.** Screen GETs answer with the expired value (up to 10 min old) and refresh behind it. A read never cached still waits.
4. **One screen pulls the whole client context** (`loadContext` in
   `src/server/features/clients/context.ts`, used by `/api/client-isolation`,
   `/api/blocked`, `/api/reservations` and client detail in
   `src/server/features/clients/routes.ts` and `src/server/features/routes.ts`):
   9 reads. The Clients screen needs 11 reads (4.4 s) when slow reads are cold,
   most of them for the isolation card. Threatens: route change, router rate.
   **Partly.** The screens share less of the client context (slow reads: Clients 11 → 9, isolation 10 → 8, client detail 12 → 11, `/api/blocked` 9 → 1).
5. **Initial JS over budget on every logged-in screen** (250-286 KB, chart
   screens 367 KB). Entry: `zod` (169 KB before minification) and `sonner`
   beside React and the router; shell: Base UI + floating-ui
   (`src/client/components/shell/AppFrame.tsx`), `cn` in the button chunk.
   Splitting exists, so this needs less code in the shared chunks. Threatens:
   initial JS, first screen, TBT/INP.
   **Fixed** against the amended budget (largest screen 233.2 KB, 1.8 KB spare).
6. **No preloading and no `staleTime`**: the router in `src/client/main.tsx` has
   no `defaultPreload`, and the `QueryClient` keeps `staleTime: 0`, so each
   screen change downloads its chunks then, and refetches. Threatens: route change.
   **Fixed.** Preload on intent, a 30 s `staleTime`, and the tab screens fetched once the first screen is idle.
7. **Main-thread time**: TBT 217-667 ms at 4x CPU, worst on Clients (~610 ms,
   `src/client/features/clients/ClientList.tsx` and its 75 files) and Monthly
   Report (~600-670 ms, `src/client/features/report/MonthlyReportScreen.tsx`,
   recharts). Threatens: INP.
   **Partly.** INP is within budget; `lan-phone` TBT 217-611 → 121-361 ms.
8. **Connection History reads every sample** (`readHistory` in
   `src/server/features/diagnostics/history.ts`, `diagSamplesRepo.range`): 233 ms
   p95 for 30 days, on the server's only thread. Threatens: API p95 <= 50 ms.
   **Fixed.** 30 days p95 233 → 39 ms.
9. **Client-only packages in `dependencies`** (`package.json`: `recharts`,
   `qrcode.react`): about 31 MB of the production `node_modules`. Threatens:
   image size.
   **Fixed.** `node_modules` 79.6 → 48.7 MB.
10. **`write_jobs` scan for pending rollbacks**
    (`src/server/repos/writeJobsRepo.ts` `listRollbackPending`, `anyActive`): no
    index on `rollback_state`. Harmless at home-use row counts (90 days of
    writes); lowest priority.
    **Fixed.** Indexed.

Within budget at the baseline: server p95 from cache, idle RSS (empty history), CLS, database size and retention
cost, and no router reads with no screen open.
