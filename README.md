# Krikbuzz Live

Real-time cricket match centre backend (Day 1 of 5): PostgreSQL persistence, JWT authentication & role-based access, deterministic cricket scoring engine, leader-elected live ball simulator, and REST API.

## Quick Start

1. Install dependencies and configure environment:
   ```bash
   cp server/.env.example server/.env
   # Fill in DATABASE_URL, TEST_DATABASE_URL, JWT_SECRET (>=32 chars), ADMIN_EMAIL, ADMIN_PASSWORD
   npm run build
   ```
2. Start the server (runs migrations, seeds `demo` + upcoming matches + admin, starts simulator):
   ```bash
   npm run dev
   ```
3. Run tests:
   ```bash
   npm test
   ```
4. Run the end-to-end smoke check against a running server:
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

## Root Scripts

- `npm run build`: installs server dependencies cleanly and compiles TypeScript (`server/dist/`)
- `npm start`: runs the compiled server (`node server/dist/index.js`)
- `npm run dev`: runs the TypeScript server with `tsx watch`
- `npm test`: runs the Vitest unit and integration test suites sequentially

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
| `GET /api/matches/:id/state` | Public | — | `200 { "match", "gameNo", "state", "recentBalls": [...], "latestSeq" }` |
| `GET /api/matches/:id/balls` | Public | `?since=0&limit=1000` | `200 { "balls": [...], "latestSeq": 42, "oldestSeq": 1, "hasMore": false }` |
| `POST /api/matches/:id/simulate` | Admin | `{ "action": "tick" \| "start" \| "stop" \| "reset" }` | `200 { "ok": true, "action": "tick", "latestSeq": 43 }` |

## Judge access

Demo admin: <<fill in before submission>>

## Seq and Replay Design

Every ball gets a monotonically increasing `seq` allocated from `matches.last_seq` inside the same database transaction that inserts the ball. `seq` is never reset or reused across game rollovers or old-game pruning. Clients track the highest `seq` they have seen and call `GET /api/matches/:id/balls?since=<seq>` after any disconnect to receive every missed ball in exact commit order. `oldestSeq` tells clients whether older history has already been pruned so they can fall back to `/state` if needed.
