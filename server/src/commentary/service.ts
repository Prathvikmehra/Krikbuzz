/**
 * Post-commit ball commentary pipeline: gates on warm match/budget/queue, validates LLM output, and persists idempotently.
 * Always falls back to deterministic template commentary so the live ball feed is never blocked or left blank.
 */
import { query } from '../db';
import { BallDto } from '../domain/types';
import { LlmRouter } from '../llm/router';
import { logger } from '../logger';
import { roomBus } from '../rooms/roomBus';
import { getSquad } from '../sim/squads';
import { buildCommentaryPrompt } from './prompt';
import { templateCommentary } from './template';
import { validateCommentary } from './validate';
import { WarmMatchTracker } from './warm';

const SIMULATED_MATCH_ROSTER = (() => {
  const names: string[] = [];
  for (const team of ['Kalol Kings', 'Surat Strikers']) {
    for (const p of getSquad(team).players) {
      names.push(p.name);
    }
  }
  return names;
})();

export interface CommentaryServiceOptions {
  queueMax?: number;
  concurrency?: number;
}

export class CommentaryService {
  private readonly queueMax: number;
  private readonly concurrency: number;
  private activeLlm = 0;
  private queuedLlm = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly matchRosterCache = new Map<string, string[]>();
  private lastWarnAt = new Map<string, number>();

  constructor(
    private readonly router: LlmRouter,
    private readonly warm: WarmMatchTracker,
    options: CommentaryServiceOptions = {}
  ) {
    this.queueMax = options.queueMax ?? 8;
    this.concurrency = Math.max(1, options.concurrency ?? 2);
  }

  // Fire-and-forget entry called right after advanceMatch commits a ball.
  onBallCommitted(ball: BallDto): void {
    void this.generateAndStore(ball).catch((err) => {
      logger.warn({ err, matchId: ball.matchId, seq: ball.seq }, 'Commentary task failed');
    });
  }

  get pendingQueueSize(): number {
    return this.activeLlm + this.queuedLlm;
  }

  private async getRosterForMatch(ball: BallDto): Promise<readonly string[]> {
    const cached = this.matchRosterCache.get(ball.matchId);
    if (cached) return cached;

    try {
      const res = await query<{ team_a: string; team_b: string }>(
        'SELECT team_a, team_b FROM matches WHERE id = $1',
        [ball.matchId]
      );
      if (res.rows.length > 0) {
        const names: string[] = [];
        for (const team of [res.rows[0].team_a, res.rows[0].team_b]) {
          try {
            for (const p of getSquad(team).players) {
              names.push(p.name);
            }
          } catch {
            // Non-simulated matches may use custom team names without static squads.
          }
        }
        if (names.length > 0) {
          this.matchRosterCache.set(ball.matchId, names);
          return names;
        }
      }
    } catch {
      // Ignore DB lookup errors and fall back cleanly.
    }

    return ball.matchId === 'demo'
      ? SIMULATED_MATCH_ROSTER
      : [ball.batter, ball.nonStriker, ball.bowler];
  }

  private logThrottledWarn(key: string, detail: Record<string, unknown>, msg: string): void {
    const now = Date.now();
    const last = this.lastWarnAt.get(key) ?? 0;
    if (now - last >= 30_000) {
      this.lastWarnAt.set(key, now);
      logger.warn(detail, msg);
    }
  }

  private async runWithSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeLlm >= this.concurrency) {
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve);
      });
    }
    this.activeLlm += 1;
    try {
      return await fn();
    } finally {
      this.activeLlm -= 1;
      const next = this.waiting.shift();
      if (next) next();
    }
  }

  async generateAndStore(
    ball: BallDto
  ): Promise<{ text: string; source: 'template' | 'llm'; published: boolean }> {
    const roster = await this.getRosterForMatch(ball);
    const shouldTryLlm =
      this.warm.isWarm(ball.matchId) &&
      this.router.hasAvailableProvider('commentary') &&
      this.router.hasBudget('commentary') &&
      this.pendingQueueSize < this.queueMax;

    let text: string;
    let source: 'template' | 'llm';

    if (!shouldTryLlm) {
      text = templateCommentary(ball, roster);
      source = 'template';
    } else {
      this.queuedLlm += 1;
      let llmCandidate: string | null = null;
      try {
        llmCandidate = await this.runWithSlot(async () => {
          this.queuedLlm = Math.max(0, this.queuedLlm - 1);
          const prompt = buildCommentaryPrompt(ball);
          const res = await this.router.complete('commentary', prompt);
          if (!res.ok) {
            this.logThrottledWarn(
              `commentary:${res.reason}`,
              { reason: res.reason, matchId: ball.matchId },
              'Commentary LLM unavailable; falling back to template'
            );
            return null;
          }
          const trimmed = res.text.trim();
          const verdict = validateCommentary(trimmed, ball, roster);
          if (!verdict.ok) {
            this.router.recordValidationFailure('commentary');
            logger.debug(
              { reason: verdict.reason, excerpt: trimmed.slice(0, 60), seq: ball.seq },
              'Commentary LLM output failed validation'
            );
            return null;
          }
          return trimmed;
        });
      } catch (err) {
        this.queuedLlm = Math.max(0, this.queuedLlm - 1);
        logger.debug({ err, seq: ball.seq }, 'Commentary LLM task errored');
        llmCandidate = null;
      }

      if (llmCandidate !== null) {
        text = llmCandidate;
        source = 'llm';
      } else {
        text = templateCommentary(ball, roster);
        source = 'template';
      }
    }

    const updateRes = await query<{ seq: string }>(
      `UPDATE balls
       SET commentary = $3, commentary_source = $4
       WHERE match_id = $1 AND seq = $2 AND commentary IS NULL
       RETURNING seq`,
      [ball.matchId, ball.seq, text, source]
    );

    const published = updateRes.rowCount === 1;
    if (published) {
      roomBus.publishRoom(ball.matchId, {
        type: 'commentary',
        matchId: ball.matchId,
        ballSeq: ball.seq,
        text,
        source
      });
    }

    return { text, source, published };
  }
}
