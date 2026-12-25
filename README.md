# Krikbuzz Live

Real-time cricket match centre (Day 4A of 5): PostgreSQL persistence, JWT authentication & role-based access, deterministic cricket scoring engine, leader-elected live ball simulator, native WebSocket hub with gap-free replay, over predictions & leaderboard, moderated fan chat, grounded AI ball commentary, innings summaries, Ask-the-match, and a mobile-first React 18 web client.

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
| `GROQ_MODEL` | No | `openai/gpt-oss-20b` | Default fast Groq model (`console.groq.com/docs/models`) |
| `GEMINI_MODEL` | No | `gemini-3.5-flash-lite` | Default fast Gemini model (`ai.google.dev/gemini-api/docs/models`) |
| `GROQ_RPM` | No | `25` | Token-bucket cap for Groq (leaves headroom under 30 RPM free tier for Day 4) |
| `GEMINI_RPM` | No | `10` | Token-bucket cap for Gemini (conservative for 5–15 RPM free tier) |
| `LLM_ORDER_MODERATION` | No | `gemini,groq` | Provider priority for chat moderation (`high` priority) |
| `LLM_ORDER_COMMENTARY` | No | `groq,gemini` | Provider priority for live ball commentary (`low` priority) |
| `LLM_ORDER_ASK` | No | `groq,gemini` | Provider priority for Ask-the-match (`high` priority) |
| `LLM_ORDER_SUMMARY` | No | `gemini,groq` | Provider priority for innings summaries (`low` priority) |
| `COMMENTARY_LLM_DAILY_MAX` | No | `5000` | Daily UTC cap on LLM ball commentary calls |
| `ASK_LLM_DAILY_MAX` | No | `1500` | Daily UTC cap on LLM Ask calls |
| `SUMMARY_LLM_DAILY_MAX` | No | `300` | Daily UTC cap on LLM innings summary calls |
| `COMMENTARY_WARM_SECONDS` | No | `120` | Seconds a match stays warm after an HTTP read without WebSockets |
| `COMMENTARY_QUEUE_MAX` | No | `8` | Max queued/active commentary LLM tasks before template fallback |
| `COMMENTARY_CONCURRENCY` | No | `2` | Max concurrent commentary LLM requests |

## Root Scripts

- `npm run build`: installs & builds `server/` and `client/` (`client/` builds into `server/public/`)
- `npm start`: runs the compiled server (`node server/dist/index.js`)
- `npm run dev:server`: runs the backend with `tsx watch`
- `npm run dev:client`: runs the Vite dev server on `:5173` proxying `/api` and `/ws` to `:3000`
- `npm test`: runs the server and client Vitest suites sequentially
- `npm run loadtest`: runs `scripts/loadtest.mjs`
- `npm run llmcheck`: sends a minimal JSON check to each configured LLM provider and prints `OK`/`FAIL`
- `npm run modcheck -- "<text>"`: runs the real 2-layer moderation pipeline and prints trace details
- `npm run commentcheck`: tests real LLM commentary + validator across 12 crafted ball scenarios
- `npm run askcheck -- "<question>"`: runs Ask-the-match against the live DB + real LLM providers

## API Reference

All `/api/*` responses include `Cache-Control: no-store`. Errors use `{ "error": { "code": "...", "message": "...", "details"?: ... } }`.

| Method & Path | Auth | Request / Query | Example Response |
| --- | --- | --- | --- |
| `GET /api/health` | Public | — | `200 { "status": "ok" }` |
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

Each `BallDto` in `/state`, `/balls`, and live WebSocket `ball` messages includes `commentary` (`string | null`) and `commentarySource` (`"template" | "llm" | null`).

## Chat Rate Limits & Moderation

- **Rate limits (per user ID, never by IP)**: `5` accepted messages per `10 s` and `15` total attempts per `10 s`. Exceeding either returns `429 RATE_LIMITED` with a `Retry-After` header (seconds) and `details.retryAfterMs`. Blocked (`422`) messages release the 5-message acceptance slot.
- **Moderation layers**:
  1. **Layer 1 (Rules)**: Unicode NFKC/NFC, Devanagari nukta/ZWJ/anusvara normalization, leetspeak/separator/consonant-skeleton normalization, English/Hinglish/Devanagari/Gujarati word-boundary rules, directed-insult proximity checks (Latin + Devanagari + mixed), threats, self-harm, and spam links/phones—while allowing normal cricket banter (`"killer yorker"`, `"smashed it"`). Blocks return `422 MESSAGE_BLOCKED` with `details.category` and write a 60-char excerpt to `moderation_log`.
  2. **Layer 2 (LLM)**: If rules pass and text has `>= 2` words or non-Latin letters, checks via the multilingual LLM prompt inside a 2.5 s split budget across providers (`gemini` then `groq`) with a 60 s verdict cache. During a total LLM outage, pure Latin/ASCII messages fail open (`rules_only`), while non-Latin messages are held with `503 MODERATION_UNAVAILABLE`.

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
| `hello` | `matchId`, `gameNo`, `latestSeq`, `serverTime` | first message after connect |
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

## Judge access

Demo admin: <<fill in before submission>>

## Seq and Replay Design

Every ball gets a monotonically increasing `seq` allocated from `matches.last_seq` inside the same database transaction that inserts the ball. `seq` is never reset or reused across game rollovers or old-game pruning. Clients track the highest `seq` they have seen and pass `since=<seq>` on `/ws` or `/api/matches/:id/balls` after any disconnect to receive every missed ball in exact commit order. `oldestSeq` and WebSocket `gap`/`reset` frames tell clients when history was pruned or reset so they can fall back to `/state`.
