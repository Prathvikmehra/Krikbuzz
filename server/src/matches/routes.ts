/**
 * Match and ball-stream REST endpoints (/api/matches/*).
 * Serves match summaries, reconstructed scorecards, cursor-based ball replay, and admin simulator controls.
 */
import Redis from 'ioredis';
import { Router } from 'express';
import { z } from 'zod';
import { recordAdminAudit } from '../admin/audit';
import { requireAuth, requireRole } from '../auth/middleware';
import { ClusterFacade, getCluster } from '../cluster/cluster';
import { WarmTracker } from '../commentary/warm';
import { AppConfig } from '../config';
import { ballRowToInput, toBallDto } from '../domain/dto';
import { computeMatchState } from '../domain/score';
import { AppError } from '../http/errors';
import { parseWithSchema } from '../http/validate';
import { RedisSlidingWindowLimiter } from '../ratelimit/redisLimiter';
import { InMemorySlidingWindowLimiter, SlidingWindowLimiter } from '../ratelimit/slidingWindow';
import { advanceMatch } from '../sim/advance';
import { battingOrderForGame } from '../sim/squads';
import {
  findMatchById,
  getBallsForGame,
  getBallsSince,
  listAllMatches,
  MatchSummaryDto,
  resetSimulatedGame,
  setMatchSimRunning,
  toMatchDetailDto
} from './repo';

const simulateBodySchema = z.object({
  action: z.enum(['tick', 'start', 'stop', 'reset']).default('tick')
});

const DEFAULT_BALL_LIMIT = 1000;
const MAX_BALL_LIMIT = 2000;

export function createMatchesRouter(
  config: AppConfig,
  deps: {
    warmTracker?: WarmTracker;
    cluster?: ClusterFacade;
    redisClient?: Redis;
    adminLimiter?: SlidingWindowLimiter;
  } = {}
): Router {
  const router = Router();
  const adminLimiter =
    deps.adminLimiter ??
    (deps.redisClient
      ? new RedisSlidingWindowLimiter(deps.redisClient, 'admin_sim', 30, 60_000)
      : new InMemorySlidingWindowLimiter(30, 60_000));

  router.get('/', async (_req, res, next) => {
    try {
      const rows = await listAllMatches();
      const matches: MatchSummaryDto[] = [];

      for (const row of rows) {
        const item: MatchSummaryDto = {
          id: row.id,
          title: row.title,
          teamA: row.team_a,
          teamB: row.team_b,
          status: row.status,
          oversLimit: row.overs_limit,
          startsAt: row.starts_at ? new Date(row.starts_at).toISOString() : null
        };

        if (row.status === 'live') {
          const balls = await getBallsForGame(row.id, row.current_game_no);
          const order = battingOrderForGame(row.team_a, row.team_b, row.current_game_no);
          const state = computeMatchState(balls.map(ballRowToInput), {
            oversLimit: row.overs_limit,
            ...order
          });
          const activeInnings = state.innings2 ?? state.innings1;
          item.score = {
            runs: activeInnings.runs,
            wickets: activeInnings.wickets,
            legalBalls: activeInnings.legalBalls,
            overs: activeInnings.overs,
            runRate: activeInnings.runRate
          };
        }

        matches.push(item);
      }

      res.json({ matches });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const row = await findMatchById(req.params.id);
      if (!row) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${req.params.id}' not found`);
      }
      deps.warmTracker?.markHttpRead(row.id);
      const balls = await getBallsForGame(row.id, row.current_game_no);
      const order = battingOrderForGame(row.team_a, row.team_b, row.current_game_no);
      const state = computeMatchState(balls.map(ballRowToInput), {
        oversLimit: row.overs_limit,
        ...order
      });

      res.json({
        match: toMatchDetailDto(row),
        state
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/state', async (req, res, next) => {
    try {
      const row = await findMatchById(req.params.id);
      if (!row) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${req.params.id}' not found`);
      }
      deps.warmTracker?.markHttpRead(row.id);
      const balls = await getBallsForGame(row.id, row.current_game_no);
      const order = battingOrderForGame(row.team_a, row.team_b, row.current_game_no);
      const state = computeMatchState(balls.map(ballRowToInput), {
        oversLimit: row.overs_limit,
        ...order
      });
      const gameBalls = balls.map(toBallDto);
      const recentBalls = gameBalls.slice(-12);

      res.json({
        match: toMatchDetailDto(row),
        gameNo: row.current_game_no,
        battingFirst: order.battingFirst,
        battingSecond: order.battingSecond,
        state,
        recentBalls,
        gameBalls,
        latestSeq: Number(row.last_seq)
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/balls', async (req, res, next) => {
    try {
      const rawSince = req.query.since;
      const sinceStr = rawSince === undefined ? '0' : rawSince;
      if (typeof sinceStr !== 'string' || !/^\d+$/.test(sinceStr)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Query parameter "since" must be a non-negative integer');
      }
      const since = Number(sinceStr);

      let limit = DEFAULT_BALL_LIMIT;
      if (req.query.limit !== undefined) {
        const rawLimit = req.query.limit;
        if (typeof rawLimit !== 'string' || !/^[1-9]\d*$/.test(rawLimit)) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Query parameter "limit" must be a positive integer');
        }
        limit = Math.min(Number(rawLimit), MAX_BALL_LIMIT);
      }

      const row = await findMatchById(req.params.id);
      if (!row) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${req.params.id}' not found`);
      }
      deps.warmTracker?.markHttpRead(row.id);

      const { rows, hasMore, oldestSeq } = await getBallsSince(row.id, since, limit);
      res.json({
        balls: rows.map(toBallDto),
        latestSeq: Number(row.last_seq),
        oldestSeq,
        hasMore
      });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:id/simulate',
    requireAuth(config.JWT_SECRET),
    requireRole('admin'),
    async (req, res, next) => {
      try {
        const rl = await adminLimiter.tryReserve(req.user!.id);
        if (!rl.ok) {
          res.setHeader('Retry-After', String(Math.ceil(rl.retryAfterMs / 1000)));
          res.status(429).json({
            error: {
              code: 'RATE_LIMITED',
              message: 'Too many admin simulate requests. Please slow down.',
              details: { retryAfterMs: rl.retryAfterMs }
            }
          });
          return;
        }
        const matchId = String(req.params.id);
        const body = parseWithSchema(simulateBodySchema, req.body ?? {});
        const match = await findMatchById(matchId);
        if (!match) {
          throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
        }
        if (!match.is_simulated) {
          throw new AppError(400, 'NOT_SIMULATED', `Match '${matchId}' is not simulated`);
        }

        let latestSeq = Number(match.last_seq);

        switch (body.action) {
          case 'tick': {
            const dto = await advanceMatch(
              matchId,
              config.RETAIN_GAMES,
              Math.random,
              deps.cluster ?? getCluster()
            );
            latestSeq = dto.seq;
            break;
          }
          case 'start': {
            const updated = await setMatchSimRunning(matchId, true);
            latestSeq = Number(updated.last_seq);
            break;
          }
          case 'stop': {
            const updated = await setMatchSimRunning(matchId, false);
            latestSeq = Number(updated.last_seq);
            break;
          }
          case 'reset': {
            const updated = await resetSimulatedGame(matchId);
            latestSeq = Number(updated.last_seq);
            break;
          }
        }

        await recordAdminAudit({
          adminId: req.user!.id,
          adminName: req.user!.name,
          action: 'simulate',
          params: { matchId, action: body.action }
        });

        res.status(200).json({
          ok: true,
          action: body.action,
          latestSeq
        });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
