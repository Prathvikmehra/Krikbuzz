/**
 * Real-provider diagnostic script verifying 3-tier Commentary v2 (live LLM moments -> bank -> template).
 * Requires --real, persists attempts to llm_usage, prints per-lane reasons on fallback, and shows usage delta.
 */
import { bankCommentary, loadCommentaryBank } from '../src/commentary/bank';
import { buildCommentaryPrompt } from '../src/commentary/prompt';
import { templateCommentary } from '../src/commentary/template';
import { validateCommentary } from '../src/commentary/validate';
import { BallDto, CommentarySource } from '../src/domain/types';
import { createLlmRouterFromConfig } from '../src/llm/router';
import { getSquad } from '../src/sim/squads';
import {
  closeScriptDb,
  openScriptUsageStore,
  printUsageDelta,
  requireRealFlag,
  snapshotRouterCalls
} from './scriptHelpers';

const ROSTER = [
  ...getSquad('Kalol Kings').players.map((p) => p.name),
  ...getSquad('Surat Strikers').players.map((p) => p.name)
];

function sampleBall(seq: number, overrides: Partial<BallDto>): BallDto {
  return {
    type: 'ball',
    seq,
    matchId: 'demo',
    gameNo: 1,
    innings: 1,
    over: 1,
    delivery: seq,
    legal: true,
    batter: 'Aarav Patel',
    nonStriker: 'Devansh Shah',
    bowler: 'Meet Pandya',
    runsBat: 0,
    extraType: null,
    extraRuns: 0,
    totalRuns: 0,
    wicket: false,
    wicketKind: null,
    playerOut: null,
    commentary: null,
    commentarySource: null,
    ts: new Date().toISOString(),
    score: { runs: 0, wickets: 0, legalBalls: seq, overs: `0.${seq}`, runRate: 0 },
    ...overrides
  };
}

const SAMPLE_BALLS: Array<{ label: string; ball: BallDto }> = [
  { label: 'dot', ball: sampleBall(1, { runsBat: 0, totalRuns: 0 }) },
  { label: 'single', ball: sampleBall(2, { runsBat: 1, totalRuns: 1 }) },
  { label: 'four', ball: sampleBall(3, { runsBat: 4, totalRuns: 4 }) },
  { label: 'six', ball: sampleBall(4, { runsBat: 6, totalRuns: 6 }) },
  { label: 'wide', ball: sampleBall(5, { legal: false, extraType: 'wide', extraRuns: 1, totalRuns: 1 }) },
  {
    label: 'noball+4',
    ball: sampleBall(6, { legal: false, runsBat: 4, extraType: 'noball', extraRuns: 1, totalRuns: 5 })
  },
  { label: 'bye', ball: sampleBall(7, { extraType: 'bye', extraRuns: 2, totalRuns: 2 }) },
  { label: 'legbye', ball: sampleBall(8, { extraType: 'legbye', extraRuns: 1, totalRuns: 1 }) },
  {
    label: 'bowled',
    ball: sampleBall(9, { wicket: true, wicketKind: 'bowled', playerOut: 'Aarav Patel' })
  },
  {
    label: 'caught',
    ball: sampleBall(10, { wicket: true, wicketKind: 'caught', playerOut: 'Aarav Patel' })
  },
  {
    label: 'runout_on_noball',
    ball: sampleBall(11, {
      legal: false,
      extraType: 'noball',
      extraRuns: 1,
      totalRuns: 1,
      wicket: true,
      wicketKind: 'runout',
      playerOut: 'Devansh Shah'
    })
  },
  {
    label: 'stumped_on_wide',
    ball: sampleBall(12, {
      legal: false,
      extraType: 'wide',
      extraRuns: 1,
      totalRuns: 1,
      wicket: true,
      wicketKind: 'stumped',
      playerOut: 'Aarav Patel'
    })
  }
];

function isMoment(ball: BallDto, mode: string, hourlyRemainingRatio: number): boolean {
  if (mode === 'bank') return false;
  if (mode === 'all') return true;
  if (ball.wicket || ball.runsBat === 6) return true;
  if (ball.runsBat === 4 || ball.extraType === 'noball') return hourlyRemainingRatio >= 0.5;
  return false;
}

async function main(): Promise<void> {
  const config = requireRealFlag('commentcheck');
  // In real commentcheck, test 'moments' default if local .env sets COMMENTARY_MODE=bank.
  const effectiveMode = config.COMMENTARY_MODE === 'bank' ? 'moments' : config.COMMENTARY_MODE;
  const { dbConnected, usageStore } = await openScriptUsageStore(config);

  try {
    const router = createLlmRouterFromConfig(config, usageStore);
    await router.initPersistence();
    const before = snapshotRouterCalls(router);
    const bank = loadCommentaryBank(true);

    const counts: Record<CommentarySource, number> = { llm: 0, bank: 0, template: 0 };

    for (const item of SAMPLE_BALLS) {
      const start = Date.now();
      const moment = isMoment(
        item.ball,
        effectiveMode,
        router.getHourlyRemainingRatio('commentary')
      );
      const shouldCallLlm =
        moment && router.hasAvailableProvider('commentary') && router.hasBudget('commentary');

      let finalLine = '';
      let source: CommentarySource = 'template';
      let detail = '';

      if (shouldCallLlm) {
        const res = await router.complete('commentary', buildCommentaryPrompt(item.ball));
        if (res.ok) {
          const candidate = res.text.trim();
          const verdict = validateCommentary(candidate, item.ball, ROSTER);
          if (verdict.ok) {
            finalLine = candidate;
            source = 'llm';
            detail = `LIVE VALID (${res.lane})`;
          } else {
            const laneReasons = [
              ...res.laneOutcomes
                .filter((o) => o.lane !== res.lane)
                .map((o) => `${o.lane}:${o.outcome}`),
              `${res.lane}:attempted:validation`
            ].join(', ');
            detail = `LIVE REJECTED(${verdict.reason}) [${laneReasons}] -> `;
          }
        } else {
          const laneReasons = res.laneOutcomes
            .map((o) => `${o.lane}:${o.outcome}`)
            .join(', ');
          detail = `LIVE FAIL(${res.reason}) [${laneReasons}] -> `;
        }
      } else if (moment) {
        detail = 'MOMENT SKIPPED(share/budget) -> ';
      }

      if (!finalLine) {
        const bankHit = bankCommentary(item.ball, ROSTER, [], bank);
        if (bankHit) {
          finalLine = bankHit.text;
          source = 'bank';
          detail += `BANK(${bankHit.category}#${bankHit.index})`;
        } else {
          finalLine = templateCommentary(item.ball, ROSTER);
          source = 'template';
          detail += 'TEMPLATE';
        }
      }

      counts[source] += 1;
      const ms = Date.now() - start;
      console.log(
        `[${item.label.padEnd(16)}] tier=${source.padEnd(8)} ${String(ms).padStart(4)}ms | ${detail}\n  "${finalLine}"`
      );
    }

    console.log(
      `\nSummary (${effectiveMode}): llm=${counts.llm}, bank=${counts.bank}, template=${counts.template}`
    );

    const after = snapshotRouterCalls(router);
    printUsageDelta(before, after, dbConnected);
  } finally {
    await closeScriptDb(dbConnected);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
