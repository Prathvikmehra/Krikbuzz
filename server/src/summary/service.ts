/**
 * Post-commit innings summary generator: saves an instant grounded template summary and optionally upgrades via LLM.
 * Publishes innings_summary messages on roomBus without ever blocking live delivery or storing unvalidated text.
 */
import { z } from 'zod';
import { ClusterFacade, getCluster } from '../cluster/cluster';
import { WarmMatchTracker } from '../commentary/warm';
import { ballRowToInput } from '../domain/dto';
import { computeMatchState } from '../domain/score';
import { BallDto } from '../domain/types';
import { LlmRouter } from '../llm/router';
import { logger } from '../logger';
import { findMatchById, getBallsForGame } from '../matches/repo';
import { BallCommitMeta } from '../sim/advance';
import { battingOrderForGame, getSquad } from '../sim/squads';
import { computeInningsFacts } from './facts';
import { buildHighlightCandidates, pickThree, templateHeadline } from './highlights';
import { InningsSummaryDto, insertTemplateSummary, upgradeSummaryToLlm } from './repo';
import { validateSummary } from './validate';

const llmSummarySchema = z.object({
  headline: z.string(),
  highlights: z.array(z.string()).length(3)
});

const SUMMARY_SYSTEM_PROMPT =
  'You rewrite a cricket innings headline and 3 brief highlights in a lively tone using ONLY facts present in the JSON. ' +
  'Do not add or alter any number, player name, or team name. No URLs, no unverified claims. ' +
  'Return JSON matching {"headline":"...","highlights":["...","...","..."]}. Each string must be <= 180 characters and single-line.';

export class SummaryService {
  constructor(
    private readonly router: LlmRouter,
    private readonly warm: WarmMatchTracker,
    private readonly cluster?: ClusterFacade
  ) {}

  onBallCommitted(ball: BallDto, meta?: BallCommitMeta): void {
    if (!meta?.inningsEnded) return;
    void this.generateForEndedInnings(ball.matchId, ball.gameNo, ball.innings).catch((err) => {
      logger.warn(
        { err, matchId: ball.matchId, gameNo: ball.gameNo, innings: ball.innings },
        'Failed to generate innings summary'
      );
    });
  }

  async generateForEndedInnings(
    matchId: string,
    gameNo: number,
    innings: 1 | 2
  ): Promise<InningsSummaryDto | null> {
    const match = await findMatchById(matchId);
    if (!match) return null;

    const ballRows = await getBallsForGame(matchId, gameNo);
    const ballInputs = ballRows.map(ballRowToInput);
    const order = battingOrderForGame(match.team_a, match.team_b, gameNo);
    const state = computeMatchState(ballInputs, { oversLimit: match.overs_limit, ...order });

    const inningsScore = innings === 1 ? state.innings1 : state.innings2;
    if (!inningsScore || inningsScore.status === 'in_progress') {
      return null;
    }

    const teamName = innings === 1 ? order.battingFirst : order.battingSecond;
    const inningsBalls = ballInputs.filter((b) => b.innings === innings);
    const facts = computeInningsFacts(inningsScore, teamName, gameNo, innings, inningsBalls);

    const headline = templateHeadline(facts);
    const picked = pickThree(buildHighlightCandidates(facts));
    const highlights: [string, string, string] = [picked[0].text, picked[1].text, picked[2].text];

    const inserted = await insertTemplateSummary({
      matchId,
      gameNo,
      innings,
      headline,
      highlights,
      facts
    });
    if (!inserted) {
      return null;
    }

    (this.cluster ?? getCluster()).publishRoom(matchId, {
      type: 'innings_summary',
      matchId,
      gameNo,
      innings,
      headline: inserted.headline,
      highlights: inserted.highlights,
      source: 'template'
    });

    const canUseLlm =
      this.warm.isWarm(matchId) &&
      this.router.hasAvailableProvider('summary') &&
      this.router.hasBudget('summary');

    if (!canUseLlm) {
      return inserted;
    }

    const roster: string[] = [];
    for (const t of [match.team_a, match.team_b]) {
      try {
        for (const p of getSquad(t).players) roster.push(p.name);
      } catch {
        // Non-simulated matches rely on names seen in facts/balls.
      }
    }

    const res = await this.router.complete('summary', {
      system: SUMMARY_SYSTEM_PROMPT,
      user: JSON.stringify(facts),
      json: true,
      maxTokens: 400,
      timeoutMs: 4000
    });

    if (!res.ok) {
      logger.debug({ reason: res.reason, matchId, gameNo, innings }, 'Summary LLM skipped/failed');
      return inserted;
    }

    try {
      const parsed = llmSummarySchema.safeParse(JSON.parse(res.text));
      if (!parsed.success) {
        this.router.recordValidationFailure('summary');
        return inserted;
      }

      const candidate = {
        headline: parsed.data.headline.trim(),
        highlights: parsed.data.highlights.map((h) => h.trim())
      };
      const check = validateSummary(
        candidate,
        facts,
        roster,
        `${headline} ${highlights.join(' ')}`
      );
      if (!check.ok) {
        this.router.recordValidationFailure('summary');
        logger.debug(
          { reason: check.reason, matchId, gameNo, innings },
          'Summary LLM output failed validation'
        );
        return inserted;
      }

      const upgraded = await upgradeSummaryToLlm({
        matchId,
        gameNo,
        innings,
        headline: candidate.headline,
        highlights: [candidate.highlights[0], candidate.highlights[1], candidate.highlights[2]]
      });
      if (upgraded) {
        (this.cluster ?? getCluster()).publishRoom(matchId, {
          type: 'innings_summary',
          matchId,
          gameNo,
          innings,
          headline: upgraded.headline,
          highlights: upgraded.highlights,
          source: 'llm'
        });
        return upgraded;
      }
    } catch {
      this.router.recordValidationFailure('summary');
    }

    return inserted;
  }
}
