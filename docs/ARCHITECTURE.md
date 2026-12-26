# Krikbuzz Live — Architecture

## Data model

Three tables store all state:
- `users`: accounts with lowercase-unique email, native `bcrypt` password hash, and `role` (`'fan'` or `'admin'`).
- `matches`: match metadata (`id`, teams, `status`, `overs_limit`), simulator flags (`is_simulated`, `sim_running`), `current_game_no`, and the monotonic `last_seq` counter.
- `balls`: append-only delivery log keyed by `(match_id, seq)` with `game_no`, `innings`, `over_no`, `delivery`, batter/bowler names, run breakdown, wicket details, and running innings totals (`inn_runs`, `inn_wickets`, `inn_legal`). Database `CHECK` constraints enforce cricket consistency at the storage layer.

## Why seq comes from a counter on the matches row

Each match maintains `last_seq` directly on its `matches` row and increments it with `UPDATE matches SET last_seq = last_seq + 1 ... RETURNING last_seq` inside the same transaction that locks the match row (`SELECT ... FOR UPDATE`). Unlike PostgreSQL `SERIAL` sequences (which can have gaps on rollbacks or jump out of commit order under concurrency) or `MAX(seq) + 1` (which breaks when old games are pruned), a row-locked counter guarantees strictly gapless, monotonic per-match sequence numbers that are never reused even after old balls are deleted.

## Why the simulator derives state from the DB every tick

The simulator keeps zero match state in Node.js memory. Every tick reads the current game's balls from PostgreSQL, runs `computeMatchState()` and crease reconstruction to determine whose turn it is to bat/bowl and what over/delivery comes next, and writes the next ball in one transaction. This means a server restart, a rolling redeploy, a follower taking over from a crashed leader, or an admin `POST /simulate` hitting a different instance all produce seamless, consistent cricket.

## Leader election with advisory locks

Multiple instances can boot against the same database, but only one should run the periodic simulator loop. `LeaderElector` opens a dedicated `pg.Client` (outside the shared pool, because advisory locks are session-scoped) and calls `pg_try_advisory_lock(727001)`. Only the holder ticks every `SIM_INTERVAL_MS`. Followers poll every 5 seconds; if the leader crashes or its connection drops, PostgreSQL automatically releases the session lock and a follower takes over.

## Scoring rules

`domain/ball.ts` and `domain/score.ts` implement pure single-pass scoring:
- Legal deliveries are normal deliveries, `bye`, and `legbye`; `wide` and `noball` do not advance the over (`6` legal balls = `1` over).
- Batter `ballsFaced` counts every delivery except `wide`.
- Bowler runs conceded include `runsBat` plus `wide` and `noball` extras, never `bye` or `legbye`.
- Bowler wickets exclude `runout`.
- An innings ends at `10` wickets (`all_out`), `oversLimit * 6` legal balls (`overs_done`), or in innings 2 when `runs >= target` (`target_reached`). Supplying any ball after an innings ends throws an error.

## Realtime fan-out

The WebSocket hub (`server/src/ws/hub.ts`) subscribes solely to the in-process `ballBus` (so Day 4 Redis pub/sub messages can feed into the exact same bus). When a ball commits, the hub serializes `{ ...dto, emittedAt }` to JSON **once**, appends it to the match's in-memory `RingBuffer`, and writes that single string to every `LIVE` socket in the match room with zero database queries. `perMessageDeflate` is disabled so fan-out never burns per-socket zlib CPU, and any slow socket whose `bufferedAmount` exceeds 1 MB is terminated so it cannot stall healthy fans.

## Reconnect without gaps or duplicates

Every connecting socket follows a strict 6-step handshake:
1. Enter the match room in `JOINING` state with an empty per-socket queue **before** reading the database—this subscribe-before-replay ordering closes the race window where a live ball commits while history is being fetched.
2. Read the fresh match row and send `hello`.
3. If `since > latestSeq`, send `reset`; otherwise fetch `since + 1..` via `getBallsSince` (served from RAM if contiguous in the ring buffer, or from PostgreSQL otherwise), emitting `gap` first if pruned history was skipped, and track `lastSent`.
4. Any live balls arriving on `ballBus` while `JOINING` are appended to the socket's bounded queue (capped at 1000).
5. In one synchronous block (no `await`), flush queued balls with `seq > lastSent`, send `caught_up`, and switch the socket to `LIVE`.
6. Abort cleanly and remove the socket if it closes at any point during replay.

## Why the client reuses the server's scoring code

Vite aliases `@domain` directly to `server/src/domain` (`types.ts`, `ball.ts`, `score.ts`), which has zero Node or `pg` imports. Sending raw `BallDto` deliveries over WebSocket and recomputing `computeMatchState` locally means only ~400 bytes move per ball instead of the entire batting/bowling scorecard, and guarantees the client scoreboard, extras, fall of wickets, and result banner can never disagree with the server.

## What breaks first at 100,000 fans

1. **One Node process writing the same bytes to 100k sockets (balls & chat storms)**: a viral wicket causes a chat burst with the same `O(N)` fan-out write amplification as ball ticks. Across `N` nodes connected over Redis pub/sub, **Redis carries only 1 tiny ~400-byte envelope per ball (and 1 per chat/room event) to each of the `N` nodes—`O(nodes)` Redis load, not `O(fans)`**. Each node serializes the socket payload once and fans out only to its own local sockets (`perMessageDeflate: false`, per-user chat limits).
2. **Reconnect thundering herd**: after a brief network blip or server restart, thousands of clients reconnect simultaneously; the server absorbs replay bursts from the per-node in-memory `RingBuffer` instead of hitting PostgreSQL, while clients spread reconnects using full-jitter exponential backoff.
3. **LLM rate limits**: AI commentary generation runs asynchronously only on the simulator leader and skips cold matches; shared Redis warm markers (`krik:v1:warm:<matchId>`) let leader nodes know when viewers are watching on follower nodes.

## Scaling out with Redis pub/sub: one path into the hub

`ClusterFacade` (`server/src/cluster/cluster.ts`) is the **single path** into the WebSocket hub:
1. Application code (`advanceMatch`, chat routes, commentary, summaries) calls `cluster.publishBall(dto)` or `cluster.publishRoom(matchId, msg)` after Postgres commit.
2. `ClusterFacade` delivers to **this node's local handlers immediately** (zero Redis RTT for same-instance fans, and uninterrupted local delivery during Redis outages), and concurrently publishes a versioned JSON envelope `{ v: 1, origin, kind, matchId, payload }` onto Redis channel `krik:v1:events` (when `REDIS_URL` is configured).
3. Receiving nodes ignore envelopes whose `origin === own instanceId` and pass remote events into the same hub ingestion handler (`onBall` / `onRoom`). The hub does not subscribe to legacy in-process `EventEmitter`s directly.

## Why Postgres heals what Redis can lose (at-most-once delivery)

Redis pub/sub is strictly **at-most-once** and provides no replay or cross-connection ordering guarantees across disconnects or packet drops. PostgreSQL remains the source of truth because every ball row is **committed to `balls` BEFORE publishing**:
- `MatchHealer` (`server/src/ws/healer.ts`) serializes ingestion per `matchId`.
- If `seq <= lastSeq`, the duplicate is dropped silently.
- If `seq > lastSeq + 1`, the healer detects a hole and queries PostgreSQL for `lastSeq + 1 .. seq - 1` (retrying 3 times at 500 ms, falling back to `clearAndRefill`), emitting every ball in exact monotonic order.
- Every `CLUSTER_RECONCILE_MS` (default `5000`)—and immediately on every Redis subscriber reconnect—each node polls `SELECT id, last_seq FROM matches WHERE status = 'live'` so even a lost **last** ball heals automatically without waiting for the next delivery.

## Cluster failure-behaviour table

| Failure scenario | Behaviour & recovery |
| --- | --- |
| **Redis down** | Same-instance WebSocket viewers continue uninterrupted; Redis `publish` (`enableOfflineQueue: false`) fails fast without blocking callers; cross-instance fan-out pauses, limiters fall back per-instance in memory, warm checks fall back locally, and the healer reconciles missed balls automatically on reconnect. |
| **Pub/sub message lost** | Detected immediately on the next ball (`seq > lastSeq + 1`) or by the `CLUSTER_RECONCILE_MS` reconciler, and healed from committed PostgreSQL rows. |
| **Duplicate delivery** | Dropped silently at both `MatchHealer` (`seq <= lastSeq`) and per-socket (`seq <= client.lastSent`). |
| **Simulator leader dies** | PostgreSQL drops the session-scoped `pg_try_advisory_lock(727001)`, a follower acquires it within 5 seconds, and the new leader's ring + tick derive seamlessly from the database. |
| **Postgres down** | Existing WebSocket connections keep receiving already-ingested ring/replay data, while new simulated balls cannot commit until Postgres returns. |
| **Instance restart** | Clients reconnect with full-jitter backoff passing `since=<lastSeq>` to **any** healthy instance and receive gap-free replay from that node's `RingBuffer` or Postgres. |

## Who runs what

- **Simulator leader (advisory lock `727001`)**: advances simulated matches, runs over prediction scoring, and runs post-commit ball commentary + innings summary upgrades (keeping `COMMENTARY_LLM_DAILY_MAX` and `SUMMARY_LLM_DAILY_MAX` un-divided).
- **Every instance**: serves HTTP REST routes and WebSocket rooms, maintains its own in-memory ball `RingBuffer`, invalidates its 1 s leaderboard cache on remote `over_scored` / `leaderboard` events, divides RPM and `ASK_LLM_DAILY_MAX` by `INSTANCE_COUNT`, shares chat/Ask sliding-window limits in Redis via atomic `EVAL` Lua scripts (using `redis.call('TIME')`), and shares warm state via `krik:v1:warm:<matchId>`. Login brute-force rate limiting remains per-instance in memory because failed-login slowdown is low-risk and tolerant of slight multi-node slack.

## Predictions: locking and scoring

`POST /api/matches/:id/predictions` runs inside a PostgreSQL transaction that acquires `SELECT ... FROM matches WHERE id = $1 FOR SHARE`. The simulator's `advanceMatch()` acquires `SELECT ... FROM matches WHERE id = $1 FOR UPDATE`. Because `FOR SHARE` and `FOR UPDATE` conflict on the same match row, a prediction request either commits **before** the simulator inserts the first ball of that over, or blocks until the ball transaction commits and then sees the started over and rejects with `409 OVER_LOCKED`. There is no race window between checking openness and inserting.

Over scoring executes inside the **same** transaction as the ball `INSERT` whenever a ball is the 6th legal delivery of an over or ends an innings. Only `status = 'pending'` rows are updated (`WHERE ... AND status = 'pending'`), making scoring strictly idempotent even if invoked twice. Unbowled future overs are marked `status = 'expired'` when an innings or game finishes, and `roomBus` publishes `over_scored` and `leaderboard` only **after** commit.

## Why the database enforces one prediction per over

`002_predictions.sql` defines `CONSTRAINT predictions_one_per_over UNIQUE (user_id, match_id, game_no, innings, over_no)`. Even if a client double-taps or fires 10 concurrent `POST` requests before any row commits, PostgreSQL rejects duplicates with SQLSTATE `23505`, which the API maps cleanly to `409 ALREADY_PREDICTED`.

## Leaderboard caching

Each match's top-100 cumulative leaderboard is cached in memory in `predictions/repo.ts` for 1 second (`LEADERBOARD_TTL_MS = 1000`), and invalidated immediately right after an over is scored. Under high fan traffic, opening the Leaderboard tab produces roughly one SQL query per second instead of scanning `predictions` for every visitor, while still showing fresh ranks right after each over finishes.

## Client auth token storage

JWT tokens are persisted in `localStorage` (`client/src/auth/storage.ts`) and sent as `Authorization: Bearer <token>` headers rather than cookies. This keeps WebSocket upgrades cookie-free (preventing CSRF/CSWSH) and stays safe against XSS because React escapes all rendered text and Helmet enforces `script-src 'self'` with inline scripts forbidden.

## Chat pipeline order and why

`POST /api/matches/:id/chat` executes in a fixed order:
1. `requireAuth` (identifies `user_id` so limits are per-user, never per-IP across shared mobile carrier NATs).
2. Text validation & sanitization (trim, NFC, strip control/zero-width chars, `1..280` code points).
3. `attemptLimiter.tryReserve(userId)` (15 attempts / 10 s — protects the LLM quota from abusive spam floods).
4. `messageLimiter.tryReserve(userId)` (5 accepted messages / 10 s — synchronous reservation avoids race bursts).
5. `moderation.moderate(cleanText)`: if blocked, we call `msgReserve.release()` so a rejected message does not eat the user's 5-message acceptance budget, log a 60-char excerpt to `moderation_log`, and return `422`.
6. Persist in `chat_messages` (pruning beyond 2000 messages per match every 100th insert) and broadcast via `roomBus`.

## Moderation: rules first, LLM second, fail-open vs hold policy

Layer 1 runs deterministic Unicode normalization (NFKC for Latin, NFC + nukta/ZWJ/variation-selector stripping + chandrabindu/anusvara normalization for Devanagari, consonant-skeleton tokens for strong Hinglish variants, and Gujarati starter tokens) with zero network calls. Known profanity, slurs, threats, harassment, and spam are blocked immediately before ever touching an LLM.

Layer 2 runs when rules pass and either the message has at least 2 words or contains non-Latin letters. The multilingual system prompt treats English, Hindi, Gujarati, Marathi, Tamil, Telugu, Bengali, Punjabi, and romanised Hinglish equally, wrapping untrusted user text inside `<<<MESSAGE ... MESSAGE>>>` delimiters, with 60 s normalized caching. Within the 2.5 s moderation deadline, the router splits budget across providers (up to 1.5 s for primary, remaining ~1 s for fallback) so both `gemini` and `groq` are tried on timeout.

During a total LLM outage, pure Latin/ASCII messages **fail open** with `moderation = 'rules_only'` (because Layer 1 rules already cover English and Hinglish well), whereas messages containing non-Latin letters are **held** with `503 MODERATION_UNAVAILABLE` and not stored (because static rules cover non-Latin scripts less completely, preventing unmoderated script bypasses during an outage). Failures log a throttled warning at most once per 30 s per reason.

## LLM provider layer: order, token buckets, circuit breaker

`LlmRouter` (`server/src/llm/router.ts`) serves moderation, commentary, Ask, and innings summaries:
- **Per-purpose order**: `LLM_ORDER_MODERATION` (`groq-20b,gemini-lite,groq-120b`), `LLM_ORDER_COMMENTARY` (`gemini-lite,groq-20b`), `LLM_ORDER_ASK` (`groq-120b,gemini-lite,groq-20b`), `LLM_ORDER_SUMMARY` (`groq-20b,gemini-lite`), automatically skipping any lane without an API key.
- **Moderation latency priority**: `moderation` puts `groq-20b` first because Groq answers in ~0.4 s vs 1–2 s on Gemini, keeping HTTP `POST /chat` snappy while leaving `groq-120b` free for `ask` (`groq-20b` otherwise serves only as a commentary fallback and light summary lane).
- **Model configuration**: `GROQ_MODEL=openai/gpt-oss-20b`, `GROQ_120B_MODEL=openai/gpt-oss-120b` (with `reasoning_effort: "low"` and `max_tokens >= 256` so reasoning tokens never starve JSON output), and `GEMINI_MODEL=gemini-3.5-flash-lite`.
- **Token buckets**: continuous RPM buckets (`GEMINI_RPM=12`, `GROQ_RPM=8`, `GROQ_120B_RPM=8`, scaled by `INSTANCE_COUNT`) prevent exceeding free-tier quotas.
- **Circuit breaker**: 3 consecutive failures or any HTTP `429` opens a provider's breaker for 30 s (or `Retry-After` if longer), shifting traffic immediately to the fallback provider.
- **Concurrency cap**: bounds in-flight requests per purpose (moderation max 4) so slow upstream calls cannot exhaust sockets.

## Grounded AI: how we stop invented stats

Ask-the-match (`server/src/ask/`), ball commentary (`server/src/commentary/`), and innings summaries (`server/src/summary/`) never treat an LLM as a source of cricket truth:
1. **Closed intents & DB facts**: Ask maps user questions into a fixed 21-intent catalogue via a deterministic English/Hinglish/Hindi rule matcher first, falling back to an LLM classifier that outputs only JSON `{intent, params}`. Player names are fuzzy-resolved against the real squad roster, and SQL/scoring functions compute exact typed `Facts` plus `allowedNumbers` and `allowedNames` sets.
2. **LLM only classifies or rephrases**: The model receives only precomputed facts JSON inside prompt delimiters (`<<<QUESTION ... QUESTION>>>` for Ask) declared as untrusted data. Prompt-injection text cannot alter any intent param into an uncomputed number or stat.
3. **Code validators gate every output**: `validateCommentary`, `validateAnswer`, and `validateSummary` inspect every digit/number token, spelled-out run word, roster player name, claim phrase (e.g. `century`, `milestone`, `win`), URL, email, UUID, and wicket wording. Anything ungrounded is rejected before persistence or display.
4. **Deterministic template fallback**: Every single ball outcome, Ask intent, and innings highlight has a verified pure TypeScript template computed first. Any LLM outage, timeout, malformed JSON, or validation rejection silently falls back to the grounded template.

## Why commentary never blocks the feed

`advanceMatch()` commits the ball row, emits immediately on `ballBus` (with `commentary: null`), and then calls `onBallCommitted` fire-and-forget **without awaiting**. Live WebSocket fans receive the ball score within milliseconds regardless of LLM latency. Commentary generation runs asynchronously on a bounded queue (`COMMENTARY_QUEUE_MAX = 8`, `COMMENTARY_CONCURRENCY = 2`), skips cold matches with zero active viewers/reads, persists idempotently via `WHERE commentary IS NULL`, and pushes a separate `commentary` `roomBus` frame while updating the in-memory `RingBuffer` so reconnect replays include the finished line.

## LLM lanes, shares, and persistence design

Free-tier provider quotas total roughly 700 calls/day across Gemini (`15 RPM / 500 RPD`) and Groq (`10 RPM / 100 RPD` per `gpt-oss` model), and providers reset daily windows asynchronously rather than strictly at UTC midnight. To prevent quota exhaustion:
- **Lanes (`provider + model`)**: `gemini-lite` (`12 RPM / 440 RPD`), `groq-20b` (`8 RPM / 85 RPD`), and `groq-120b` (`8 RPM / 85 RPD`) apply a ~12% safety margin. Each instance divides its in-memory RPM buckets by `INSTANCE_COUNT`.
- **Daily shares & hourly commentary cap**: `moderation` (`250`, lane order `groq-20b,gemini-lite,groq-120b` so live chat keeps ~0.4 s latency without competing with Ask's `groq-120b` preference), `ask` (`150`), `summary` (`40`), and `commentary` (`150/day`, `40/hour`) prevent any single background feature from starving interactive moderation or Q&A. Low-priority tasks (`commentary`, `summary`) cannot consume a lane's final 30% per-minute bucket headroom.
- **Moderation latency tracking**: `LlmRouter` keeps a rolling 50-call window `(ms, lane, outcome)` of `moderation` LLM attempts and exposes `{ count, p50Ms, p95Ms, lastLane }` under `llm.latency.moderation` in `GET /api/status`.
- **Persistent usage mirror (`llm_usage`)**: every attempt reaching a provider increments `llm_usage(day, lane, purpose)` via `INSERT ... ON CONFLICT DO UPDATE`. The router loads today's counts at boot and syncs every 60 s so restarts and multi-instance deployments respect shared daily caps (failing gracefully back to memory counters if DB writes fail).
- **Provider authority on 429**: HTTP `429` responses with `Retry-After > 10 min` mark that lane `exhausted` until the reset time; short backoffs trigger the 30 s circuit breaker. Every failure reason (`budget`, `capacity`, `timeout`, `http_<status>`, `parse`, `validation`, `circuit_open`) is tracked in `llmStats()` and exposed cleanly (without keys) via `GET /api/status`.

## Why commentary uses an AI-written phrasebook

Calling a live LLM on ~34,560 simulated balls/day would blow past free-tier limits in minutes. Commentary v2 splits into three deterministic-fallback tiers:
1. **Live moments (`'llm'`)**: only warm matches spend live LLM commentary on high-impact events (always wickets and sixes; fours and no-balls only while `>=50%` of the hourly cap remains, controlled by `COMMENTARY_MODE`, or temporarily all balls during an admin `/api/admin/commentary-boost` window), guarded by `validateCommentary`, `BANNED_DETAIL` checks, and an 8-line recent-opening repetition filter.
2. **AI-written phrasebook (`'bank'`)**: offline generation (`npm run bank:generate -- --real`) curates 20+ lively commentator phrasings per outcome across 19 categories into `bank.generated.json`. Non-wicket lines allow `{batter}`, `{bowler}`, and `{over}` only; wicket lines allow `{dismissed}`, `{bowler}`, and `{over}` only (forbidding `{batter}` because a run-out can dismiss the non-striker, and requiring `{dismissed}` as a player name rather than a replacement for the word `"out"`). Each placeholder may appear at most once per line.
3. **Deterministic template (`'template'`)**: instant hand-written baseline if a bank category is missing or fails runtime checks.

## Why the phrasebook cannot invent stats

Phrasebook lines in `bank.generated.json` contain zero digits, zero scores, zero statistics, zero real cricketer/team names, and zero banned fielding/delivery/venue detail words (`BANNED_DETAIL`, except category-specific terms like `"boundary"`/`"stands"` for fours/sixes, `"keeper"`/`"gloves"` for byes, and `"umpire"`/`"signals"` for wides/no-balls). `npm run bank:audit` and our offline unit test suite validate every committed line with `validateBankLine` and verify safe rendering against synthetic names so no placeholder leak, duplicate actor name, or broken grammar can ship. At runtime, code deterministically selects a non-repeating index and slots only the PostgreSQL ball row's verified `batter`, `bowler`, `playerOut`, and `over.delivery`.

## Quota accounting across environments

Free-tier Gemini and Groq quotas apply per provider API key, whereas `llm_usage` rows live in each environment's own PostgreSQL database. A local developer server with `LLM_ENABLED=true` and `SIM_AUTOSTART=true` would silently consume production's shared ~700 daily calls while recording them only in the local database. Therefore `.env.example` sets `LLM_ENABLED=false` locally (degrading cleanly to rules-only ASCII moderation, phrasebook commentary, rule/template Ask, and template summaries), and all diagnostic scripts require an explicit `--real` flag that enables `LLM_ENABLED=true` in-process and persists usage deltas to PostgreSQL when `DATABASE_URL` is configured. For live demos, `POST /api/admin/commentary-boost` stores a shared Postgres expiry timestamp (`commentary_boost`) so all server instances temporarily switch `'demo'` to `'all'` mode and lift the hourly cap while still honoring `COMMENTARY_LLM_DAILY_MAX` and per-lane daily limits.

## Service worker strategy and what is never cached

`server/public/sw.js` is built by `scripts/build-sw.mjs` from `client/sw/sw.template.js` + pure routing rules (`client/sw/routing.js`):
- **Never intercepted**: non-`GET` methods, `/ws`, `/api/auth/*`, `/api/admin/*`, `/api/push/*`, any request carrying an `Authorization` header, and cross-origin requests.
- **Strategies**: navigations (`mode === 'navigate'`) use network-first (`3 s` timeout) falling back to cached `index.html`; `/assets/*`, icons, and `/manifest.webmanifest` use cache-first; `/sw.js` and volatile API endpoints (`/api/matches/:id/balls`, `/chat`, `/ask`, `/predictions`, `/api/status`, `/api/health`) are strictly `network-only` and never written to Cache Storage.
- **Runtime scorecard cache**: `GET /api/matches`, `/api/matches/:id/state`, `/api/matches/:id/summaries`, and `/api/matches/:id/leaderboard` use network-first (`4 s` timeout), storing at most 30 entries stamped with `x-sw-cached-at`; offline fallback responses inject `x-sw-cache: hit` so the client UI shows the stale banner and refreshes automatically when connectivity returns.

## Push: why only the inserting instance sends, cooldowns

Wicket notifications are triggered inside `registerOnBallCommitted` in `server/src/index.ts`, which executes exclusively on the single leader instance whose PostgreSQL transaction actually committed `wicket = true` (never on peer instances receiving the ball via Redis pub/sub). Because `pushWicket(dto)` queues asynchronously with its own bounded queue and chunks of 25 via `Promise.allSettled`, push provider latency never blocks `advanceMatch()` or WebSocket broadcast. Each subscription enforces a `30 s` cooldown and `40/day` UTC cap directly in PostgreSQL (`push_subscriptions`), and `/api/push/test` adds a `20 s` cooldown alongside `10/min` IP rate limits. HTTP `404`/`410` responses prune stale endpoints immediately, and `5` consecutive errors auto-delete dead endpoints.

## Voice: client-side only

Voice Ask-the-match runs 100% inside the browser: `SpeechRecognition` / `webkitSpeechRecognition` streams interim dictation locally into the Ask input, submits the resulting plain text through the exact same grounded `POST /api/matches/:id/ask` pipeline as typed questions, and optionally reads validated text answers via `speechSynthesis`. Zero audio blobs or streams ever leave the browser for Krikbuzz servers.
