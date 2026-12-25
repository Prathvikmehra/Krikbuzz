/**
 * Real-provider diagnostic script testing commentary generation and validation across 12 cricket ball cases.
 * Usage: npm run commentcheck (loads server/.env, prints line, source, latency, and validator verdict).
 */
import path from 'path';
import dotenv from 'dotenv';
import { buildCommentaryPrompt } from '../src/commentary/prompt';
import { templateCommentary } from '../src/commentary/template';
import { validateCommentary } from '../src/commentary/validate';
import { loadConfig } from '../src/config';
import { BallDto } from '../src/domain/types';
import { createLlmRouterFromConfig } from '../src/llm/router';
import { getSquad } from '../src/sim/squads';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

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

async function main(): Promise<void> {
  const config = loadConfig();
  const router = createLlmRouterFromConfig(config);

  let llmCount = 0;
  let templateCount = 0;

  for (const item of SAMPLE_BALLS) {
    const start = Date.now();
    const res = router.hasAvailableProvider('commentary')
      ? await router.complete('commentary', buildCommentaryPrompt(item.ball))
      : ({ ok: false, reason: 'no_key', errors: [] } as const);
    const ms = Date.now() - start;

    let finalLine: string;
    let source: 'llm' | 'template';
    let verdictStr: string;

    if (res.ok) {
      const candidate = res.text.trim();
      const verdict = validateCommentary(candidate, item.ball, ROSTER);
      if (verdict.ok) {
        finalLine = candidate;
        source = 'llm';
        verdictStr = `VALID (${res.provider})`;
        llmCount += 1;
      } else {
        finalLine = templateCommentary(item.ball, ROSTER);
        source = 'template';
        verdictStr = `REJECTED(${verdict.reason}) -> template [raw="${candidate.slice(0, 60)}"]`;
        templateCount += 1;
      }
    } else {
      finalLine = templateCommentary(item.ball, ROSTER);
      source = 'template';
      verdictStr = `LLM_FAIL(${res.reason}) -> template`;
      templateCount += 1;
    }

    console.log(
      `[${item.label.padEnd(16)}] src=${source.padEnd(8)} ${String(ms).padStart(4)}ms | ${verdictStr}\n  "${finalLine}"`
    );
  }

  console.log(`\nSummary: llm=${llmCount}, template=${templateCount}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
