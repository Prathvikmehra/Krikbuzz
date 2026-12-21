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
