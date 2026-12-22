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

1. **One Node process writing the same bytes to 100k sockets**: we serialize each ball once, disable per-message compression, and send the exact same string to every socket; on Day 4, fan-out shards across multiple Node instances connected via Redis pub/sub.
2. **Reconnect thundering herd**: after a brief network blip or server restart, thousands of clients reconnect simultaneously; the server absorbs replay bursts from the in-memory `RingBuffer` instead of hitting PostgreSQL, while clients spread reconnects using full-jitter exponential backoff.
3. **LLM rate limits (Day 4)**: AI commentary generation cannot sit on the critical delivery path or match the fan-out rate; it must be decoupled with queues, strict timeouts, and deterministic template fallbacks so balls still stream even when the LLM throttles.

## Predictions: locking and scoring

`POST /api/matches/:id/predictions` runs inside a PostgreSQL transaction that acquires `SELECT ... FROM matches WHERE id = $1 FOR SHARE`. The simulator's `advanceMatch()` acquires `SELECT ... FROM matches WHERE id = $1 FOR UPDATE`. Because `FOR SHARE` and `FOR UPDATE` conflict on the same match row, a prediction request either commits **before** the simulator inserts the first ball of that over, or blocks until the ball transaction commits and then sees the started over and rejects with `409 OVER_LOCKED`. There is no race window between checking openness and inserting.

Over scoring executes inside the **same** transaction as the ball `INSERT` whenever a ball is the 6th legal delivery of an over or ends an innings. Only `status = 'pending'` rows are updated (`WHERE ... AND status = 'pending'`), making scoring strictly idempotent even if invoked twice. Unbowled future overs are marked `status = 'expired'` when an innings or game finishes, and `roomBus` publishes `over_scored` and `leaderboard` only **after** commit.

## Why the database enforces one prediction per over

`002_predictions.sql` defines `CONSTRAINT predictions_one_per_over UNIQUE (user_id, match_id, game_no, innings, over_no)`. Even if a client double-taps or fires 10 concurrent `POST` requests before any row commits, PostgreSQL rejects duplicates with SQLSTATE `23505`, which the API maps cleanly to `409 ALREADY_PREDICTED`.

## Leaderboard caching

Each match's top-100 cumulative leaderboard is cached in memory in `predictions/repo.ts` for 1 second (`LEADERBOARD_TTL_MS = 1000`), and invalidated immediately right after an over is scored. Under high fan traffic, opening the Leaderboard tab produces roughly one SQL query per second instead of scanning `predictions` for every visitor, while still showing fresh ranks right after each over finishes.

## Client auth token storage

JWT tokens are persisted in `localStorage` (`client/src/auth/storage.ts`) and sent as `Authorization: Bearer <token>` headers rather than cookies. This keeps WebSocket upgrades cookie-free (preventing CSRF/CSWSH) and stays safe against XSS because React escapes all rendered text and Helmet enforces `script-src 'self'` with inline scripts forbidden.
