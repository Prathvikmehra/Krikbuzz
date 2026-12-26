# Krikbuzz Live

Real-time cricket match centre (Day 4C of 5): PostgreSQL persistence, Redis multi-instance pub/sub + gap healing, JWT authentication & role-based access, deterministic cricket scoring engine, leader-elected live ball simulator, native WebSocket hub with gap-free replay, over predictions & leaderboard, moderated fan chat, grounded AI ball commentary, innings summaries, voice & text Ask-the-match, PWA offline scorecard, Web Push wicket alerts, and run-rate worm chart.

## Quick Start

1. Install dependencies and configure environment:
   ```bash
   cp server/.env.example server/.env
   # Fill in DATABASE_URL, TEST_DATABASE_URL, JWT_SECRET (>=32 chars), ADMIN_EMAIL, ADMIN_PASSWORD
   npm run build
   ```
2. Start the server (serves the built React client, runs migrations, seeds matches + admin, starts simulator and WebSocket hub):
   ```bash
   npm start
   ```
3. For local development in two terminals:
   ```bash
   npm run dev:server
   npm run dev:client
   ```
4. Run all tests (server + client):
   ```bash
   npm test
   ```
5. Run the smoke check against a running server:
   ```bash
   BASE_URL=http://localhost:3000 ADMIN_EMAIL=admin@krikbuzz.local ADMIN_PASSWORD=your-admin-password node scripts/smoke.mjs
   ```

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | — | Primary PostgreSQL connection string |
| `TEST_DATABASE_URL` | For tests | — | Separate PostgreSQL database truncated between integration tests |
| `JWT_SECRET` | Yes | — | HMAC-SHA256 signing secret (minimum 32 characters) |
| `ADMIN_EMAIL` | Prod: Yes | — | Seeded admin account email (skipped with warning if absent in dev) |
| `ADMIN_PASSWORD` | Prod: Yes | — | Seeded admin password (minimum 12 characters in production) |
| `PORT` | No | `3000` | HTTP listen port |
| `NODE_ENV` | No | `development` | `development`, `test`, or `production` |
| `SIM_INTERVAL_MS` | No | `2500` | Simulator tick interval in milliseconds |
| `SIM_OVERS` | No | `10` | Overs per innings for the live simulated match |
| `SIM_AUTOSTART` | No | `true` | Automatically start the simulator loop on boot |
| `RETAIN_GAMES` | No | `5` | Number of most recent games retained per simulated match |
| `WS_MAX_CONNECTIONS` | No | `5000` | Maximum concurrent WebSocket connections before `503` |
| `WS_RING_SIZE` | No | `500` | Per-match in-memory ball ring buffer capacity |
| `GROQ_API_KEY` | No | — | Groq API key (optional; skipped if unset) |
| `GEMINI_API_KEY` | No | — | Google Gemini API key (optional; skipped if unset) |
| `GROQ_MODEL` | No | `openai/gpt-oss-20b` | Model for `groq-20b` lane |
| `GROQ_120B_MODEL` | No | `openai/gpt-oss-120b` | Model for `groq-120b` lane |
| `GEMINI_MODEL` | No | `gemini-3.5-flash-lite` | Model for `gemini-lite` lane |
| `GROQ_RPM` / `GROQ_20B_RPD` | No | `8` / `85` | Safety-margined RPM/RPD for `groq-20b` (real: 10 RPM, 100 RPD) |
| `GROQ_120B_RPM` / `GROQ_120B_RPD` | No | `8` / `85` | Safety-margined RPM/RPD for `groq-120b` (real: 10 RPM, 100 RPD) |
| `GEMINI_RPM` / `GEMINI_RPD` | No | `12` / `440` | Safety-margined RPM/RPD for `gemini-lite` (real: 15 RPM, 500 RPD) |
| `INSTANCE_COUNT` | No | `1` | Divides per-instance RPM and `ASK_LLM_DAILY_MAX` quotas cleanly across nodes |
| `REDIS_URL` | No | — | Optional Redis URL (`redis://` or `rediss://`) enabling multi-instance pub/sub, shared warm markers, and shared rate limiters |
| `INSTANCE_ID` | No | `RENDER_INSTANCE_ID` / UUID | Identifier returned in `X-Instance-Id`, WebSocket `hello`, and `/api/status` |
| `CLUSTER_RECONCILE_MS` | No | `5000` | Interval (ms) checking Postgres for missed tail balls across cluster instances |
| `LLM_ENABLED` | No | `true` | Master kill switch (`false` skips all LLM calls cleanly; `.env.example` sets `false` for local dev) |
| `LLM_ORDER_MODERATION` | No | `groq-20b,gemini-lite,groq-120b` | Lane preference order for chat moderation (`high` priority; prefers fast ~0.4 s Groq 20B) |
| `LLM_ORDER_COMMENTARY` | No | `gemini-lite,groq-20b` | Lane preference order for live ball commentary (`low` priority) |
| `LLM_ORDER_ASK` | No | `groq-120b,gemini-lite,groq-20b` | Lane preference order for Ask-the-match (`high` priority) |
| `LLM_ORDER_SUMMARY` | No | `groq-20b,gemini-lite` | Lane preference order for innings summaries (`low` priority) |
| `MODERATION_LLM_DAILY_MAX` | No | `250` | Daily UTC share across lanes for moderation |
| `COMMENTARY_LLM_DAILY_MAX` | No | `150` | Daily UTC share across lanes for live commentary |
| `COMMENTARY_LLM_HOURLY_MAX` | No | `40` | Hourly UTC cap on live commentary calls |
| `COMMENTARY_MODE` | No | `moments` | `moments` (sixes/wickets + budget-gated 4s/no-balls), `all`, or `bank` |
| `ASK_LLM_DAILY_MAX` | No | `150` | Daily UTC share across lanes for Ask-the-match |
| `SUMMARY_LLM_DAILY_MAX` | No | `40` | Daily UTC share across lanes for innings summaries |
| `COMMENTARY_WARM_SECONDS` | No | `120` | Seconds a match stays warm after an HTTP read without WebSockets |
| `COMMENTARY_QUEUE_MAX` | No | `8` | Max queued/active commentary LLM tasks before phrasebook fallback |
| `COMMENTARY_CONCURRENCY` | No | `2` | Max concurrent commentary LLM requests |
| `VAPID_PUBLIC_KEY` | Push: Yes | — | Public VAPID key (`npm run vapid`); push stays disabled when any VAPID var is missing |
| `VAPID_PRIVATE_KEY` | Push: Yes | — | Private VAPID key kept server-only |
| `VAPID_SUBJECT` | Push: Yes | — | Contact URI (`mailto:...`) for Web Push services |

## LLM Quotas & Commentary Tiers

Real free-tier limits vs Krikbuzz lane caps (~12% safety margin):

| Lane | Provider & Model | Console Limit | Configured Cap |
| --- | --- | --- | --- |
| `gemini-lite` | Google `gemini-3.5-flash-lite` | 15 RPM, 500 RPD, 250K TPM | 12 RPM, 440 RPD |
| `groq-20b` | Groq `openai/gpt-oss-20b` | 10 RPM, 100 RPD, 8K TPM, 200K TPD | 8 RPM, 85 RPD |
| `groq-120b` | Groq `openai/gpt-oss-120b` | 10 RPM, 100 RPD, 8K TPM, 200K TPD | 8 RPM, 85 RPD |

- **Per-purpose lane order & shares**: `moderation` defaults to `groq-20b,gemini-lite,groq-120b` (`250/day`, using `groq-20b` first for ~0.4 s chat response while leaving `groq-120b` free for `ask`), `ask` defaults to `groq-120b,gemini-lite,groq-20b` (`150/day`), `summary` defaults to `groq-20b,gemini-lite` (`40/day`), and `commentary` defaults to `gemini-lite,groq-20b` (`150/day`, `40/hour`), all persisted in Postgres (`llm_usage`) so restarts and multiple instances cannot overspend. Low-priority tasks (`commentary`, `summary`) never take a lane's last 30% per-minute headroom.
- **Latency observability**: `LlmRouter` keeps a rolling window of the last 50 `moderation` LLM calls and publishes `{ count, p50Ms, p95Ms, lastLane }` at `llm.latency.moderation` in `GET /api/status`.
- **When a share is exhausted**: `LlmRouter` never throws and returns `{ ok: false, reason: 'budget' | 'capacity' }`. Commentary drops seamlessly to the AI-written phrasebook (`bank`), Ask skips phrasing past 60% daily usage and answers via deterministic rules/templates, and moderation continues enforcing Layer 1 rules (failing open as `rules_only` for pure ASCII and holding non-Latin text with `503 MODERATION_UNAVAILABLE`).
## AI commentary, honestly

Every ball delivery gets one grounded commentary line from a three-tier pipeline that respects real free-tier quotas (~700 total LLM calls/day across Gemini and Groq):

1. **Live LLM (`'llm'`)**: Runs only when `LLM_ENABLED=true`, someone is watching the match (live WebSocket or recent HTTP read), and daily/hourly shares permit. Under default `COMMENTARY_MODE=moments`, live LLM runs only on **wickets** and **sixes** (plus fours/no-balls while `>=50%` of the hourly cap remains).
2. **AI-written phrasebook (`'bank'`)**: An offline AI-generated, audit-and-human-reviewed phrasebook (`server/src/commentary/bank.generated.json`) across 19 delivery categories. Every line contains **zero digits, zero scores, and zero unverified details**—only placeholders filled from PostgreSQL ball fields in code (`{batter}`, `{bowler}`, `{over}` for normal balls; `{dismissed}`, `{bowler}`, `{over}` for wickets, where `{dismissed}` is always a player name and `{batter}` is disallowed because run-outs can dismiss the non-striker). Each placeholder appears at most once per line.
3. **Deterministic templates (`'template'`)**: Hand-written baseline fallback if a bank category is unavailable.

Both `'llm'` and `'bank'` lines show the `"AI"` (`AI-written commentary`) pill in the UI; hand-written `'template'` lines show no pill.

### Grounding rules (`BANNED_DETAIL` & validators)

Live commentary and committed phrasebook lines share one strict validator rejecting unverified fielding positions, shot directions, delivery types, venue conditions, and claim words:
- **Banned detail words** (whole-word, hyphen-normalized): `cover`, `covers`, `point`, `midwicket`, `mid-wicket`, `mid off`, `mid on`, `square leg`, `fine leg`, `third man`, `long on`, `long off`, `deep`, `slip`, `slips`, `gully`, `silly`, `yorker`, `bouncer`, `googly`, `doosra`, `spin`, `spinner`, `pace`, `swing`, `seam`, `full toss`, `free hit`, `crowd`, `stadium`, `pitch`, `weather`, `rain`, `floodlights`, `rope`, `ropes`, `boundary`, `stands`, `keeper`, `gloves`, `umpire`, `signals`.
- **Category exceptions**: `"boundary"` and `"stands"` are allowed only in `four` and `six`; `"keeper"` and `"gloves"` only in `bye`; `"umpire"` and `"signals"` only in `wide`, `wide_runs`, `noball`, and `noball_runs`.

### `LLM_ENABLED` and Demo Commentary Boost

- **Local vs production quotas**: Keep `LLM_ENABLED=false` in local `.env` because local dev and production share the same provider API keys while their `llm_usage` tables live in separate Postgres databases. Diagnostic scripts (`llmcheck`, `modcheck`, `commentcheck`, `askcheck`, `bank:generate`) refuse to call real providers unless explicitly passed `--real` (which forces `LLM_ENABLED=true` in-process and records usage deltas in `llm_usage`).
- **Demo Boost**: During a live walkthrough, admins can temporarily activate `COMMENTARY_MODE='all'` on `demo` and lift the hourly cap (daily share & per-lane RPD caps still apply) via Postgres-backed endpoints or helper script:
  - `POST /api/admin/commentary-boost` (`{ "minutes": 1..20 }`) — admin JWT required
  - `DELETE /api/admin/commentary-boost` — clears boost early
  - `BASE_URL=http://localhost:3000 ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/boost.mjs 10`
  - Inspect current LLM and boost status at `GET /api/status` (`llm.enabled`, `llm.lanes`, `llm.purposes`, `boost: { active, until }`).

## Root Scripts

- `npm run build`: installs & builds `server/` and `client/` (`client/` builds into `server/public/`)
- `npm start`: runs the compiled server (`node server/dist/index.js`)
- `npm run dev:server`: runs the backend with `tsx watch`
- `npm run dev:client`: runs the Vite dev server on `:5173` proxying `/api` and `/ws` to `:3000`
- `npm test`: runs the server and client Vitest suites sequentially
- `npm run loadtest`: runs `scripts/loadtest.mjs`
- `npm run llmcheck -- --real`: verifies every configured LLM lane (`gemini-lite`, `groq-20b`, `groq-120b`) and logs usage delta
- `npm run modcheck -- --real "<text>"`: runs the real 2-layer moderation pipeline and prints trace details
- `npm run commentcheck -- --real`: tests 3-tier Commentary v2 across 12 crafted ball scenarios with per-lane reasons
- `npm run askcheck -- --real "<question>"`: runs Ask-the-match against the live DB + real LLM lanes
- `npm run bank:generate -- --real`: generates/resumes `server/src/commentary/bank.generated.json` via real LLMs (max 25 calls, >=7s apart)
- `npm run bank:audit`: offline audit/migration of `bank.generated.json` against placeholder, `BANNED_DETAIL`, and grammar rules
- `npm run bank:remove -- "<line>"`: permanently blacklists a line in `bank.removed.json` and removes it from `bank.generated.json`
- `npm run bank:review`: prints and validates every phrasebook category in `bank.generated.json`
- `npm run vapid`: generates a fresh `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` pair for Web Push wicket alerts

## API Reference

All `/api/*` responses include `Cache-Control: no-store`. Errors use `{ "error": { "code": "...", "message": "...", "details"?: ... } }`.

| Method & Path | Auth | Request / Query | Example Response |
| --- | --- | --- | --- |
| `GET /api/health` | Public | — | `200 { "status": "ok" }` |
| `GET /api/status` | Public | — | `200 { "status": "ok", "instanceId", "instanceCount", "uptimeSeconds", "redis": "disabled"\|"connected"\|"down", "leader", "wsConnections", "rooms", "llm": { ... }, "boost": { ... } }` |
| `POST /api/admin/commentary-boost` | Admin | `{ "minutes": 10 }` | `200 { "boost": { "active": true, "until": "..." } }` |
| `DELETE /api/admin/commentary-boost` | Admin | — | `200 { "boost": { "active": false, "until": null } }` |
| `POST /api/auth/signup` | Public | `{ "email", "password", "name" }` | `201 { "token": "...", "user": { "id", "email", "name", "role": "fan" } }` |
| `POST /api/auth/login` | Public | `{ "email", "password" }` | `200 { "token": "...", "user": { "id", "email", "name", "role" } }` |
| `GET /api/auth/me` | Bearer | — | `200 { "user": { "id", "email", "name", "role" } }` |
| `GET /api/matches` | Public | — | `200 { "matches": [{ "id": "demo", "status": "live", "score": { ... } }] }` |
| `GET /api/matches/:id` | Public | — | `200 { "match": { ... }, "state": { "innings1": ..., "innings2": ... } }` |
| `GET /api/matches/:id/state` | Public | — | `200 { "match", "gameNo", "battingFirst", "battingSecond", "state", "recentBalls", "gameBalls", "latestSeq" }` |
| `GET /api/matches/:id/balls` | Public | `?since=0&limit=1000` | `200 { "balls": [...], "latestSeq": 42, "oldestSeq": 1, "hasMore": false }` |
| `POST /api/matches/:id/simulate` | Admin | `{ "action": "tick" \| "start" \| "stop" \| "reset" }` | `200 { "ok": true, "action": "tick", "latestSeq": 43 }` |
| `POST /api/matches/:id/predictions` | Bearer | `{ "innings": 1\|2, "over": 2, "bucket": "0-5"\|"6-10"\|"11+" }` | `201 { "prediction": { "id", "matchId", "gameNo", "innings", "over", "bucket", "status": "pending", "points": 0 } }` |
| `GET /api/matches/:id/predictions/open` | Optional | — | `200 { "open": { "gameNo", "innings", "over" }, "myPrediction": null }` |
| `GET /api/matches/:id/predictions/mine` | Bearer | `?limit=20` | `200 { "predictions": [...] }` |
| `GET /api/matches/:id/leaderboard` | Optional | `?limit=20` | `200 { "leaderboard": [{ "rank", "userId", "name", "points", "score", "predictions", "correct" }], "me": null, "updatedAt" }` |
| `POST /api/matches/:id/chat` | Bearer | `{ "text": "Great shot!" }` | `201 { "message": { "id", "matchId", "userId", "name", "text", "createdAt" } }` |
| `GET /api/matches/:id/chat` | Public | `?since=0&limit=50` | `200 { "messages": [...], "latestId": 42 }` |
| `POST /api/matches/:id/ask` | Optional | `{ "question": "Who is the top scorer?" }` | `200 { "answer": "...", "intent": "top_scorer", "grounded": true, "refused": false, "basedOn": "Game 1 ball data (4.2 overs)" }` |
| `GET /api/matches/:id/ask/suggestions` | Public | — | `200 { "suggestions": ["What is the current score?", ...] }` |
| `GET /api/matches/:id/summaries` | Public | `?gameNo=1` | `200 { "summaries": [{ "matchId", "gameNo", "innings", "headline", "highlights": [...], "source": "template"\|"llm" }] }` |
| `GET /api/push/config` | Public | — | `200 { "enabled": true\|false, "publicKey": "..." \| null }` |
| `POST /api/push/subscribe` | Optional | `{ "matchId": "demo", "subscription": { "endpoint", "keys": { "p256dh", "auth" } } }` | `201 { "ok": true }` (10/min per IP) |
| `DELETE /api/push/subscribe` | Public | `{ "endpoint": "https://..." }` | `200 { "ok": true }` |
| `POST /api/push/test` | Public | `{ "endpoint": "https://..." }` | `200 { "ok": true }` (20s endpoint cooldown, 10/min per IP) |

Each `BallDto` in `/state`, `/balls`, and live WebSocket `ball` messages includes `commentary` (`string | null`) and `commentarySource` (`"template" | "llm" | "bank" | null`).

## Chat Rate Limits & Moderation

- **Rate limits (per user ID, never by IP)**: `5` accepted messages per `10 s` and `15` total attempts per `10 s`. Exceeding either returns `429 RATE_LIMITED` with a `Retry-After` header (seconds) and `details.retryAfterMs`. Blocked (`422`) messages release the 5-message acceptance slot.
- **Moderation layers**:
  1. **Layer 1 (Rules)**: Unicode NFKC/NFC, Devanagari nukta/ZWJ/anusvara normalization, leetspeak/separator/consonant-skeleton normalization, English/Hinglish/Devanagari/Gujarati word-boundary rules, directed-insult proximity checks (Latin + Devanagari + mixed), threats, self-harm, and spam links/phones—while allowing normal cricket banter (`"killer yorker"`, `"smashed it"`). Blocks return `422 MESSAGE_BLOCKED` with `details.category` and write a 60-char excerpt to `moderation_log`.
  2. **Layer 2 (LLM)**: If rules pass and text has `>= 2` words or non-Latin letters, checks via the multilingual LLM prompt inside a 2.5 s split budget across configured lanes (`groq-20b`, `gemini-lite`, `groq-120b`) with a 10-minute (2000-entry) LRU verdict cache. During a total LLM outage or daily share exhaustion, pure Latin/ASCII messages fail open (`rules_only`), while non-Latin messages are held with `503 MODERATION_UNAVAILABLE`.

## Predictions & Scoring

Fans predict total runs (including extras) for an upcoming over before it starts:

| Bucket | Runs in Over | Exact Match | Adjacent Bucket | Far Bucket |
| --- | --- | --- | --- | --- |
| `0-5` | 0 to 5 | +10 pts | +3 pts (`6-10`) | 0 pts (`11+`) |
| `6-10` | 6 to 10 | +10 pts | +3 pts (`0-5` or `11+`) | — |
| `11+` | 11 or more | +10 pts | +3 pts (`6-10`) | 0 pts (`0-5`) |

- **Lock rule**: An over is open only before its first ball is inserted (`409 OVER_LOCKED` once play in that over begins, `409 NO_OPEN_OVER` between games). Each fan may submit at most one prediction per `(match, gameNo, innings, over)` (`409 ALREADY_PREDICTED`).
- **Scoring & expiry**: Scoring runs atomically in the simulator transaction when the 6th legal ball completes the over (or when an innings ends mid-over). Unbowled future overs when an innings or game ends are marked `expired`.

## WebSocket protocol

URL: `ws(s)://<host>/ws?matchId=<id>&since=<seq>` (`since` optional). Access is anonymous and read-only; no cookies or auth tokens are read during upgrade, so cross-site WebSocket hijacking cannot expose private data or mutate state.

Only `type: "ball"` messages contain a `seq` field so clients scanning for `seq` never misread control frames.

| type | fields | when |
| --- | --- | --- |
| `hello` | `matchId`, `gameNo`, `latestSeq`, `serverTime`, `instanceId` | first message after connect |
| `ball` | Day 1 `BallDto` + `emittedAt` (server ms epoch) | every ball: replayed and live |
| `caught_up` | `latestSeq` | after replay is flushed; from now on only live balls |
| `reset` | `latestSeq` | client sent `since > latestSeq`: client must refetch `/state` |
| `gap` | `fromSeq`, `toSeq` | balls between `since` and oldest stored ball were pruned |
| `hb` | `t` | every 15 s heartbeat |
| `over_scored` | `matchId`, `gameNo`, `innings`, `over`, `runs`, `bucket` | after an over finishes and predictions are scored |
| `leaderboard` | `matchId`, `top`, `updatedAt` | top-10 cumulative leaderboard after an over is scored |
| `chat` | `id`, `matchId`, `userId`, `name`, `text`, `createdAt` | when a fan chat message is posted and approved |
| `commentary` | `matchId`, `ballSeq`, `text`, `source` | when commentary for a committed ball finishes (`source`: `template` \| `llm`) |
| `innings_summary` | `matchId`, `gameNo`, `innings`, `headline`, `highlights`, `source` | when an innings finishes (template immediately, then `llm` if upgraded) |

Client -> server supports `{"type":"ping"}` (server responds `{"type":"pong","t":...}`); any other input is ignored.

Reconnect algorithm:
1. Fetch `GET /api/matches/:id/state` (8s timeout) to load `gameBalls` and `lastSeq`.
2. Open `/ws?matchId=:id&since=<lastSeq>` and discard duplicate balls with `seq <= lastSeq`.
3. On `reset` or `gap` (or any live ball with `seq > lastSeq + 1`), refetch `/state` and reconnect.
4. On disconnect, wait with full-jitter exponential backoff (`random(0, min(15000, 500 * 2^attempt))`), resetting attempts after 10s connected.
5. Close and reconnect if the 35s silence watchdog fires without any ball or `hb` frame.
6. Reconnect immediately when `visibilitychange` returns to `visible` or the browser fires `online`.

## How to run the load test

Start the server (`npm run build && npm start`) and run:

```bash
BASE_URL=http://localhost:3000 CLIENTS=50 DURATION=60 node scripts/loadtest.mjs --check-latency
```

Omit `--check-latency` when testing against a remote host whose clock is not synchronized with your machine.

## Running two instances

Set these environment variables across all server instances sharing one PostgreSQL database and one Redis instance:

```bash
REDIS_URL=redis://<host>:<port>   # or rediss:// for TLS
INSTANCE_COUNT=2
```

Each instance gets a unique `INSTANCE_ID` (`RENDER_INSTANCE_ID` if present, otherwise a boot UUID), divides its per-minute provider buckets and `ASK_LLM_DAILY_MAX` by `INSTANCE_COUNT`, emits `X-Instance-Id` on every HTTP response, and exposes cluster state at `GET /api/status`:

```bash
curl -s https://<your-host>/api/status
```

Verify live multi-instance fan-out, gap healing, cross-node chat, reconnect replay, and HTTP load-balancer distribution:

```bash
BASE_URL=https://<your-host> CLIENTS=60 DURATION=60 node scripts/cluster-check.mjs
```

## Judge access

Demo admin: seeded automatically on boot from `ADMIN_EMAIL` and `ADMIN_PASSWORD` environment variables (default local `.env.example`: `admin@krikbuzz.local`; never hardcode production credentials in git). Live match id: `demo`.

## PWA Offline Checklist

- Build (`npm run build`) generates `server/public/sw.js` with `BUILD_ID`, precached shell/manifest/icons/assets, and serves `/sw.js` (`Cache-Control: no-cache`) and `/manifest.webmanifest` (`application/manifest+json`).
- Load a live match once online, then switch Chrome DevTools -> **Network -> Offline**: reloading navigates to the cached app shell, renders the match list and Scorecard tab cleanly from cached `/state` (`x-sw-cache: hit`, `x-sw-cached-at`), and displays the `"Offline: showing the scorecard saved at HH:MM..."` banner until connectivity returns.
- Re-enabling **No throttling** automatically refetches `/state`, clears the offline banner, and resumes live WebSocket updates; new SW builds surface `"New version available: Update"`.

## Voice Ask-the-match Notes

- Uses the browser's native Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) for `en-IN` / `hi-IN` dictation and `speechSynthesis` for optional `"Read answers aloud"` playback (remembered in `localStorage`).
- **Browser support & privacy**: works in Chrome and Edge on desktop/Android (and Safari where supported); Firefox and unsupported browsers hide the mic button and show a short browser-support note. Audio is processed strictly by the browser's speech service (`"Your browser's speech service converts your voice to text; Krikbuzz only receives the text."`); zero audio bytes ever hit our server.

## Web Push Wicket Alerts Setup

- Generate VAPID keys once with `npm run vapid` and set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` (`mailto:...`). If any key is unset, `/api/push/config` returns `{ enabled: false, publicKey: null }` and the UI hides the alert control.
- **Cooldown & caps**: `pushWicket` queues wicket balls asynchronously, enforcing a `30 s` cooldown and `40` alerts/day cap per subscription (`push_subscriptions`), chunking sends in batches of `25` with automatic deletion on `404`/`410` or `5` consecutive errors; `/api/push/test` has a `20 s` endpoint cooldown and `/subscribe` + `/test` are limited to `10/min` per IP.
- **iOS note**: Safari on iOS requires installing the PWA first (`Share -> Add to Home Screen`) before `PushManager` / `Notification` alerts can be enabled.

## Run-Rate Worm Chart

- Appears at the top of the **Scorecard** tab (`WormChart.tsx` + pure `wormSeries(state)`): plots cumulative runs at each over (`0..oversLimit`) with solid lines + circle markers for innings 1, dashed lines + square markers for innings 2, dotted target line during chases, labelled `W` wicket markers, a screen-reader `role="img"` summary (`aria-labelledby`), and a collapsible `<details>Show data table</details>` view with zero animation (`prefers-reduced-motion`).

## Seq and Replay Design

Every ball gets a monotonically increasing `seq` allocated from `matches.last_seq` inside the same database transaction that inserts the ball. `seq` is never reset or reused across game rollovers or old-game pruning. Clients track the highest `seq` they have seen and pass `since=<seq>` on `/ws` or `/api/matches/:id/balls` after any disconnect to receive every missed ball in exact commit order. `oldestSeq` and WebSocket `gap`/`reset` frames tell clients when history was pruned or reset so they can fall back to `/state`.
