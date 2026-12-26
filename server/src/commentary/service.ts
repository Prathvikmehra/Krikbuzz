/**
 * Three-tier post-commit ball commentary pipeline: live LLM moments -> AI phrasebook ('bank') -> deterministic template.
 * Enforces an 8-line repetition guard, warm/budget/hourly moment gating, and never blocks advanceMatch.
 */
import { ClusterFacade, getCluster } from '../cluster/cluster';
import { query } from '../db';
import { BallDto, CommentarySource } from '../domain/types';
import { LlmRouter } from '../llm/router';
import { logger } from '../logger';
import { getSquad } from '../sim/squads';
import { bankCommentary, CommentaryBankFile } from './bank';
import { BoostStore } from './boostRepo';
import { buildCommentaryPrompt } from './prompt';
import { templateCommentary } from './template';
import { validateCommentary } from './validate';
import { WarmTracker } from './warm';

export type CommentaryMode = 'moments' | 'all' | 'bank';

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
  mode?: CommentaryMode;
  bankOverride?: CommentaryBankFile | null;
  boostStore?: BoostStore;
  cluster?: ClusterFacade;
}

export function firstThreeWordsKey(line: string): string {
  const words = line
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return words.slice(0, 3).join(' ');
}

export class CommentaryService {
  private readonly queueMax: number;
  private readonly concurrency: number;
  private readonly mode: CommentaryMode;
  private readonly bankOverride?: CommentaryBankFile | null;
  private readonly boostStore?: BoostStore;
  private readonly cluster?: ClusterFacade;
  private activeLlm = 0;
  private queuedLlm = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly matchRosterCache = new Map<string, string[]>();
  private readonly recentLinesByMatch = new Map<string, string[]>();
  private readonly recentBankIdxByMatch = new Map<string, number[]>();
  private lastWarnAt = new Map<string, number>();

  constructor(
    private readonly router: LlmRouter,
    private readonly warm: WarmTracker,
    options: CommentaryServiceOptions = {}
  ) {
    this.queueMax = options.queueMax ?? 8;
    this.concurrency = Math.max(1, options.concurrency ?? 2);
    this.mode = options.mode ?? 'moments';
    this.bankOverride = options.bankOverride;
    this.boostStore = options.boostStore;
    this.cluster = options.cluster;
  }

  onBallCommitted(ball: BallDto): void {
    void this.generateAndStore(ball).catch((err) => {
      logger.warn({ err, matchId: ball.matchId, seq: ball.seq }, 'Commentary task failed');
    });
  }

  get pendingQueueSize(): number {
    return this.activeLlm + this.queuedLlm;
  }

  isMomentBall(ball: BallDto, effectiveMode: CommentaryMode = this.mode): boolean {
    if (effectiveMode === 'bank') return false;
    if (effectiveMode === 'all') return true;

    // 'moments' default: wickets and sixes always qualify; fours and noballs only with >=50% hourly headroom.
    if (ball.wicket || ball.runsBat === 6) {
      return true;
    }
    if (ball.runsBat === 4 || ball.extraType === 'noball') {
      return this.router.getHourlyRemainingRatio('commentary') >= 0.5;
    }
    return false;
  }

  private async isDemoBoostActive(matchId: string): Promise<boolean> {
    if (matchId !== 'demo' || !this.boostStore) return false;
    try {
      const status = await this.boostStore.getBoostStatus('demo');
      return status.active;
    } catch {
      return false;
    }
  }

  private isRepeatedOpening(matchId: string, candidate: string): boolean {
    const key = firstThreeWordsKey(candidate);
    if (!key) return false;
    const recent = this.recentLinesByMatch.get(matchId) ?? [];
    return recent.some((line) => firstThreeWordsKey(line) === key);
  }

  private rememberLine(matchId: string, line: string): void {
    const recent = this.recentLinesByMatch.get(matchId) ?? [];
    recent.push(line);
    if (recent.length > 8) {
      recent.shift();
    }
    this.recentLinesByMatch.set(matchId, recent);
  }

  private rememberBankIndex(matchId: string, index: number): void {
    const recent = this.recentBankIdxByMatch.get(matchId) ?? [];
    recent.push(index);
    if (recent.length > 8) {
      recent.shift();
    }
    this.recentBankIdxByMatch.set(matchId, recent);
  }

  private pickBankOrTemplate(
    ball: BallDto,
    roster: readonly string[]
  ): { text: string; source: CommentarySource } {
    const recentIndices = this.recentBankIdxByMatch.get(ball.matchId) ?? [];
    const bankHit = bankCommentary(ball, roster, recentIndices, this.bankOverride);
    if (bankHit) {
      this.rememberBankIndex(ball.matchId, bankHit.index);
      return { text: bankHit.text, source: 'bank' };
    }
    return { text: templateCommentary(ball, roster), source: 'template' };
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
  ): Promise<{ text: string; source: CommentarySource; published: boolean }> {
    const roster = await this.getRosterForMatch(ball);
    const boosted = await this.isDemoBoostActive(ball.matchId);
    const effectiveMode: CommentaryMode = boosted ? 'all' : this.mode;
    const warm = await this.warm.isWarm(ball.matchId);
    const shouldTryLlm =
      this.isMomentBall(ball, effectiveMode) &&
      warm &&
      this.router.hasAvailableProvider('commentary') &&
      this.router.hasBudget('commentary', boosted) &&
      this.pendingQueueSize < this.queueMax;

    let text: string;
    let source: CommentarySource;

    if (!shouldTryLlm) {
      const picked = this.pickBankOrTemplate(ball, roster);
      text = picked.text;
      source = picked.source;
    } else {
      this.queuedLlm += 1;
      let llmCandidate: string | null = null;
      try {
        llmCandidate = await this.runWithSlot(async () => {
          this.queuedLlm = Math.max(0, this.queuedLlm - 1);
          const prompt = buildCommentaryPrompt(ball);
          const res = await this.router.complete('commentary', prompt, {
            bypassHourlyCap: boosted
          });
          if (!res.ok) {
            const laneSummary = res.laneOutcomes.map((o) => `${o.lane}:${o.outcome}`);
            logger.debug(
              { reason: res.reason, laneOutcomes: laneSummary, matchId: ball.matchId, seq: ball.seq },
              'Commentary live LLM attempt fell back to phrasebook'
            );
            this.logThrottledWarn(
              `commentary:${res.reason}`,
              { reason: res.reason, laneOutcomes: laneSummary, matchId: ball.matchId },
              'Commentary LLM unavailable; falling back to phrasebook'
            );
            return null;
          }
          const trimmed = res.text.trim();
          const verdict = validateCommentary(trimmed, ball, roster);
          if (!verdict.ok) {
            this.router.recordValidationFailure('commentary');
            const laneSummary = [
              ...res.laneOutcomes.filter((o) => o.lane !== res.lane).map((o) => `${o.lane}:${o.outcome}`),
              `${res.lane}:attempted:validation`
            ];
            logger.debug(
              {
                reason: verdict.reason,
                laneOutcomes: laneSummary,
                excerpt: trimmed.slice(0, 60),
                seq: ball.seq
              },
              'Commentary LLM output failed validation'
            );
            return null;
          }
          if (this.isRepeatedOpening(ball.matchId, trimmed)) {
            this.router.recordValidationFailure('commentary');
            const laneSummary = [
              ...res.laneOutcomes.filter((o) => o.lane !== res.lane).map((o) => `${o.lane}:${o.outcome}`),
              `${res.lane}:attempted:validation`
            ];
            logger.debug(
              {
                reason: 'repetition',
                laneOutcomes: laneSummary,
                excerpt: trimmed.slice(0, 60),
                seq: ball.seq
              },
              'Commentary LLM output repeated recent opening; falling back to phrasebook'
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
        const picked = this.pickBankOrTemplate(ball, roster);
        text = picked.text;
        source = picked.source;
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
      this.rememberLine(ball.matchId, text);
      (this.cluster ?? getCluster()).publishRoom(ball.matchId, {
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
