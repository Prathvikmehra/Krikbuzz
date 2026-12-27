# Krikbuzz Live

Real-time cricket match centre engineered for zero-gap live ball delivery across clustered Node instances, backed by PostgreSQL truth and a shared TypeScript scoring engine. Fans follow live scorecards, predict over runs, chat with multilingual AI + rule moderation, and ask grounded statistical questions powered by precomputed facts and strict output validators. Runs smoothly even on tight free-tier LLM quotas, slow networks, and multi-tab mobile devices with offline PWA support.

Live site: `<<LIVE_URL>>`

---

## Judge Quick Start

Verify every contract endpoint against a live or local instance (`BASE="<<LIVE_URL>>"`, e.g. `http://localhost:3000`):

```bash
BASE="<<LIVE_URL>>"

# 1. Health, build commit, cluster status, and LLM lane quotas
curl -s "$BASE/api/health"
curl -s "$BASE/api/status"

# 2. Matches list, full state snapshot, and incremental ball catch-up
curl -s "$BASE/api/matches"
curl -s "$BASE/api/matches/demo/state"
curl -s "$BASE/api/matches/demo/balls?since=0&limit=50"

# 3. Sign up (or log in) as a fan and capture Bearer token
TOKEN=$(curl -s -X POST "$BASE/api/auth/signup" \
  -H "Content-Type: application/json" \
  -d '{"email":"judge-fan@example.com","password":"StrongPass123!","name":"Judge Fan"}' \
  | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.token)")
curl -s "$BASE/api/auth/me" -H "Authorization: Bearer $TOKEN"

# 4. Open over, submit prediction, check leaderboard
curl -s "$BASE/api/matches/demo/predictions/open" -H "Authorization: Bearer $TOKEN"
curl -s -X POST "$BASE/api/matches/demo/predictions" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"innings":1,"over":10,"bucket":"6-10"}'
curl -s "$BASE/api/matches/demo/leaderboard"

# 5. Send moderated fan chat and read history
curl -s -X POST "$BASE/api/matches/demo/chat" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"text":"What a cracking match today"}'
curl -s "$BASE/api/matches/demo/chat?limit=20"

# 6. Ask-the-match, suggestions, and innings summaries
curl -s "$BASE/api/matches/demo/ask/suggestions"
curl -s -X POST "$BASE/api/matches/demo/ask" \
  -H "Content-Type: application/json" \
  -d '{"question":"What is the current score?"}'
curl -s "$BASE/api/matches/demo/summaries"

# 7. Admin simulator & live demo commentary boost (requires admin JWT)
ADMIN_TOKEN=$(curl -s -X POST "$BASE/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"<<JUDGE_ADMIN_EMAIL>>","password":"<<JUDGE_ADMIN_PASSWORD>>"}' \
  | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.token)")
curl -s -X POST "$BASE/api/matches/demo/simulate" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"tick"}'
curl -s -X POST "$BASE/api/admin/commentary-boost" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"minutes":10}'
```

Live WebSocket check (Node 22 built-in `WebSocket` client or `ws`):

```bash
node -e "
const ws = new WebSocket('ws://localhost:3000/ws?matchId=demo');
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  console.log(m.type, m.seq ?? m.latestSeq ?? '');
  if (m.type === 'ball') ws.close();
};
"
```

---

## Judge Access

- **Admin credentials**: `<<JUDGE_ADMIN_EMAIL>>` / `<<JUDGE_ADMIN_PASSWORD>>` (seeded and synced automatically on every boot from `JUDGE_ADMIN_EMAIL` and `JUDGE_ADMIN_PASSWORD` alongside primary `ADMIN_EMAIL` / `ADMIN_PASSWORD`, repairing password hash or role if drifted).
- **Live simulated match ID**: `demo` (`Kalol Kings vs Surat Strikers`, `10` overs/innings, ticks every `2.5 s`, auto-resumes if paused longer than `SIM_STOP_MAX_SECONDS` = `90 s`, rate-limited at `30/min` per admin).
- **Scope note**: Admin actions (`/api/matches/:id/simulate` and `/api/admin/commentary-boost`) only control the synthetic `demo` simulator and temporary live-LLM commentary boost for demos; they cannot alter past scored balls or user-submitted chat/predictions.

---

## Admin Console (`#/admin`)

- **What it displays**: Simulator health & manual controls (`Tick`, `Start`, `Stop`, `Reset` with 4-second inline two-step confirm and auto-resume countdown computed from server timestamps), temporary Commentary Boost controls (`1..20` min), discovered server instances (`GET /api/status` sampled across requests, plus build commit), AI lane/purpose quota progress bars & latency (`p50`/`p95`), recent moderation blocks (60-char plain-text excerpts), newest users with **masked emails** (`p***@gmail.com`) and activity counts, and the latest privileged actions audit trail (`admin_audit`, capped at 500 retained rows).
- **API parity**: Every console view and control is backed directly by the documented REST API below (`GET /api/admin/*`, `POST /api/matches/:id/simulate`, `POST/DELETE /api/admin/commentary-boost`), so judges and operators can use either the UI or `curl`.
- **Server-enforced authorization**: Menu hiding and route checks on `#/admin` are purely UX; every admin endpoint enforces JWT verification (`requireAuth`), live PostgreSQL role lookup (`requireRole('admin')`), and per-admin rate limiting (`60/min` on read endpoints, `30/min` on simulator/boost mutations). `instance` inside `GET /api/admin/overview` always describes the specific server instance that answered that HTTP request.

---

## API Endpoints

| Method & Path | Auth | Purpose |
| --- | --- | --- |
| `GET /api/health`, `GET /api/status` | Public | Health check, build commit, instance ID, LLM lane quotas & latencies |
| `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me` | Public / Bearer | Fan registration (`role='fan'`), login, session verification |
| `GET /api/matches`, `GET /api/matches/:id/state`, `GET /api/matches/:id/balls` | Public | Match list, full scorecard snapshot, incremental ball catch-up |
| `POST /api/matches/:id/predictions`, `GET .../open`, `GET .../mine`, `GET .../leaderboard` | Auth / Public | Race-safe over predictions (`10`/`3`/`0` pts) and leaderboard |
| `GET/POST /api/matches/:id/chat`, `GET/POST .../ask`, `GET .../summaries` | Public / Auth | Moderated chat (`5/10s`), grounded Ask-the-match, innings summaries |
| `GET /api/push/config`, `POST/DELETE /api/push/subscribe`, `POST /api/push/test` | Public / Optional | Web Push VAPID config, subscription management, and test push |
| `POST /api/matches/:id/simulate` | Admin | Manual `tick`, `start`, `stop`, or `reset` on simulated match (`30/min`, audited) |
| `POST/DELETE /api/admin/commentary-boost` | Admin | Enable (`1..20` min) or cancel live LLM commentary boost (`30/min`, audited) |
| `GET /api/admin/overview` | Admin | Match status, entity counts, boost, LLM quotas, answering `instance`, and `build` |
| `GET /api/admin/moderation-log?limit=50` | Admin | Latest blocked message excerpts (max `200`, plain text, `no-store`) |
| `GET /api/admin/users?limit=50` | Admin | Newest accounts with masked emails (`p***@gmail.com`) and activity counts (max `200`) |
| `GET /api/admin/audit?limit=30` | Admin | Latest privileged admin and `system` watchdog audit entries (max `100`) |

---

## How to Tell Which Commit Is Live

Query `GET /api/status` and inspect the `build` object:

```json
{
  "build": {
    "commit": "<RENDER_GIT_COMMIT or 'dev'>",
    "startedAt": "2026-12-26T16:15:04.281Z"
  }
}
```

Render automatically injects `RENDER_GIT_COMMIT` on deploy; local dev falls back to `"dev"`.

---

## Architecture Diagram

```mermaid
flowchart LR
  Fan["Browser / PWA Client (React + Service Worker)"] -->|HTTPS REST| LB["Load Balancer"]
  Fan -->|WSS /ws?matchId=demo&since=seq| LB
  LB --> N1["Instance 1 (Express 5 + StartHub + Sim Leader Lock 727001)"]
  LB --> N2["Instance 2 (Express 5 + StartHub)"]
  N1 -->|SQL + FOR UPDATE / FOR SHARE| PG[("PostgreSQL (Truth + llm_usage + push_subscriptions)")]
  N2 -->|SQL + Gap Healing + Reconcile| PG
  N1 <-->|"Redis Pub/Sub krik:v1:events + Lua Rate Limit + Warm Keys"| Redis[("Redis")]
  N2 <-->|"Redis Pub/Sub + Lua Rate Limit + Warm Keys"| Redis
  N1 -->|Lanes + Token Buckets + RPD| LLM["Gemini & Groq Providers"]
  N1 -->|Chunks of 25| Push["Web Push (VAPID)"]
```

---

## Requirement-to-Feature Map (`M1`–`M7`, `G1`, `G2`, Bonuses)

| Requirement | Capability | Key Code Locations |
| --- | --- | --- |
| **M1** Foundation, DB & Auth | Postgres migrations (`001`–`006`), `pg_advisory_lock` migration lock, native `bcrypt` + HS256 JWT + `fan`/`admin` RBAC | [`server/src/migrate.ts`](server/src/migrate.ts), [`server/src/seed.ts`](server/src/seed.ts), [`server/src/auth/`](server/src/auth/routes.ts) |
| **M2** Cricket Engine & Live Sim | Pure shared scoring engine, leader-elected simulator (`727001`), auto-resume watchdog (`90 s`), rolling game retention (`5`) | [`server/src/domain/score.ts`](server/src/domain/score.ts), [`server/src/sim/advance.ts`](server/src/sim/advance.ts), [`server/src/sim/loop.ts`](server/src/sim/loop.ts) |
| **M3** Realtime WebSocket Hub | Native `ws` `/ws?matchId&since`, 6-step `JOINING -> LIVE` gap-free replay, `RingBuffer` (`500`), `15 s` ping/pong, React live centre | [`server/src/ws/hub.ts`](server/src/ws/hub.ts), [`server/src/ws/ring.ts`](server/src/ws/ring.ts), [`client/src/feed/useMatchFeed.ts`](client/src/feed/useMatchFeed.ts) |
| **M4** Over Predictions & Board | `FOR SHARE` vs `FOR UPDATE` zero-race lock, atomic tx scoring (`10`/`3`/`0`), expiry, 1s cached leaderboard, live WS announcements | [`server/src/predictions/repo.ts`](server/src/predictions/repo.ts), [`server/src/domain/predictions.ts`](server/src/domain/predictions.ts), [`client/src/ui/PredictTab.tsx`](client/src/ui/PredictTab.tsx) |
| **M5** Fan Chat & Moderation | User-ID sliding windows (`15` attempts, `5` msgs / `10 s`), multilingual Layer-1 rules + Layer-2 LLM, `Server-Timing`, optimistic UI | [`server/src/chat/routes.ts`](server/src/chat/routes.ts), [`server/src/moderation/`](server/src/moderation/service.ts), [`client/src/ui/ChatTab.tsx`](client/src/ui/ChatTab.tsx) |
| **M6** Grounded Commentary & Summaries | Post-commit async 3-tier commentary (`llm` moments -> `bank` -> `template`), `BANNED_DETAIL` guard, innings summaries | [`server/src/commentary/service.ts`](server/src/commentary/service.ts), [`server/src/commentary/bank.ts`](server/src/commentary/bank.ts), [`server/src/summary/service.ts`](server/src/summary/service.ts) |
| **M7** Grounded Ask-the-Match | 33-intent rule + JSON classifier, Postgres/scoring `Facts` engine, number/name/judgment validators, template fallback | [`server/src/ask/service.ts`](server/src/ask/service.ts), [`server/src/ask/facts.ts`](server/src/ask/facts.ts), [`server/src/ask/validate.ts`](server/src/ask/validate.ts) |
| **G1** Multi-Instance Clustering | `ClusterFacade` single path, Redis pub/sub (`krik:v1:events`), `MatchHealer` + adaptive Postgres reconciler (`1000 ms` degraded), Lua rate limits | [`server/src/cluster/cluster.ts`](server/src/cluster/cluster.ts), [`server/src/ws/healer.ts`](server/src/ws/healer.ts), [`server/src/ratelimit/redisLimiter.ts`](server/src/ratelimit/redisLimiter.ts) |
| **G2** PWA Offline Scorecard | Hand-written SW precache + 30-entry runtime API cache (`x-sw-cache: hit`), never caching `/auth`/`/ws`/`/balls`/`/chat` | [`client/sw/sw.template.js`](client/sw/sw.template.js), [`scripts/build-sw.mjs`](scripts/build-sw.mjs), [`client/src/ui/OfflineBanner.tsx`](client/src/ui/OfflineBanner.tsx) |
| **Bonus 1** Voice Ask | Browser Web Speech API dictation (`en-IN` / `hi-IN`) + `speechSynthesis` read-aloud; zero audio leaves browser | [`client/src/voice/recognition.ts`](client/src/voice/recognition.ts), [`client/src/ui/AskTab.tsx`](client/src/ui/AskTab.tsx) |
| **Bonus 2** Web Push Alerts | VAPID wicket notifications with `30 s` cooldown, `40/day` cap, chunk size `25`, automatic stale-sub cleanup | [`server/src/push/service.ts`](server/src/push/service.ts), [`server/src/push/routes.ts`](server/src/push/routes.ts), [`client/src/ui/WicketAlertsControl.tsx`](client/src/ui/WicketAlertsControl.tsx) |
| **Bonus 3** Run-Rate Worm Chart | Pure SVG worm chart (`wormSeries`) + accessible data table `<details>` toggle | [`client/src/ui/WormChart.tsx`](client/src/ui/WormChart.tsx), [`client/src/ui/wormSeries.ts`](client/src/ui/wormSeries.ts) |

---

## Local Setup & Scripts

1. Configure environment & install/build:
   ```bash
   cp server/.env.example server/.env
   # Set DATABASE_URL, TEST_DATABASE_URL, JWT_SECRET (>=32 chars), ADMIN_EMAIL, ADMIN_PASSWORD
   npm run build
   npm start
   ```
2. Development mode (two terminals):
   ```bash
   npm run dev:server   # tsx watch on :3000
   npm run dev:client   # Vite HMR on :5173 proxying /api and /ws -> :3000
   ```
3. Verification scripts:
   - `npm test` — server + client Vitest suites (never calls real LLMs or push providers)
   - `npm run e2e:install` / `npm run e2e` — Playwright + axe-core browser suite (`360x740` & `1280x800`, light & dark)
   - `npm run secret-scan` — scans tracked files & full git history for API keys or real DB URLs
   - `BASE_URL=<<LIVE_URL>> ADMIN_EMAIL=<<ADMIN_EMAIL>> ADMIN_PASSWORD=<<ADMIN_PASSWORD>> node scripts/smoke.mjs` — end-to-end REST + WS contract smoke test
   - `BASE_URL=<<LIVE_URL>> CLIENTS=60 DURATION=60 node scripts/cluster-check.mjs` — live 2-instance fan-out, chat spread, reconnect replay, and Redis limiter verification
   - `BASE_URL=http://localhost:3000 CLIENTS=50 DURATION=60 node scripts/loadtest.mjs --check-latency` — WebSocket fan-out benchmark

---

## Before Submission Checklist

1. Inspect row counts on your deployment DB (`DATABASE_URL` in env, never committed):
   ```bash
   npm run db:stats
   ```
2. Preview cleanup (dry run by default — deletes nothing):
   ```bash
   npm run db:clean
   ```
3. Purge synthetic load-test/QA chat messages, predictions, push subscriptions, moderation logs, and `fan` accounts **without touching `admin` accounts, matches, balls, or `llm_usage`**:
   ```bash
   npm run db:clean -- --confirm --confirm-host=<<DB_HOST>>
   ```
   (Add `--keep-users` to preserve seeded test fans.)
4. Run security and functional checks:
   ```bash
   npm run secret-scan
   npm test
   BASE_URL=<<LIVE_URL>> ADMIN_EMAIL=<<JUDGE_ADMIN_EMAIL>> ADMIN_PASSWORD=<<JUDGE_ADMIN_PASSWORD>> node scripts/smoke.mjs
   ```

---

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | — | Primary PostgreSQL connection string |
| `TEST_DATABASE_URL` | Tests | — | Separate Postgres DB truncated between integration tests |
| `JWT_SECRET` | Yes | — | HS256 secret (min 32 chars) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Prod | — | Primary admin synced on every boot (`>=12` chars in prod) |
| `JUDGE_ADMIN_EMAIL` / `JUDGE_ADMIN_PASSWORD` | No | — | Optional second judge admin (must differ from `ADMIN_EMAIL`) |
| `PORT` / `NODE_ENV` | No | `3000` / `development` | HTTP port & environment mode |
| `RENDER_GIT_COMMIT` | No | `"dev"` | Returned as `build.commit` in `GET /api/status` |
| `SIM_INTERVAL_MS` / `SIM_OVERS` / `SIM_AUTOSTART` | No | `2500` / `10` / `true` | Simulator tick rate, innings overs, boot auto-start |
| `SIM_STOP_MAX_SECONDS` | No | `90` | Max pause duration before watchdog auto-resumes simulated demo |
| `RETAIN_GAMES` | No | `5` | Recent games retained in `balls` and `innings_summaries` |
| `WS_MAX_CONNECTIONS` / `WS_RING_SIZE` | No | `5000` / `500` | Max WebSockets per node & RAM replay ring capacity |
| `REDIS_URL` | No | — | Optional `redis://` or `rediss://` for clustering |
| `INSTANCE_ID` / `INSTANCE_COUNT` | No | UUID / `1` | Instance label + RPM/Ask quota divider |
| `CLUSTER_RECONCILE_MS` | No | `5000` | Postgres tail check interval (`<=1000 ms` when multi-node & Redis down) |
| `LLM_ENABLED` | No | `true` (`.env.example`: `false`) | Master kill switch protecting shared free-tier API keys |
| `GEMINI_API_KEY` / `GROQ_API_KEY` | No | — | Provider credentials (lanes auto-skipped if unset) |
| `GEMINI_MODEL` / `GROQ_MODEL` / `GROQ_120B_MODEL` | No | `gemini-3.5-flash-lite`, `openai/gpt-oss-20b`, `openai/gpt-oss-120b` | Configured LLM lane models |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Push | — | Generated once via `npm run vapid` |

---

## LLM Quotas & Commentary Tiers

Real free-tier console limits vs Krikbuzz safety-margined caps:

| Lane | Provider & Model | Console Limit | Configured Cap |
| --- | --- | --- | --- |
| `gemini-lite` | Google `gemini-3.5-flash-lite` | 15 RPM, 500 RPD, 250K TPM | 12 RPM, 440 RPD |
| `groq-20b` | Groq `openai/gpt-oss-20b` | 10 RPM, 100 RPD, 8K TPM, 200K TPD | 8 RPM, 85 RPD |
| `groq-120b` | Groq `openai/gpt-oss-120b` | 10 RPM, 100 RPD, 8K TPM, 200K TPD | 8 RPM, 85 RPD |

- **Priority & shares**: `moderation` (`groq-20b,gemini-lite,groq-120b`, `250/day`), `ask` (`groq-120b,gemini-lite,groq-20b`, `150/day`), `summary` (`groq-20b,gemini-lite`, `40/day`), `commentary` (`gemini-lite,groq-20b`, `150/day` & `40/hr`), persisted in Postgres `llm_usage`. Low-priority purposes (`commentary`, `summary`) never take a lane's last `30%` per-minute bucket headroom.
- **Commentary tiers**: live LLM (`'llm'`) fires only for warm `'moments'` (wickets, sixes, plus budget-gated fours/no-balls, or all balls during an admin `/api/admin/commentary-boost`), falling back seamlessly to our audited `19`-category AI phrasebook (`'bank'`) and deterministic templates (`'template'`). Both `'llm'` and `'bank'` render the `"AI"` badge.

---

## Limitations and Design Choices

- **Free-tier LLM headroom**: Free Groq/Gemini tiers allow ~700 combined requests/day and reset asynchronously, so live ball commentary intentionally uses the audited `'bank'` phrasebook for routine balls rather than calling an LLM 34,560 times/day.
- **Redis at-most-once pub/sub**: Cross-node pub/sub drops during brief Redis restarts; Postgres remains the committed source of truth and `MatchHealer` heals holes on the next ball, on reconnect, or within `<= 1000 ms` via degraded polling.
- **Moderation outage asymmetry**: Pure ASCII text fails open (`rules_only`) when providers time out or daily shares exhaust, whereas non-Latin text returns `503 MODERATION_UNAVAILABLE` because static Unicode rules cover regional scripts less completely.
- **Voice & Push browser constraints**: Voice dictation relies on Chrome/Edge/Safari Web Speech API (hidden on unsupported browsers like Firefox); iOS Safari requires installing the PWA to Home Screen before enabling Web Push notifications.
- **Dependency audit note**: `npm --prefix client audit --omit=dev` reports `0` vulnerabilities; `npm --prefix server audit --omit=dev` reports 1 high advisory on `zod < 4.6.6` whose only upstream fix is a breaking major upgrade to `zod@4.x` (`npm audit fix --force` avoided intentionally so existing Zod v3 validation schemas remain stable).

---

## Design ("Scorebook")

- **Theme**: **Scorebook** defaults to Light **"Whites"** (`#F4EEE1` warm cream paper, `#1C1A16` ink, `#17613B` turf green) regardless of OS setting, with Dark **"Dusk"** (`#14110E` charcoal, `#7FC795` sage) and **System** selectable from the header menu (`localStorage` `'krik-theme'`, pre-painted by [theme-init.js](client/public/theme-init.js)). Match heroes, the featured home live card, and the sticky mini scorebar share a flat turf-green **Scoreboard Slab** (`--slab: #0F2A1D` / `#0B2118`, `--slab-num: #FFC93C`) framed by an inner dashed seam border.
- **Typography & layout**: Self-hosted Latin-only `@fontsource-variable/bricolage-grotesque` (`Bricolage Grotesque Variable`) for headings, display numerals, and mechanical `RollingNumber` score columns, paired with `@fontsource-variable/figtree` (`Figtree Variable`) for body copy (`~64 KB` combined font payload, zero CDNs). Flat surfaces with hairline `1px` borders, `2px` dashed seam dividers, `6/10/14px` radii, and curated 8-swatch earthy team monograms (`>= 4.5:1` WCAG AA contrast in both themes).
- **Celebrations & switch**: Moment overlays (`SIX!`, `FOUR!`, `WICKET!`) are governed by [momentController.ts](client/src/fx/momentController.ts) plus a dependency-free Canvas 2D particle engine ([engine.ts](client/src/fx/engine.ts), max 220 pooled particles, idle when inactive). Fans can toggle **Celebrations** (`krik-fx`, default On) inside the app-bar menu; effects automatically stand down for `prefers-reduced-motion` or `Save-Data`.

