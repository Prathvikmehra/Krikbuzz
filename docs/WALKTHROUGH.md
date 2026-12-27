# Krikbuzz Live — Interview & Walkthrough Guide

Prepared for the live technical walkthrough: spoken answers you can deliver naturally, exact file/symbol pointers when asked *"show me in code"*, tough follow-up Q&As, and an honest numbers cheat sheet verified directly against the codebase (see [`ARCHITECTURE.md`](../ARCHITECTURE.md) for the full data model, flows, and trade-offs).

---

## 1. Realtime Architecture & Gap-Free Reconnect

### Spoken Answer (~200 words)

"Every ball starts inside PostgreSQL. When the leader instance ticks, it locks the match row with `SELECT ... FOR UPDATE`, increments `matches.last_seq`, and inserts the delivery and updated running totals into `balls` in one atomic transaction. Because `last_seq` lives on the match row rather than a `SERIAL` column, rolled-back transactions never create holes and pruning old games never reuses sequence numbers.

Only **after** the transaction commits does `advanceMatch` call `cluster.publishBall(dto)`. That facade delivers the ball immediately to our own process's WebSocket hub and concurrently publishes a small JSON envelope to Redis channel `krik:v1:events`. Every peer instance receives it, ignores its own `origin`, and passes it to `MatchHealer`, which ingests balls serially per match.

To guarantee zero gaps or duplicates on connect or reconnect, `startHub` follows a strict 6-step handshake. First, before querying any history, the socket enters the match room in `JOINING` state with an empty queue so no live ball commits behind its back. Second, it sends `hello`. Third, if the client passed `?since=<seq>`, `MatchHistoryStore.getBallsSince` replays missed deliveries from our in-memory `RingBuffer` (or PostgreSQL if older), emitting `gap` or `reset` if needed. Fourth and fifth, in one synchronous block with no `await`, we flush queued live deliveries with `seq > lastSent`, send `caught_up`, and switch the socket to `LIVE`."

### Show Me in Code

- Atomic `last_seq` increment, scoring, and post-commit emit: `commitBallAndScore` in [`server/src/sim/advance.ts`](../server/src/sim/advance.ts)
- PostgreSQL advisory lock `pg_try_advisory_lock(727001)` and leader polling: `LeaderElector` in [`server/src/sim/leader.ts`](../server/src/sim/leader.ts)
- Single pub/sub entry point and self-echo filter: `ClusterFacade` in [`server/src/cluster/cluster.ts`](../server/src/cluster/cluster.ts) & `RedisTransport` (`CLUSTER_CHANNEL = 'krik:v1:events'`, `enableOfflineQueue: false`) in [`server/src/cluster/redisTransport.ts`](../server/src/cluster/redisTransport.ts)
- 6-step `JOINING` → `LIVE` handshake, `perMessageDeflate: false`, 1 MB backpressure disconnect, 15 s heartbeat: `startHub` in [`server/src/ws/hub.ts`](../server/src/ws/hub.ts)
- In-memory reconnect ring & Postgres fallback: `RingBuffer` in [`server/src/ws/ring.ts`](../server/src/ws/ring.ts) & `MatchHistoryStore.getBallsSince` in [`server/src/ws/history.ts`](../server/src/ws/history.ts)
- Hole healing (`seq > lastSeq + 1`) & periodic/reconnect reconciler: `MatchHealer` in [`server/src/ws/healer.ts`](../server/src/ws/healer.ts)

---

## 2. Chat Moderation, Rate Limiting & Multi-Layer Defence

### Spoken Answer (~195 words)

"Fan chat rate-limits by authenticated `userId`, never by IP address, because thousands of cricket fans on mobile networks share carrier-grade NAT IPs. We enforce two sliding windows back-to-back: `15` attempts per `10` seconds to stop spam bots from burning LLM quota, and `5` accepted messages per `10` seconds to keep chat readable. In multi-instance deployments, `RedisSlidingWindowLimiter` runs an atomic Lua `EVAL` script using `redis.call('TIME')` so two servers behind a load balancer still agree on the exact count, falling back safely to in-memory windows if Redis goes down.

Moderation runs in two ordered layers inside `ModerationService`. Layer 1 runs synchronously with zero network calls: it normalizes Unicode NFKC/NFC, strips zero-width characters and Devanagari nuktas, maps leetspeak and consonant skeletons, and tests word-boundary blocklists across English, Hinglish, Devanagari, and Gujarati while explicitly allowing cricket idioms like 'killer yorker'.

Only if rules pass—and the message has at least two words or non-Latin characters—does Layer 2 call our LLM router with a 2.5-second split budget and a 10-minute normalized LRU cache. If moderation blocks a message, we refund the 5-message acceptance slot immediately (`reserve.release()`). If all LLMs time out, pure ASCII text fails open as `rules_only`, whereas non-Latin messages are held with HTTP `503` because our static rules cover non-Latin scripts less thoroughly."

### Show me in Code

- Endpoint order (`requireAuth` → `sanitizeChatText` → `attemptLimiter` → `messageLimiter` → `ModerationService.moderate` → `release()` on block) + `Server-Timing`: `createChatRouter` in [`server/src/chat/routes.ts`](../server/src/chat/routes.ts)
- Atomic Lua `SLIDING_WINDOW_LUA`: `RedisSlidingWindowLimiter` in [`server/src/ratelimit/redisLimiter.ts`](../server/src/ratelimit/redisLimiter.ts)
- Two-layer pipeline, 10-minute 2000-entry cache, fail-open ASCII vs `503` non-Latin policy: `ModerationService` & `MODERATION_SYSTEM_PROMPT` in [`server/src/moderation/service.ts`](../server/src/moderation/service.ts)
- Script-aware normalization & blocklist: [`server/src/moderation/normalize.ts`](../server/src/moderation/normalize.ts) & [`server/src/moderation/blocklist.ts`](../server/src/moderation/blocklist.ts)
- Chat moderation latency metrics (`count`, `p50Ms`, `p95Ms`, `lastLane`) exposed at `GET /api/status`: `LlmRouter` in [`server/src/llm/router.ts`](../server/src/llm/router.ts) & `ChatLatencyTracker` in [`server/src/chat/latency.ts`](../server/src/chat/latency.ts)

---

## 3. Grounded AI: Why Ask, Commentary & Summaries Cannot Invent Stats

### Spoken Answer (~205 words)

"Every AI feature starts from a strict invariant: **PostgreSQL and our TypeScript scoring engine compute all facts; the LLM never computes stats and is never trusted unvalidated.**

In Ask-the-match (`AskService`), questions are mapped into a closed catalogue of 33 intents by deterministic multilingual rules first (`matchQuestionByRules`), and only unknown phrasings call a JSON classifier LLM. Player names are fuzzy-matched against the match roster, SQL and `computeMatchState` compute exact typed `Facts` plus explicit `allowedNumbers` and `allowedNames` sets, and a verified TypeScript template renders the answer. For eligible multi-fact intents, an LLM may rephrase the facts only when Ask's daily budget share is below 60% (`match_status` never uses LLM phrasing). Every candidate passes `validateAnswer`, which checks every number, spelled-out run word, player name, and banned judgment word (`ahead`, `on track`, `dominating`)—and silently falls back to the template on any violation.

Commentary uses three tiers under tight free-tier quotas (~700 calls/day total): live LLM (`'llm'`) fires asynchronously post-commit (`onBallCommitted`) only on warm matches and high-impact moments (wickets, sixes, plus budget-gated fours/no-balls) without ever delaying the ball feed; everything else uses our offline-audited 19-category AI phrasebook (`'bank'`) where placeholders (`{batter}`, `{dismissed}`, `{bowler}`, `{over}`) are filled purely by code, or deterministic templates (`'template'`). Both `'llm'` and `'bank'` share `validateCommentary` and `BANNED_DETAIL_TERMS`."

### Show Me in Code

- Ask orchestrator, closed intent set (`33` entries), `ASK_PHRASE_SHARE_CUTOFF = 0.6`, and template-only `match_status`: `AskService` in [`server/src/ask/service.ts`](../server/src/ask/service.ts) & [`server/src/ask/types.ts`](../server/src/ask/types.ts)
- Grounded facts computation & validation gates: `buildFactsForIntent` in [`server/src/ask/facts.ts`](../server/src/ask/facts.ts) & `validateAnswer` in [`server/src/ask/validate.ts`](../server/src/ask/validate.ts)
- Three-tier non-blocking commentary & 8-line opening repetition guard: `CommentaryService` & `firstThreeWordsKey` in [`server/src/commentary/service.ts`](../server/src/commentary/service.ts)
- Phrasebook loader, categories, & shared detail/claim grounding rules: `bankCommentary` in [`server/src/commentary/bank.ts`](../server/src/commentary/bank.ts), `BANK_CATEGORIES` (`19`) in [`server/src/commentary/categories.ts`](../server/src/commentary/categories.ts), and `BANNED_DETAIL_TERMS` in [`server/src/commentary/bankValidate.ts`](../server/src/commentary/bankValidate.ts)
- Lane router, 30% RPM low-priority reservation, `llm_usage` persistence: `LlmRouter` in [`server/src/llm/router.ts`](../server/src/llm/router.ts)

---

## 4. Tough Follow-Up Q&As (8 Questions)

1. **What if a fan clicks Predict at the exact millisecond the over's first ball is bowled?**
   `POST /api/matches/:id/predictions` runs in a transaction that locks the match row with `SELECT ... FROM matches WHERE id = $1 FOR SHARE` (`server/src/predictions/repo.ts`), while `advanceMatch()` locks it with `FOR UPDATE`. Those two PostgreSQL row locks mutually exclude each other: either the prediction commits cleanly **before** the ball, or the ball wins first and the prediction sees the new ball and fails with `409 OVER_LOCKED`. Double-taps are separately prevented by `UNIQUE (user_id, match_id, game_no, innings, over_no)` returning `409 ALREADY_PREDICTED`.

2. **Why does the demo match use `last_seq` instead of `BIGSERIAL` on `balls`, and what happens if old games are pruned?**
   `BIGSERIAL` increments outside transactions (leaving sequence gaps on rollbacks) and isn't scoped cleanly per `match_id`. Storing `last_seq` directly on `matches` and bumping it inside `FOR UPDATE` guarantees strictly contiguous numbers per match. Pruning deletes rows where `game_no <= current_game_no - RETAIN_GAMES` (keeping 5 games), never touching `last_seq`. Reconnecting clients whose `since` falls below `MIN(seq)` receive a `gap` frame (or `reset` if `since > latestSeq`) and refetch `/state`.

3. **How do you prevent two instances from running two overlapping cricket simulators?**
   `LeaderElector` (`server/src/sim/leader.ts`) opens a dedicated `pg.Client` outside the pool—crucial because PostgreSQL advisory locks are session-scoped—and polls `pg_try_advisory_lock(727001)` every 5 seconds. Only the session holding that lock runs `advanceMatch()` ticks and `runDemoWatchdogStep`. If the leader crashes or drops its TCP connection, Postgres automatically releases the lock and a standby instance takes over seamlessly within ~5 seconds because zero match state lives in Node memory.

4. **Wait—if Redis pub/sub is at-most-once, what happens if Redis restarts right when the final ball of an innings is bowled?**
   First, every ball is committed to PostgreSQL **before** publishing. When a subsequent ball arrives (`seq > lastSeq + 1`), `MatchHealer` queries Postgres for `lastSeq + 1 .. seq - 1` (retrying 3 times at 500 ms). Second, if no next ball arrives—like the final ball of a game or pause—two mechanisms heal it: `RedisTransport` triggers `onReconnect` callbacks immediately when the subscriber socket reconnects, and each node runs a periodic reconciler query (`SELECT id, last_seq FROM matches WHERE status='live'`) every `CLUSTER_RECONCILE_MS` (5000 ms healthy, tightened to `<= 1000 ms` when `INSTANCE_COUNT > 1` and Redis is down/disabled).

5. **Why keep `perMessageDeflate: false` on WebSockets, and what stops one slow mobile user from backing up memory?**
   Compressing tiny ~400-byte JSON frames across thousands of concurrent WebSockets wastes massive CPU on per-socket zlib state during broadcast spikes. Instead, `startHub` serializes the ball string **once** per match room and writes that exact string to every `LIVE` socket. Slow consumers whose `ws.bufferedAmount > 1_048_576` (1 MB) are terminated immediately so they cannot bloat heap, and mobile clients auto-reconnect with `?since=<lastSeq>` to replay missed balls. Dead/half-open mobile sockets are reaped by our 15-second ping/pong heartbeat check.

6. **How did you keep Ask-the-match safe from prompt injection and hallucinations?**
   The user question never hits SQL or scoring directly, and is wrapped inside `<<<QUESTION ... QUESTION>>>` delimiters marked untrusted data. If rules don't recognize it, the LLM outputs **only** a strict Zod-validated `{ intent, params }` JSON enum against the 33-intent schema. All math happens in deterministic TypeScript/Postgres, and `validateAnswer` rejects any rephrased text containing invented digits, wrong spelled-out run words, non-involved squad names, URLs, banned claims (`century`, `milestone`), or subjective judgment words (`ahead`, `on track`, `dominating`), silently falling back to the template string.

7. **How can your AI stay within ~700 free-tier LLM calls/day on a 24/7 live demo match (~34,560 balls/day)?**
   First, `LlmRouter` persists per-lane (`gemini-lite`, `groq-20b`, `groq-120b`) and per-purpose usage in PostgreSQL `llm_usage` with ~12% safety margins (`440`, `85`, `85` RPD) and separate per-purpose daily shares plus an hourly commentary cap (`40/hr`). Second, commentary runs in `'moments'` mode only when a match is warm (active WS viewer or recent HTTP read, shared across nodes via Redis `krik:v1:warm:<matchId>`), reserving live LLM lines for wickets, sixes, and budget-gated boundaries—while everything else uses our offline-audited `bank.generated.json` phrasebook (`19` categories) at zero runtime LLM cost. Third, local `.env.example` sets `LLM_ENABLED=false` so dev runs never drain shared API keys.

8. **How does offline scorecard caching work without serving stale auth tokens or broken live chats?**
   `scripts/build-sw.mjs` generates `server/public/sw.js` with `BUILD_ID` precaching the app shell (`index.html`), manifest, icons, and hashed `/assets/*`. The service worker strictly ignores non-`GET` requests, `/ws`, `/api/auth/*`, `/api/admin/*`, `/api/push/*`, cross-origin requests, and any request with an `Authorization` header, and keeps `/balls`, `/chat`, `/ask`, and `/predictions` strictly network-only. Read-only `GET` scorecard routes (`/api/matches`, `/state`, `/summaries`, `/leaderboard`) use network-first (`4 s` timeout) into a 30-entry runtime cache, attaching `x-sw-cache: hit` and `x-sw-cached-at` only on offline fallback so the UI displays the exact timestamp banner and refreshes live as soon as the network returns.

9. **How are admin roles enforced?**
   Admin access is enforced entirely on the backend across four layers; client-side hiding (`Header.tsx` only showing `"Admin console"` when `user.role === 'admin'` and `adminRouteState` in `client/src/admin/adminLogic.ts`) is purely cosmetic and never trusts the browser. First, `requireAuth` (`server/src/auth/middleware.ts`) verifies the `Authorization: Bearer <token>` HS256 JWT via `verifyToken` (`server/src/auth/jwt.ts`) and immediately **reloads `SELECT id, email, name, role FROM users WHERE id = $1` from PostgreSQL on every single request**, so demoting or deleting a user takes effect right away even if an old token hasn't expired (`401` on missing/invalid/deleted users). Second, `requireRole('admin')` (`server/src/auth/middleware.ts`) rejects non-admin accounts with HTTP `403 FORBIDDEN`. Third, every admin route is further protected by per-admin sliding-window rate limits (`server/src/admin/routes.ts` at `60/min`, `server/src/matches/routes.ts` and `server/src/commentary/boostRoutes.ts` at `30/min`), Zod query/body validation, `Cache-Control: no-store`, and email masking (`server/src/admin/mask.ts`). Fourth, every mutating admin action and watchdog auto-resume writes a persistent entry via `recordAdminAudit` (`server/src/admin/audit.ts`) into `admin_audit` (`server/migrations/008_admin_audit.sql`).

---

## 5. Numbers Cheat Sheet (Verified in Codebase)

| Subsystem | Metric / Limit | Exact Value | Source File |
| --- | --- | --- | --- |
| **Simulator** | Default tick interval | `2500 ms` (`SIM_INTERVAL_MS`) | `server/src/config.ts` |
| **Simulator** | Default match length | `10` overs/innings (`SIM_OVERS`) | `server/src/config.ts` |
| **Simulator** | Retained games per match | `5` games (`RETAIN_GAMES`) | `server/src/config.ts` |
| **Simulator** | Leader advisory lock ID & poll | `727001`, retry every `5000 ms` | `server/src/sim/leader.ts` |
| **Simulator** | Auto-resume paused demo watchdog | `90 s` (`SIM_STOP_MAX_SECONDS`) | `server/src/config.ts` |
| **WebSocket Hub** | Ring buffer default capacity | `500` balls/match (`WS_RING_SIZE`) | `server/src/config.ts` |
| **WebSocket Hub** | Max connections | `5000` (`WS_MAX_CONNECTIONS`) | `server/src/config.ts` |
| **WebSocket Hub** | Heartbeat & silence watchdog | Server ping/hb every `15 s`; client silence timeout `35 s` | `server/src/ws/hub.ts`, `client/src/net/socket.ts` |
| **WebSocket Hub** | Backpressure & JOINING queue cap | `1 MB` bufferedAmount; `1000` queued items | `server/src/ws/hub.ts` |
| **WebSocket Hub** | Client reconnect backoff | Full jitter, `500 ms` base, `15,000 ms` cap (resets after `10 s`) | `client/src/net/backoff.ts` |
| **Cluster / Healer** | Reconciler poll interval | `5000 ms` (`1000 ms` max if multi-node & Redis down) | `server/src/config.ts`, `server/src/ws/hub.ts` |
| **Cluster / Healer** | Observed cross-instance fan-out spread | `111 ms` ball max spread (`23` seqs, `0` gaps), `10 ms` chat spread (`60/60` sockets, `postDurationMs = 632 ms`), `5x201 / 3x429` shared Redis limit across 2 Render instances | `scripts/cluster-check.mjs` |
| **Predictions** | Scoring & leaderboard cache | `10` exact / `3` adjacent / `0` far; cache `1000 ms` TTL | `server/src/domain/predictions.ts`, `server/src/predictions/repo.ts` |
| **Chat & Limiter** | Accepted messages / attempts | `5` messages per `10 s`; `15` attempts per `10 s` per user | `server/src/chat/routes.ts` |
| **Chat & Limiter** | Message storage retention | `2000` newest messages per match | `server/src/chat/repo.ts` |
| **Moderation** | Layer 2 deadline & verdict cache | `2500 ms` timeout budget; `10 min` TTL (`2000` max LRU entries) | `server/src/moderation/service.ts` |
| **LLM Quotas** | Lane RPM / RPD caps | `gemini-lite` `12/440`, `groq-20b` `8/85`, `groq-120b` `8/85` | `server/src/config.ts` |
| **LLM Quotas** | Per-purpose daily / hourly shares | Mod `250/d`, Ask `150/d`, Summary `40/d`, Comm `150/d & 40/h` | `server/src/config.ts` |
| **LLM Quotas** | Low-priority bucket reserve | `30%` RPM headroom reserved for `moderation`/`ask` | `server/src/llm/router.ts` |
| **Commentary** | Queue / concurrency / dedupe | Max `8` queued, concurrency `2`, warm `120 s`, `8`-line dedupe | `server/src/config.ts`, `server/src/commentary/service.ts` |
| **Phrasebook** | Categories & audit minimums | `19` categories; audit enforces `>= 12` lines/category (`20` target) | `server/src/commentary/categories.ts` |
| **Ask-the-match** | Closed intents & phrase cutoff | `33` intent values (`32` active + `unsupported`); `60%` daily share cutoff | `server/src/ask/types.ts`, `server/src/ask/service.ts` |
| **Service Worker** | Nav / API timeouts & runtime LRU | Nav `3 s`, API `4 s`, max `30` runtime cache entries | `client/sw/sw.template.js` |
| **Web Push** | Cooldown, daily cap, chunk size | `30 s` cooldown & `40/day` per sub; `20 s` test cooldown; chunks of `25`; auto-delete at `5` consecutive errors or `404`/`410` | `server/src/push/service.ts`, `server/src/push/repo.ts` |
