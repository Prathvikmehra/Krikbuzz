/**
 * Public REST route GET /api/matches/:id/summaries?gameNo=<n>.
 * Returns stored innings summaries for the current and previous game (or a specific gameNo) and warms the match.
 */
import { Router } from 'express';
import { WarmMatchTracker } from '../commentary/warm';
import { AppError } from '../http/errors';
import { findMatchById } from '../matches/repo';
import { getSummariesForMatch } from './repo';

export function createSummaryRouter(deps: { warmTracker?: WarmMatchTracker } = {}): Router {
  const router = Router();

  router.get('/:id/summaries', async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const match = await findMatchById(matchId);
      if (!match) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
      }

      deps.warmTracker?.markHttpRead(matchId);

      let requestedGameNo: number | undefined;
      if (req.query.gameNo !== undefined) {
        const raw = req.query.gameNo;
        if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Query parameter "gameNo" must be a positive integer'
          );
        }
        requestedGameNo = Number(raw);
      }

      const summaries = await getSummariesForMatch(matchId, match.current_game_no, requestedGameNo);
      res.json({ summaries });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
