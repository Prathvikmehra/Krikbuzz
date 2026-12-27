# Krikbuzz Live

<img src="docs/screenshots/preview-live.png" alt="Krikbuzz Live Scorebook match centre" width="720" />

Real-time cricket match centre built on Express 5, TypeScript, PostgreSQL, Redis pub/sub, native WebSockets, and React. Every simulated ball is scored atomically inside PostgreSQL and fanned out across clustered instances with gap-free reconnect replay while sharing the exact `@domain` scoring rules with the browser PWA. Grounded AI moderation, ball commentary, Ask-the-match Q&A, innings summaries, over predictions, fan chat, voice Ask, wicket Web Push alerts, and an admin console (`#/admin`) run cleanly inside tight free-tier LLM quotas.

Live site: https://krikbuzz-live-33ii.onrender.com

---

## Judge Quick Start

Verify every contract endpoint against a live or local instance (`BASE=https://krikbuzz-live-33ii.onrender.com`, e.g. `http://localhost:3000`):

```bash
BASE=https://krikbuzz-live-33ii.onrender.com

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

# 7. Admin simulator, boost, and read endpoints (requires admin JWT)
ADMIN_TOKEN=$(curl -s -X POST "$BASE/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"judge@krikbuzz.dev","password":"thunderbolt123"}' \
  | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.token)")
curl -s -X POST "$BASE/api/matches/demo/simulate" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"tick"}'
curl -s -X POST "$BASE/api/admin/commentary-boost" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"minutes":10}'
curl -s "$BASE/api/admin/overview" -H "Authorization: Bearer $ADMIN_TOKEN"
```

Live WebSocket check (Node 22 built-in `WebSocket` client):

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

## Test Logins

- **Judge admin account**: `judge@krikbuzz.dev` / `thunderbolt123` (synced automatically on every boot from `JUDGE_ADMIN_EMAIL` / `JUDGE_ADMIN_PASSWORD` alongside the primary `ADMIN_EMAIL` / `ADMIN_PASSWORD` environment variables, repairing password hash or role in PostgreSQL if drifted).
- **Admin scope**: Admins can trigger simulator actions (`tick`, `start`, `stop`, `reset`), enable or cancel temporary demo commentary boost (`1–20` min), and inspect the operations dashboard (`GET /api/admin/*`). Admins **cannot** alter past committed deliveries, leaderboard points, or user-submitted chat messages.
- **Fan self-registration**: Anyone can register a fan account at `/#/signup` (forced server-side to `role = 'fan'`, `409` on duplicate email) to predict overs, send moderated chat, and climb match leaderboards.
- **Admin console UI**: Available at **`/#/admin`** (menu link visible only to admins; access and all actions are strictly enforced on the server via JWT verification + PostgreSQL role lookup).

---

## Setup

### Prerequisites
- **Node.js 22+** and **npm**
- **PostgreSQL** (with a main database and separate `TEST_DATABASE_URL` for integration tests)
- **Redis** (optional locally; required only when clustering multiple server instances)

### Configuration (`server/.env`)
```bash
cp server/.env.example server/.env
```
Edit `server/.env` using [`server/.env.example`](server/.env.example) as reference (all variables parsed by [`server/src/config.ts`](server/src/config.ts)):

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | — | Primary PostgreSQL connection string |
| `TEST_DATABASE_URL` | Tests | — | Isolated Postgres DB truncated between integration tests |
| `JWT_SECRET` | Yes | — | HS256 signing secret (min 32 characters) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Prod | — | Primary admin synced on boot (`>= 12` chars in `production`) |
| `JUDGE_ADMIN_EMAIL` / `JUDGE_ADMIN_PASSWORD` | No | — | Optional second admin for judges (both required together; must differ from `ADMIN_EMAIL`) |
| `PORT` / `NODE_ENV` | No | `3000` / `development` | HTTP server port and environment (`development` \| `test` \| `production`) |
| `RENDER_GIT_COMMIT` | No | `"dev"` | Git commit hash reported in `GET /api/status` and `GET /api/admin/overview` |
| `SIM_INTERVAL_MS` / `SIM_OVERS` / `SIM_AUTOSTART` | No | `2500` / `10` / `true` | Simulator tick cadence (ms), innings length, and boot auto-start flag |
| `SIM_STOP_MAX_SECONDS` | No | `90` | Max pause duration before demo watchdog auto-resumes |
| `RETAIN_GAMES` | No | `5` | Rolling count of recent demo games kept in `balls` and `innings_summaries` |
| `WS_MAX_CONNECTIONS` / `WS_RING_SIZE` | No | `5000` / `500` | Per-node WebSocket cap and RAM ball ring buffer depth |
| `REDIS_URL` | No | — | Optional `redis://` or `rediss://` URL enabling cross-instance pub/sub, Lua rate limits, and warm sync |
| `INSTANCE_ID` (`RENDER_INSTANCE_ID`) | No | Random UUID | Instance identifier; falls back to `RENDER_INSTANCE_ID` then random UUID |
| `INSTANCE_COUNT` / `CLUSTER_RECONCILE_MS` | No | `1` / `5000` | Replica count dividing per-node RPM/Ask quotas; Postgres tail reconcile interval (`<= 1000 ms` degraded) |
| `LLM_ENABLED` | No | `true` (`.env.example`: `false`) | Master switch disabling live provider calls in dev so local runs never burn production quota |
| `GEMINI_API_KEY` / `GROQ_API_KEY` | No | — | Provider credentials (lanes auto-skipped cleanly when unset) |
| `GEMINI_MODEL` / `GROQ_MODEL` / `GROQ_120B_MODEL` | No | `gemini-3.5-flash-lite`, `openai/gpt-oss-20b`, `openai/gpt-oss-120b` | Configured model IDs per lane |
| `GEMINI_RPM` / `GEMINI_RPD` | No | `12` / `440` | Safety-margined per-minute & daily caps for `gemini-lite` |
| `GROQ_RPM` / `GROQ_20B_RPD` | No | `8` / `85` | Safety-margined per-minute & daily caps for `groq-20b` |
| `GROQ_120B_RPM` / `GROQ_120B_RPD` | No | `8` / `85` | Safety-margined per-minute & daily caps for `groq-120b` |
| `LLM_ORDER_MODERATION` | No | `groq-20b,gemini-lite,groq-120b` | Lane fallback order for chat moderation |
| `LLM_ORDER_COMMENTARY` | No | `gemini-lite,groq-20b` | Lane fallback order for live ball commentary |
| `LLM_ORDER_ASK` | No | `groq-120b,gemini-lite,groq-20b` | Lane fallback order for Ask classification/phrasing |
| `LLM_ORDER_SUMMARY` | No | `groq-20b,gemini-lite` | Lane fallback order for innings summaries |
| `MODERATION_LLM_DAILY_MAX` / `ASK_LLM_DAILY_MAX` / `SUMMARY_LLM_DAILY_MAX` | No | `250` / `150` / `40` | Daily per-purpose call shares (Ask divided by `INSTANCE_COUNT`) |
| `COMMENTARY_LLM_DAILY_MAX` / `COMMENTARY_LLM_HOURLY_MAX` | No | `150` / `40` | Daily and hourly commentary LLM caps |
| `COMMENTARY_MODE` | No | `moments` | Commentary strategy (`moments` \| `all` \| `bank`) |
| `COMMENTARY_WARM_SECONDS` / `COMMENTARY_QUEUE_MAX` / `COMMENTARY_CONCURRENCY` | No | `120` / `8` / `2` | Warm-viewer window and bounded async commentary worker settings |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Push | — | Web Push VAPID keys generated once via `npm run vapid` |

*(Optional test-only environment variables: `REDIS_TEST_URL` enables the multi-instance Redis Lua test in [`server/tests/ratelimit.test.ts`](server/tests/ratelimit.test.ts); `E2E_BASE_URL`, `E2E_ADMIN_EMAIL`, and `E2E_ADMIN_PASSWORD` override defaults in [`e2e/`](e2e/playwright.config.ts).)*

### Commands & Checks

```bash
# Development (two terminals: API/WS on :3000 + Vite HMR on :5173)
npm run dev:server
npm run dev:client

# Full production build (server tsc + client vite build + service worker) & start
npm run build
npm start

# Test suites (offline; never call real LLMs or push providers)
npm test

# Real-browser Playwright + axe-core E2E tests (run against npm start with LLM_ENABLED=false)
npm run e2e:install
npm run e2e

# WebSocket fan-out benchmark & two-instance live cluster check
npm run loadtest -- --check-latency
BASE_URL=https://krikbuzz-live-33ii.onrender.com CLIENTS=60 DURATION=60 node scripts/cluster-check.mjs
BASE_URL=https://krikbuzz-live-33ii.onrender.com ADMIN_EMAIL=judge@krikbuzz.dev ADMIN_PASSWORD=thunderbolt123 node scripts/smoke.mjs

# Database inspection, cleanup, VAPID generation, and secret audit
npm run db:stats
npm run db:clean                      # dry run by default
npm run db:clean -- --confirm --confirm-host=<exact-db-host>
npm run vapid
npm run secret-scan
```

### How to Tell Which Commit Is Live
Request `GET /api/status` and inspect `build`:
```json
{ "build": { "commit": "<RENDER_GIT_COMMIT or 'dev'>", "startedAt": "..." } }
```

### Before Submission Checklist
1. `npm run db:stats` then `npm run db:clean -- --confirm --confirm-host=<exact-db-host>` (purges synthetic test chat, predictions, push subs, moderation logs, and fans while preserving admins, matches, balls, and `llm_usage`).
2. `npm run secret-scan` (verifies tracked files and full git history contain zero API keys or DB secrets).
3. `npm test` and `BASE_URL=https://krikbuzz-live-33ii.onrender.com ADMIN_EMAIL=judge@krikbuzz.dev ADMIN_PASSWORD=thunderbolt123 node scripts/smoke.mjs`.

---

## Feature Status

> **Note:** The live demo match (`demo` — *Kalol Kings vs Surat Strikers*) is simulated inside PostgreSQL (`matches.is_simulated = true`) advancing one delivery every `2.5 s`.

| Requirement | Status | Where in the code | How to verify |
| --- | --- | --- | --- |
| **M1** Foundation, Postgres & Auth | Done | [`server/src/migrate.ts`](server/src/migrate.ts), [`server/src/seed.ts`](server/src/seed.ts), [`server/src/auth/routes.ts`](server/src/auth/routes.ts) | `npm test` (`api.int.test.ts`, `adminWatchdog.int.test.ts`) |
| **M2** Cricket Engine & Simulator | Done | [`server/src/domain/score.ts`](server/src/domain/score.ts), [`server/src/sim/advance.ts`](server/src/sim/advance.ts), [`server/src/sim/loop.ts`](server/src/sim/loop.ts) | `npm test` (`simulator.int.test.ts`, `generator.property.test.ts`) |
| **M3** Realtime WebSocket Hub & UI | Done | [`server/src/ws/hub.ts`](server/src/ws/hub.ts), [`server/src/ws/ring.ts`](server/src/ws/ring.ts), [`client/src/feed/useMatchFeed.ts`](client/src/feed/useMatchFeed.ts) | `npm test` (`ws.int.test.ts`), `npm run loadtest` |
| **M4** Over Predictions & Leaderboard | Done | [`server/src/predictions/repo.ts`](server/src/predictions/repo.ts), [`server/src/domain/predictions.ts`](server/src/domain/predictions.ts), [`client/src/ui/PredictTab.tsx`](client/src/ui/PredictTab.tsx) | `npm test` (`predictions.int.test.ts`), `/#/match/demo` Predict tab |
| **M5** Fan Chat & Moderation | Done | [`server/src/chat/routes.ts`](server/src/chat/routes.ts), [`server/src/moderation/service.ts`](server/src/moderation/service.ts), [`client/src/ui/ChatTab.tsx`](client/src/ui/ChatTab.tsx) | `npm test` (`chat.int.test.ts`, `moderation.test.ts`), `npm run modcheck` |
| **M6** Grounded Commentary & Summaries | Done with caveat | [`server/src/commentary/service.ts`](server/src/commentary/service.ts), [`server/src/commentary/bank.ts`](server/src/commentary/bank.ts), [`server/src/summary/service.ts`](server/src/summary/service.ts) | Runs under free-tier quotas (`llm` moments -> `bank` -> `template`); verify via `npm test` & `npm run commentcheck` |
| **M7** Grounded Ask-the-Match | Done with caveat | [`server/src/ask/service.ts`](server/src/ask/service.ts), [`server/src/ask/facts.ts`](server/src/ask/facts.ts), [`client/src/ui/AskTab.tsx`](client/src/ui/AskTab.tsx) | Closed 33-intent catalog under free-tier quotas; verify via `npm test` (`ask.test.ts`, `ask.int.test.ts`) & `npm run askcheck` |
| **G1** Multi-Instance Clustering (Redis) | Done | [`server/src/cluster/cluster.ts`](server/src/cluster/cluster.ts), [`server/src/ws/healer.ts`](server/src/ws/healer.ts), [`server/src/ratelimit/redisLimiter.ts`](server/src/ratelimit/redisLimiter.ts) | `npm test` (`cluster.int.test.ts`), `node scripts/cluster-check.mjs` |
| **G2** PWA Offline Scorecard | Done | [`client/sw/sw.template.js`](client/sw/sw.template.js), [`scripts/build-sw.mjs`](scripts/build-sw.mjs), [`client/src/ui/OfflineBanner.tsx`](client/src/ui/OfflineBanner.tsx) | `npm run e2e` (Test 6 offline reload), `npm test` (`pwa.test.ts`) |
| **Bonus** Voice Ask | Done with caveat | [`client/src/voice/recognition.ts`](client/src/voice/recognition.ts), [`client/src/voice/speak.ts`](client/src/voice/speak.ts), [`client/src/ui/AskTab.tsx`](client/src/ui/AskTab.tsx) | Needs a browser supporting the Web Speech API (Chrome/Edge/Safari); `npm test` (`voice.test.ts`) |
| **Bonus** Wicket Web Push Alerts | Done with caveat | [`server/src/push/service.ts`](server/src/push/service.ts), [`server/src/push/routes.ts`](server/src/push/routes.ts), [`client/src/ui/WicketAlertsControl.tsx`](client/src/ui/WicketAlertsControl.tsx) | VAPID server-to-push-service hand-off verified (`push.int.test.ts`, HTTP `200` on `/api/push/test`); on-device toast depends on browser/OS notification settings & 40/day cap |
| **Bonus** Run-Rate Worm Chart | Done | [`client/src/ui/WormChart.tsx`](client/src/ui/WormChart.tsx), [`client/src/ui/wormSeries.ts`](client/src/ui/wormSeries.ts) | `npm test` (`wormChart.test.ts`), `npm run e2e` (Test 5 Scorecard tab) |
| **Extra** Admin Console (`#/admin`) | Done | [`server/src/admin/routes.ts`](server/src/admin/routes.ts), [`client/src/ui/AdminPage.tsx`](client/src/ui/AdminPage.tsx) | `npm test` (`adminConsole.int.test.ts`), `npm run e2e` (`admin.spec.ts`) |
| **Extra** Celebrations Engine | Done | [`client/src/fx/momentController.ts`](client/src/fx/momentController.ts), [`client/src/fx/engine.ts`](client/src/fx/engine.ts), [`client/src/fx/planner.ts`](client/src/fx/planner.ts) | `npm test` (`momentController.test.ts`, `fx.test.ts`), `npm run e2e` (Test 8) |
| **Extra** Scorebook Themes | Done | [`client/src/styles/tokens.css`](client/src/styles/tokens.css), [`client/src/theme/preference.ts`](client/src/theme/preference.ts), [`client/public/theme-init.js`](client/public/theme-init.js) | `npm test` (`contrast.test.ts`, `theme.test.ts`), `npm run e2e` |

---

## Required Endpoints

| Method & Path | Auth | Request Body / Query |
| --- | --- | --- |
| `GET /api/health` | Public | — |
| `GET /api/status` | Public | — |
| `POST /api/auth/signup` | Public | `{ email, password, name }` |
| `POST /api/auth/login` | Public | `{ email, password }` |
| `GET /api/auth/me` | Bearer | — |
| `GET /api/matches` | Public | — |
| `GET /api/matches/:id` | Public | — |
| `GET /api/matches/:id/state` | Public | — |
| `GET /api/matches/:id/balls` | Public | `?since=0&limit=1000` (max `2000`) |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` |
| `GET /api/matches/:id/predictions/open` | Optional | — |
| `GET /api/matches/:id/predictions/mine` | Bearer | `?limit=20` (max `100`) |
| `GET /api/matches/:id/leaderboard` | Optional | `?limit=50` |
| `GET /api/matches/:id/chat` | Public | `?since=<id>&limit=50` (max `200`) |
| `POST /api/matches/:id/chat` | Bearer | `{ text }` |
| `GET /api/matches/:id/ask/suggestions` | Public | — |
| `POST /api/matches/:id/ask` | Optional | `{ question }` |
| `GET /api/matches/:id/summaries` | Public | `?gameNo=<n>` |
| `GET /api/push/config` | Public | — |
| `POST /api/push/subscribe` | Optional | `{ matchId, subscription: { endpoint, keys: { p256dh, auth } } }` |
| `DELETE /api/push/subscribe` | Public | `{ endpoint }` |
| `POST /api/push/test` | Public | `{ endpoint }` |
| `WS /ws` | Public | `?matchId=<id>&since=<seq>` |
| `POST /api/matches/:id/simulate` | Admin | `{ action: 'tick' \| 'start' \| 'stop' \| 'reset' }` |
| `POST /api/admin/commentary-boost` | Admin | `{ minutes }` (`1..20`) |
| `DELETE /api/admin/commentary-boost` | Admin | — |
| `GET /api/admin/overview` | Admin | — |
| `GET /api/admin/moderation-log` | Admin | `?limit=50` (max `200`) |
| `GET /api/admin/users` | Admin | `?limit=50` (max `200`) |
| `GET /api/admin/audit` | Admin | `?limit=30` (max `100`) |

---

## Architecture

Full system diagram, complete PostgreSQL schema & constraints, request/WebSocket/AI sequences, trade-off table, cluster failure matrix, 100k-fan scaling notes, and next steps live in [`ARCHITECTURE.md`](ARCHITECTURE.md). Interview Q&A pointers live in [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md).

---

## AI Usage Log

### How AI Was Used to Build
We designed the project iteratively across day-by-day engineering specifications produced by an AI planner and reviewer, then implemented code, migrations, tests, and Playwright suites with the Antigravity coding agent. At every milestone we reviewed diffs by hand, ran local Vitest and Playwright checks plus live Render cluster diagnostics, and fed real failure logs back to drive targeted fixes.

### What Humans Decided and Verified
- **Architecture & stack constraints**: Choice of Express 5, PostgreSQL (`pg` raw SQL, row locks, advisory locks), native `bcrypt`, native `ws` WebSockets, Redis pub/sub healing, plain CSS tokens without UI kits, strict zero-`any` TypeScript, and `Cache-Control: no-store`.
- **Real bugs caught and resolved through manual testing**:
  1. **Hindi/Devanagari chat abuse bypass**: Manual tests slipped Devanagari abuse past Latin-only rules silently when keys/models were unconfigured -> built script-aware Devanagari normalization/blocklists, multilingual Layer 2 prompting, throttled fail-open logging, and `503 MODERATION_UNAVAILABLE` holds for unverified non-Latin messages during LLM outages.
  2. **Phrasebook placeholder & detail leaks**: Human review spotted `{out}` rendering as the literal word `"out"` and ungrounded fielding/shot jargon -> renamed `{out}` to `{dismissed}` (requiring `{dismissed}` in wicket categories and disallowing `{batter}` on wickets), added `BANNED_DETAIL_TERMS`, pruned bad lines across `bank:audit` runs, and created persistent `bank.removed.json`.
  3. **Opinionated Ask phrasing**: Live testing caught an LLM rephrase saying *"Kalol Kings are ahead"* -> locked `match_status` strictly to deterministic templates and banned `JUDGMENT_WORDS` in [`server/src/ask/validate.ts`](server/src/ask/validate.ts).
  4. **Credential rotation & boot sync**: After an admin password was exposed in chat, we rotated credentials, enforced `ADMIN_EMAIL` / `ADMIN_PASSWORD` + `JUDGE_ADMIN_*` boot synchronization in [`server/src/seed.ts`](server/src/seed.ts), and kept [`scripts/secret-scan.mjs`](scripts/secret-scan.mjs) green across git history.
  5. **Free-tier quota architecture**: Checking live Gemini and Groq console limits (~700 usable calls/day combined) replaced per-ball LLM calls with the 3-tier `llm` -> `bank` -> `template` architecture, Postgres `llm_usage` persistence, and `LLM_ENABLED=false` local hygiene.
  6. **Blocked `422` chat UX regression**: Manual testing caught blocked messages staying in the chat log with a broken Retry button -> switched `422 MESSAGE_BLOCKED` to remove the bubble immediately and restore editable text cleanly into `#chat-input`.

### AI Inside the Product
- **Where LLMs are called**: Layer 2 chat moderation, Tier 1 live moment commentary, unknown-phrasing Ask intent classification and eligible multi-fact Ask phrasing, and innings summary highlights.
- **Configured providers & models** ([`server/src/config.ts`](server/src/config.ts)): Google `gemini-3.5-flash-lite` (`12 RPM`, `440 RPD`), Groq `openai/gpt-oss-20b` (`8 RPM`, `85 RPD`), and Groq `openai/gpt-oss-120b` (`8 RPM`, `85 RPD`), ordered per purpose via `LLM_ORDER_*`, guarded by token buckets, `30%` low-priority headroom reservation, per-purpose daily/hourly caps, and 30 s / `Retry-After` circuit breakers.
- **Guardrails**: Strict JSON schemas, `<<<...>>>` untrusted prompt delimiters, [`validateCommentary`](server/src/commentary/validate.ts), [`validateBankLine`](server/src/commentary/bankValidate.ts), [`validateAnswer`](server/src/ask/validate.ts), [`validateSummary`](server/src/summary/validate.ts), `BANNED_DETAIL_TERMS`, `JUDGMENT_WORDS`, and deterministic templates as universal fallback.
- **What AI is NOT allowed to do**: Compute match scores, invent player names/records/numbers, answer match predictions, override moderation rules silently on non-Latin outages, or leak DB records.

### How to Audit This
- **Offline automated checks** (use `FakeProvider`, never touch real LLMs): `npm test`
- **Phrasebook audit & inspection**: `npm run bank:audit`, `npm run bank:review`
- **Live provider diagnostics** (explicit `--real` opt-in, logs `llm_usage` delta): `npm run llmcheck -- --real`, `npm run modcheck -- --real -- "What a shot"`, `npm run commentcheck -- --real`, `npm run askcheck -- --real -- "Who is batting?"`
- **Repo secret scan**: `npm run secret-scan`

---

## Limitations and Design Choices

- **Simulated fixture data**: Live ball progression uses the weighted simulator rather than an external paid cricket API (`matches.is_simulated = true`).
- **Free-tier LLM headroom**: Routine non-moment deliveries intentionally use the audited `'bank'` phrasebook rather than spending ~34,560 live calls/day.
- **Redis degraded polling**: Redis pub/sub outages degrade cross-instance latency to `<= 1000 ms` Postgres tail reconciliation.
- **Moderation outage asymmetry**: Pure ASCII text fails open (`'rules_only'`) when LLM providers time out, whereas non-Latin scripts return `503 MODERATION_UNAVAILABLE` until providers recover.
- **Browser API & OS dependencies**: Voice Ask requires Web Speech API support; Web Push delivery to desktop/mobile banners depends on browser FCM connectivity and OS notification settings alongside the server's 40/day UTC cap.
- **Live two-instance cluster verification**: Tested against `https://krikbuzz-live-33ii.onrender.com` (`CLIENTS=60`, `DURATION=60s` across 2 Render instances) — `0` gaps/dupes/disorders across `23` settled ball seqs (`maxSpreadMs = 111 ms`), `60/60` cross-instance chat delivery (`postDurationMs = 632 ms`, `fanoutSpreadMs = 10 ms`), `since=N` reconnect replay pass, shared Redis rate limit (`5x201, 3x429`), and all `13` `smoke.mjs` contract assertions green (`scripts/cluster-check.mjs`, `scripts/smoke.mjs`).

---

## License

No `LICENSE` file is present in this repository; all source code and documentation are provided for hackathon judging and interview review.
