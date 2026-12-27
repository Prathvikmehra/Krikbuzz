# Krikbuzz Live — Architecture

## Overview

Krikbuzz Live is a real-time cricket match centre engineered for zero-gap ball delivery across clustered Node.js and Express 5 processes backed by PostgreSQL as the single source of truth. A single leader instance elected via a session-scoped PostgreSQL advisory lock ticks a simulated 10-over match into PostgreSQL while keeping zero match state in application memory, allowing any standby node to take over seamlessly on failure. Committed deliveries, chat messages, prediction results, commentary upgrades, and innings summaries are delivered immediately to local WebSocket subscribers and fanned out across instances through a Redis pub/sub facade (`krik:v1:events`), with automatic PostgreSQL gap healing whenever Redis drops a message. Fan-facing AI features—multilingual chat moderation, grounded Ask-the-match Q&A, live moment commentary, and innings summaries—route across shared Groq and Gemini provider lanes under strict token-bucket, persistent daily-share, and deterministic validator guardrails with verified template fallbacks. The React PWA client shares the exact TypeScript cricket scoring engine (`@domain`) over a WebSocket replay stream and caches read-only scorecards offline via a hand-written Service Worker.

---

## System Architecture Diagram

```mermaid
flowchart LR
  Clients["Fans & Admin Browsers / PWA (React + Service Worker + WebSocket)"] -->|HTTPS REST| LB["Load Balancer"]
  Clients -->|WSS /ws?matchId&since| LB

  subgraph Node1["Instance 1 (Leader via pg_try_advisory_lock 727001)"]
    API1["Express 5 REST API"]
    Hub1["Native ws Hub + RingBuffer (500)"]
    Sim1["Simulator Loop (advanceMatch)"]
    API1 <--> Hub1
    Sim1 --> Hub1
  end

  subgraph Node2["Instance 2 (Follower)"]
    API2["Express 5 REST API"]
    Hub2["Native ws Hub + RingBuffer (500)"]
    API2 <--> Hub2
  end

  LB --> API1
  LB --> Hub1
  LB --> API2
  LB --> Hub2

  API1 <-->|SQL + FOR UPDATE / FOR SHARE| PG[("PostgreSQL (Truth + llm_usage + admin_audit)")]
  Sim1 -->|Commit Ball + Score Over| PG
  API2 <-->|SQL + Gap Healing + Reconcile| PG

  Hub1 <-->|"Redis Pub/Sub krik:v1:events + Lua Limits + Warm Keys"| Redis[("Redis")]
  Hub2 <-->|"Redis Pub/Sub krik:v1:events + Lua Limits + Warm Keys"| Redis

  API1 -->|"Lanes + Token Buckets + RPD"| LLM["LLM Providers (Groq + Gemini)"]
  Sim1 -->|"Async Post-Commit Moments & Summaries"| LLM
  Sim1 -->|"Web Push (VAPID Chunks of 25)"| Push["Push Services (FCM / Apple / Mozilla)"]
```

---

## Data Model

PostgreSQL schemas are managed sequentially in [`server/migrations/`](server/migrations) (`001_init.sql` through `008_admin_audit.sql`) under advisory lock `727000` in [`server/src/migrate.ts`](server/src/migrate.ts).

```mermaid
erDiagram
  users ||--o{ predictions : submits
  users ||--o{ chat_messages : posts
  users ||--o{ push_subscriptions : owns
  users ||--o{ admin_audit : performs
  matches ||--o{ balls : records
  matches ||--o{ predictions : targets
  matches ||--o{ chat_messages : hosts
  matches ||--o{ innings_summaries : summarizes
  matches ||--o| commentary_boost : boosts
  matches ||--o{ push_subscriptions : notifies

  users {
    uuid id PK
    text email UK
    text name
    text password_hash
    text role
    timestamptz created_at
  }
  matches {
    text id PK
    text title
    text team_a
    text team_b
    text status
    int overs_limit
    bool is_simulated
    bool sim_running
    timestamptz sim_paused_at
    int current_game_no
    bigint last_seq
    timestamptz starts_at
    timestamptz created_at
  }
  balls {
    text match_id PK
    bigint seq PK
    int game_no
    smallint innings
    smallint over_no
    smallint delivery
    bool legal
    text batter
    text non_striker
    text bowler
    smallint runs_bat
    text extra_type
    smallint extra_runs
    smallint total_runs
    bool wicket
    text wicket_kind
    text player_out
    int inn_runs
    smallint inn_wickets
    smallint inn_legal
    text commentary
    text commentary_source
    timestamptz created_at
  }
  predictions {
    bigserial id PK
    uuid user_id FK
    text match_id FK
    int game_no
    smallint innings
    smallint over_no
    text bucket
    text status
    smallint actual_runs
    smallint points
    timestamptz created_at
    timestamptz scored_at
  }
  chat_messages {
    bigserial id PK
    text match_id FK
    uuid user_id FK
    text user_name
    text text
    text moderation
    timestamptz created_at
  }
  moderation_log {
    bigserial id PK
    text match_id
    uuid user_id
    text layer
    text category
    text excerpt
    timestamptz created_at
  }
  innings_summaries {
    text match_id PK
    int game_no PK
    smallint innings PK
    text headline
    jsonb highlights
    jsonb facts
    text source
    timestamptz created_at
  }
  commentary_boost {
    text match_id PK
    timestamptz expires_at
    timestamptz updated_at
  }
  llm_usage {
    date day PK
    text lane PK
    text purpose PK
    int calls
    int tokens
  }
  push_subscriptions {
    bigserial id PK
    text endpoint UK
    text p256dh
    text auth
    text match_id FK
    uuid user_id FK
    text user_agent
    timestamptz created_at
    timestamptz last_sent_at
    int sent_today
    date sent_day
    int failures
  }
  admin_audit {
    bigserial id PK
    uuid admin_id FK
    text admin_name
    text action
    jsonb params
    timestamptz created_at
  }
  schema_migrations {
    text filename PK
    timestamptz applied_at
  }
```

### `users` (`001_init.sql`)
| Constraint / Index | Definition | Notes |
| --- | --- | --- |
| Primary Key | `(id)` (`UUID DEFAULT gen_random_uuid()`) | Immutable user identity |
| Unique Index | `users_email_uniq ON users (lower(email))` | Case-insensitive email uniqueness |
| Check | `role IN ('fan','admin')` | Default `'fan'` |

### `matches` (`001_init.sql`, `008_admin_audit.sql`)
| Constraint / Index | Definition | Notes |
| --- | --- | --- |
| Primary Key | `(id)` (`TEXT`) | e.g. `'demo'`, `'upcoming-1'` |
| Check | `status IN ('upcoming','live','completed')` | Lifecycle state |
| Counters & Flags | `last_seq BIGINT DEFAULT 0`, `current_game_no INT DEFAULT 1`, `sim_paused_at TIMESTAMPTZ` | Monotonic per-match `seq` never reused after game pruning |

### `balls` (`001_init.sql`, `004_ai.sql`, `005_llm_usage.sql`)
| Constraint / Index | Definition | Notes |
| --- | --- | --- |
| Primary Key | `(match_id, seq)` | Monotonic delivery stream per match |
| Foreign Key | `match_id REFERENCES matches(id) ON DELETE CASCADE` | Cleaned with parent match |
| Index | `balls_game_idx ON balls (match_id, game_no, innings, over_no)` | Fast game & over loading |
| Check | `innings IN (1,2)`, `over_no >= 1`, `delivery >= 1`, `runs_bat BETWEEN 0 AND 7` | Delivery bounds |
| Check | `extra_type IN ('wide','noball','bye','legbye')`, `wicket_kind IN ('bowled','caught','lbw','runout','stumped')` | Valid cricket outcomes |
| Check | `balls_total_ok`: `total_runs = runs_bat + extra_runs` | Exact run math |
| Check | `balls_legal_ok`: `legal = (extra_type IS NULL OR extra_type IN ('bye','legbye'))` | Wides/no-balls never advance over |
| Check | `balls_wicket_ok`: `wicket = (wicket_kind IS NOT NULL AND player_out IS NOT NULL)` | Consistent wicket state |
| Check | `commentary_source IN ('template','llm','bank')` | Updated in `005_llm_usage.sql` |

### `predictions` (`002_predictions.sql`)
| Constraint / Index | Definition | Notes |
| --- | --- | --- |
| Primary Key | `(id)` (`BIGSERIAL`) | Prediction row id |
| Unique Constraint | `predictions_one_per_over UNIQUE (user_id, match_id, game_no, innings, over_no)` | Database guarantee against race double-submits |
| Partial Indexes | `predictions_pending_idx`, `predictions_board_idx` | Fast pending over scoring & scored leaderboard scans |
| Check | `innings IN (1,2)`, `over_no >= 1`, `bucket IN ('0-5','6-10','11+')`, `status IN ('pending','scored','expired')` | Valid bucket and scoring lifecycle |

### `chat_messages` (`003_chat.sql`)
| Constraint / Index | Definition | Notes |
| --- | --- | --- |
| Primary Key | `(id)` (`BIGSERIAL`) | Cursor id for `?since=` catch-up and UI dedupe |
| Index | `chat_match_idx ON chat_messages (match_id, id DESC)` | Bounded to newest 2,000 rows per match |
| Check | `char_length(text) BETWEEN 1 AND 280`, `moderation IN ('passed','rules_only')` | Text bounds and outage fallback marker |

### `moderation_log` (`003_chat.sql`)
| Constraint / Index | Definition | Notes |
| --- | --- | --- |
| Primary Key | `(id)` (`BIGSERIAL`) | Stores 60-char blocked excerpts only |
| Check | `layer IN ('rules','llm')` | Identifying moderation layer |

### `innings_summaries` (`004_ai.sql`)
| Constraint / Index | Definition | Notes |
| --- | --- | --- |
| Primary Key | `(match_id, game_no, innings)` | One cached summary per innings per game |
| Check | `innings IN (1,2)`, `source IN ('template','llm')` | Pruned alongside old games via `RETAIN_GAMES` |

### `commentary_boost` (`006_boost.sql`)
| Constraint / Index | Definition | Notes |
| --- | --- | --- |
| Primary Key | `(match_id)` (`REFERENCES matches(id) ON DELETE CASCADE`) | Shared Postgres expiry for temporary `'all'` demo commentary |

### `llm_usage` (`005_llm_usage.sql`)
| Constraint / Index | Definition | Notes |
| --- | --- | --- |
| Primary Key | `(day, lane, purpose)` | Persists daily LLM call & token counts across restarts and instances |

### `push_subscriptions` (`007_push.sql`)
| Constraint / Index | Definition | Notes |
| --- | --- | --- |
| Primary Key | `(id)` (`BIGSERIAL`) | Web Push target record |
| Unique Constraint | `endpoint TEXT UNIQUE NOT NULL` | One subscription row per browser endpoint |
| Index | `push_subs_match_idx ON push_subscriptions (match_id)` | Used for eligible wicket notification lookup |

### `admin_audit` (`008_admin_audit.sql`)
| Constraint / Index | Definition | Notes |
| --- | --- | --- |
| Primary Key | `(id)` (`BIGSERIAL`) | Retains newest 500 admin/system actions |
| Foreign Key | `admin_id UUID NULL REFERENCES users(id) ON DELETE SET NULL` | Nullable for `'system'` watchdog entries |
| Index | `admin_audit_created_idx ON admin_audit (created_at DESC)` | Reverse-chronological admin console reads |

### `schema_migrations` (`server/src/migrate.ts`)
| Constraint / Index | Definition | Notes |
| --- | --- | --- |
| Primary Key | `(filename)` (`TEXT`) | Applied SQL filename + `applied_at TIMESTAMPTZ` |

---

## Key Flows

### 1. Ball Ingestion and Fan-Out
1. `LeaderElector` holds PostgreSQL advisory lock `727001`; every `SIM_INTERVAL_MS` (`2500 ms`), `startSimulatorLoop` advances simulated live matches via `advanceMatch` ([`server/src/sim/advance.ts`](server/src/sim/advance.ts)).
2. Inside one transaction, `advanceMatch` locks `matches` with `FOR UPDATE`, loads the current game's `balls`, computes state via `computeMatchState`, increments `matches.last_seq`, inserts the new delivery into `balls`, scores any completed over/innings predictions, and commits.
3. Only **after commit** does it call `cluster.publishBall(dto)` and fire-and-forget `onBallCommitted` hooks (live commentary, innings summary, Web Push). `ClusterFacade` delivers locally to this node's WebSocket hub immediately and publishes `{ v: 1, origin, kind: 'ball', matchId, payload }` to Redis channel `krik:v1:events`.
4. Peer nodes ignore their own `origin`, run `MatchHealer` serially per match to fill any missing `seq` gap from PostgreSQL, push one pre-serialized `{ ...dto, emittedAt }` JSON string into their `RingBuffer`, and write it to every `LIVE` socket (`perMessageDeflate: false`, disconnecting sockets whose `bufferedAmount > 1 MB`).

### 2. Reconnect Without Gaps
Every WebSocket upgrade to `/ws?matchId=<id>&since=<seq>` in [`server/src/ws/hub.ts`](server/src/ws/hub.ts) executes an exact 6-step sequence:
1. Join the match room in `JOINING` state with an empty bounded queue (max `1000` items) **before** querying history so no ball commits behind the socket's back.
2. Send `{ type: 'hello', matchId, gameNo, latestSeq, serverTime }`.
3. If `since` was provided: emit `reset` if `since > latestSeq`; otherwise call `MatchHistoryStore.getBallsSince` (served from RAM `RingBuffer` if contiguous, else PostgreSQL), emitting `gap` if pruned balls precede the oldest stored row, and tracking `lastSent`.
4. Concurrent live deliveries on `ClusterFacade` append to the socket's `JOINING` queue.
5. In one synchronous block without `await`, flush queued items with `seq > lastSent`, emit `caught_up`, and promote the socket to `LIVE`.
6. Abort cleanly if the socket closes during replay.

### 3. Prediction Locking and Scoring
- `POST /api/matches/:id/predictions` ([`server/src/predictions/repo.ts`](server/src/predictions/repo.ts)) starts a transaction with `SELECT ... FROM matches WHERE id = $1 FOR SHARE`. That row lock conflicts with `advanceMatch`'s `FOR UPDATE`, ensuring a prediction either commits **before** the over's first ball inserts or sees the started over and fails with `409 OVER_LOCKED`.
- `UNIQUE (user_id, match_id, game_no, innings, over_no)` makes duplicate submissions fail deterministically with `409 ALREADY_PREDICTED`.
- Inside `advanceMatch`'s commit transaction, completing a 6th legal ball or ending an innings runs `scoreOverPredictionsInTx` idempotently (`WHERE status = 'pending'`), awarding `10` / `3` / `0` points via `pointsFor`, marking unbowled overs `'expired'`, invalidating the 1-second leaderboard cache, and publishing `over_scored` + `leaderboard` room events after commit.

### 4. Chat Pipeline (`rate limit -> moderation -> store -> broadcast`)
In [`server/src/chat/routes.ts`](server/src/chat/routes.ts):
1. `requireAuth` validates JWT and reloads the user from PostgreSQL.
2. `sanitizeChatText` normalizes NFC, strips control/zero-width chars, and enforces `1..280` code points.
3. `attemptLimiter` (`15` tries / `10 s`) guards LLM moderation quota; `messageLimiter` (`5` accepted / `10 s`) reserves a slot synchronously via Redis Lua (`RedisSlidingWindowLimiter`) or in-memory fallback.
4. `ModerationService.moderate` runs Layer 1 rules (Unicode NFKC/NFC, nukta/ZWJ stripping, leetspeak + consonant-skeleton matching, English/Hinglish/Devanagari/Gujarati blocklists, cricket allow-context) and, when rules pass on 2+ words or non-Latin text, Layer 2 LLM (`2.5 s` budget + 10 min LRU cache). If blocked, `msgReserve.release()` refunds the 5-message slot, logs a 60-char excerpt to `moderation_log`, and returns `422 MESSAGE_BLOCKED`. Total LLM outages fail open (`'rules_only'`) for pure ASCII and return `503 MODERATION_UNAVAILABLE` for non-Latin text.
5. Accepted messages insert into `chat_messages` (pruning older than 2,000 rows per match every 100th insert), append `Server-Timing`, and broadcast via `cluster.publishRoom`.

### 5. Ask the Match (`intent -> facts -> template -> validated phrasing`)
In [`server/src/ask/service.ts`](server/src/ask/service.ts):
1. Deterministic multilingual rules (`matchQuestionByRules`) classify the question into one of 33 intents (`ASK_INTENTS`); only unrecognized phrasings call a JSON classifier LLM wrapped in `<<<QUESTION ... QUESTION>>>` untrusted delimiters.
2. `playerResolver` fuzzy-matches player names against real match squads; `buildFactsForIntent` computes exact PostgreSQL + `computeMatchState` `Facts` along with `allowedNumbers` and `allowedNames` sets.
3. A pure TypeScript template (`formatAnswerTemplate`) renders the verified answer first.
4. Eligible multi-fact intents (never `match_status`) may ask an LLM to rephrase strictly from those facts when Ask's daily share is below `60%`. `validateAnswer` rejects any phrasing containing invented numbers, wrong spelled-out run words, non-involved roster names, or `JUDGMENT_WORDS` (`ahead`, `on track`, `dominating`, etc.), falling back silently to the template.

### 6. Commentary Tiers
Post-commit in [`server/src/commentary/service.ts`](server/src/commentary/service.ts):
1. **Tier 1 (`'llm'`)**: Runs asynchronously on a bounded queue (`max 8`, `concurrency 2`) only when the match is warm (active viewers/reads tracked via Redis `krik:v1:warm:<matchId>`), only for impact moments (wickets, sixes, plus budget-gated fours/no-balls when `>=50%` hourly cap remains—or all balls during an admin `commentary_boost`), validated by `validateCommentary`, `BANNED_DETAIL_TERMS`, and an 8-line opening deduplicator.
2. **Tier 2 (`'bank'`)**: 19-category offline-audited phrasebook ([`server/src/commentary/bank.generated.json`](server/src/commentary/bank.generated.json)) with safe code-filled placeholders (`{batter}`, `{dismissed}`, `{bowler}`, `{over}`).
3. **Tier 3 (`'template'`)**: Instant deterministic TypeScript templates (`templateCommentary`) if a bank category is missing or fails checks.

---

## Trade-Offs and Decisions

| Decision | Alternative | Why | Cost |
| --- | --- | --- | --- |
| **PostgreSQL counter (`matches.last_seq`) for `seq`** | `BIGSERIAL` or `MAX(seq) + 1` | `BIGSERIAL` skips gaps on rolled-back transactions and `MAX(seq)+1` breaks when old games are pruned (`RETAIN_GAMES`); row-locked increment is strictly contiguous per match. | Serializes ball inserts on a single match row (`FOR UPDATE`). |
| **Advisory-lock leader (`pg_try_advisory_lock(727001)`)** | External cron, ZooKeeper/etcd, or in-process lock | Zero extra infrastructure and auto-releases when a crashed leader's session drops; standby promotes within ~5 s. | Brief up-to-5 s pause window if a leader crashes mid-interval. |
| **Redis at-most-once healed from PostgreSQL** | Redis Streams or Kafka | Keeps Redis stateless pub/sub simple (`enableOfflineQueue: false` fast-fail); committed Postgres `balls` + `MatchHealer` / reconciler fill any dropped message. | Cross-node viewers experience up to `1000 ms` polling lag if Redis goes down. |
| **Native `ws` instead of Socket.IO** | Socket.IO | Direct `/ws?matchId&since` contract without protocol overhead, lower memory per connection, and explicit `perMessageDeflate: false` single-stringify fan-out. | Manual 6-step `JOINING -> LIVE` queue, 15 s heartbeat, and reconnect backoff logic. |
| **Raw SQL (`pg`) instead of an ORM** | Prisma, Drizzle, TypeORM | Explicit control over `FOR UPDATE`, `FOR SHARE`, `pg_advisory_lock`, `ON CONFLICT DO UPDATE`, and migrations without query-builder magic. | Manual TypeScript row-to-DTO mapping and SQL maintenance. |
| **In-memory + Redis Lua limiters with fail-soft** | Redis-only or IP-based `express-rate-limit` | Mobile carrier NATs share IPs across thousands of fans; user-ID Lua scripts synchronize limits across nodes while failing soft to per-node memory during Redis outages. | During a Redis outage, users could send up to `N * instanceCount` requests across nodes. |
| **Moderation fail-open (ASCII) vs hold (`503` non-Latin)** | Global fail-open or global fail-closed | Layer 1 rules cover English/Hinglish strongly so ASCII fans can keep chatting during LLM outages; non-Latin scripts require Layer 2 LLM to prevent unmoderated abuse bypasses. | Non-Latin messages cannot post during a full LLM provider outage. |
| **LLM only classifies or rephrases** | Letting LLM compute stats or query DB | LLMs cannot invent scores, averages, or match winners when PostgreSQL/TypeScript compute all facts and regex/allowlist validators reject ungrounded text. | Slightly less conversational prose and rigid closed intent catalog (`33` values). |
| **Audited phrasebook instead of per-ball LLM calls** | Live LLM commentary for every delivery | Live demo generates ~34,560 balls/day while combined free-tier Gemini + Groq quotas total ~700 calls/day; 3-tier fallback reserves live LLM for moments and boosts. | Routine non-moment deliveries draw from a curated static phrasebook (~20+ lines/category). |
| **Simulated match (`is_simulated`) derived from DB** | Stateful simulator in Node memory or live third-party feed | Deriving crease/score from committed `balls` every tick means rolling restarts and leader failovers produce zero skipped or corrupt balls without paid feed dependencies. | Synthetic player/match progression rather than real-world fixtures. |

---

## Cluster Failure-Behaviour Table

| Failure scenario | Behaviour & recovery |
| --- | --- |
| **Redis down** | Same-instance WebSocket viewers continue uninterrupted; Redis `publish` (`enableOfflineQueue: false`) fails fast without blocking callers; cross-instance fan-out pauses, limiters fall back per-instance in memory, warm checks fall back locally, and the reconciler polls PostgreSQL every `<= 1000 ms` when `INSTANCE_COUNT > 1` (healing automatically on reconnect). |
| **Pub/sub message lost** | Detected immediately on the next ball (`seq > lastSeq + 1`) or by the `CLUSTER_RECONCILE_MS` reconciler, and healed from committed PostgreSQL rows. |
| **Duplicate delivery** | Dropped silently at both `MatchHealer` (`seq <= lastSeq`) and per-socket (`seq <= client.lastSent`). |
| **Simulator leader dies** | PostgreSQL drops the session-scoped `pg_try_advisory_lock(727001)`, a follower acquires it within 5 seconds, and the new leader's ring + tick derive seamlessly from the database. |
| **Postgres down** | Existing WebSocket connections keep receiving already-ingested ring/replay data, while new simulated balls and REST writes cannot commit until Postgres returns. |
| **Instance restart** | Clients reconnect with full-jitter exponential backoff (`500 ms` base, `15,000 ms` cap) passing `since=<lastSeq>` to **any** healthy instance and receive gap-free replay from that node's `RingBuffer` or Postgres. |

---

## What Breaks First at 100,000 Fans

1. **One Node process writing the same bytes to 100k sockets (balls & chat storms)**: Across `N` nodes behind Redis pub/sub, **Redis carries only 1 tiny ~400-byte envelope per ball or chat event to each node (`O(nodes)` Redis work, not `O(fans)`)**. Each node serializes the JSON payload once, fans out only to local sockets with `perMessageDeflate: false`, and terminates stalled clients above `1 MB` `bufferedAmount`.
2. **Reconnect thundering herd**: Simultaneous reconnects after a mobile drop are served from each node's 500-ball RAM `RingBuffer` (`MatchHistoryStore.getBallsSince`) instead of hitting PostgreSQL, while clients spread reconnects via full-jitter backoff and `GET /api/matches/:id/leaderboard` caches top-100 ranks for 1 second.
3. **LLM quota bursts**: Commentary runs asynchronously only on the leader for warm matches (tracked via Redis `krik:v1:warm:<matchId>`) with persistent `llm_usage` caps and 10-minute normalized moderation caching.

---

## What I Would Do Next

1. **Real match data feed**: Replace `advanceMatch`'s generator with an idempotent adapter ingesting external live ball feeds through the exact same `commitBallAndScore` + `ClusterFacade` pipeline.
2. **Partition the `balls` table**: Partition `balls` by `match_id` or date range once multi-match long-term history replaces rolling `RETAIN_GAMES` pruning.
3. **Dedicated Redis cluster**: Separate pub/sub fan-out from sliding-window rate limits/warm keys across managed Redis Sentinel/Cluster nodes.
4. **Per-room send batching**: Batch rapid chat bursts on hot rooms into micro-batches (`25–50 ms`) to cut WebSocket syscall overhead at 100k concurrent fans.
5. **Queue for LLM calls**: Move commentary, summary, and moderation bursts onto a dedicated durable job queue (`BullMQ` / Redis Streams) with backpressure metrics outside HTTP request/leader processes.

---

## Scoring, Client Sharing, PWA, Push & Voice Notes

- **Shared `@domain` scoring**: Vite aliases `@domain` directly to [`server/src/domain/`](server/src/domain/score.ts) (pure TypeScript, zero Node/`pg` imports). Transmitting ~400-byte `BallDto` frames guarantees client and server parity across innings, extras, fall-of-wickets, and chase targets ([`client/tests/scoreParity.test.ts`](client/tests/scoreParity.test.ts)).
- **PWA offline scorecard**: [`scripts/build-sw.mjs`](scripts/build-sw.mjs) injects precached assets into `server/public/sw.js` from [`client/sw/sw.template.js`](client/sw/sw.template.js) + [`client/sw/routing.js`](client/sw/routing.js). Navigates, static assets, and read-only match endpoints (`/api/matches`, `/state`, `/summaries`, `/leaderboard`) cache safely (30 runtime entries, `x-sw-cache: hit` on offline fallback), while `/ws`, `/api/auth/*`, `/api/admin/*`, `/api/push/*`, `/balls`, `/chat`, `/ask`, and `/predictions` are never cached.
- **Web Push alerts**: Triggered post-commit inside [`server/src/index.ts`](server/src/index.ts) via [`PushService`](server/src/push/service.ts) in chunks of 25 (`30 s` cooldown, `40/day` UTC cap in [`server/src/push/repo.ts`](server/src/push/repo.ts), `20 s` test alert cooldown, auto-pruning `404`/`410` or 5 failures).
- **Voice Ask**: Runs 100% client-side using Web Speech API [`recognition.ts`](client/src/voice/recognition.ts) and [`speak.ts`](client/src/voice/speak.ts); zero audio leaves the browser.
