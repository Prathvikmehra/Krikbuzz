/**
 * Resumable CLI generator for server/src/commentary/bank.generated.json using real configured LLMs.
 * Requires --real, persists attempts to llm_usage, enforces {dismissed} & BANNED_DETAIL, max 25 calls >=7s apart.
 */
import fs from 'fs';
import {
  CommentaryBankFile,
  loadRemovedBankLines,
  resolveBankPath
} from '../src/commentary/bank';
import { BANNED_DETAIL_TERMS, validateBankLine } from '../src/commentary/bankValidate';
import { BANK_CATEGORIES, BankCategory } from '../src/commentary/categories';
import { z } from 'zod';
import { GeminiProvider } from '../src/llm/gemini';
import { GroqProvider } from '../src/llm/groq';
import { LaneConfig, LlmRouter } from '../src/llm/router';
import {
  closeScriptDb,
  openScriptUsageStore,
  printUsageDelta,
  requireRealFlag,
  snapshotRouterCalls
} from './scriptHelpers';

const TARGET_LINES = 24;
const MIN_LINES = 20;
const MAX_CALLS = 20;
const CALL_GAP_MS = 7000;

const CATEGORY_HINTS: Record<BankCategory, string> = {
  dot: '0 runs scored off a legal delivery (defence, beat outside off, tight line, dot ball). No wicket words.',
  single: '1 run scored off the bat (quick single, nudged into space, rotated strike). Never use "one" or wicket words.',
  two: '2 runs scored off the bat (good running, placed into space for two). You may use "two", never "one".',
  three: '3 runs scored off the bat (great hustle, chased down inside fence for three). You may use "three".',
  four: 'Four hit off the bat ("four" or "boundary" or "stands" allowed here). You may use "four".',
  six: 'Maximum six hit cleanly ("six", "boundary", "stands" allowed here). You may use "six".',
  wide: 'Wide delivery, 1 extra conceded without bat contact ("umpire" and "signals" allowed here).',
  wide_runs: 'Wide delivery with batters scrambling extra runs ("umpire" and "signals" allowed here).',
  noball: 'Bowler oversteps for a front-foot no-ball with no runs off the bat ("umpire" and "signals" allowed here; NEVER say "free hit").',
  noball_runs: 'No-ball punished off the bat by {batter} for runs ("umpire" and "signals" allowed here; NEVER say "free hit" or "boundary" or "stands").',
  bye: 'Batters steal a bye or byes after missing the bat ("keeper" and "gloves" allowed here).',
  legbye: 'Ball deflects off the striker pads for leg-bye runs (never mention keeper/gloves/fielding).',
  wicket_bowled: 'Dismissal bowled: stumps shattered, timber disturbed. Use {dismissed} for the dismissed player and optionally {bowler}. NEVER use {batter}.',
  wicket_caught: 'Dismissal caught: mistimed shot taken cleanly for a catch. Use {dismissed} and optionally {bowler}. NEVER use {batter}.',
  wicket_lbw: 'Dismissal lbw: trapped in front of the stumps, plumb lbw (use lowercase "lbw"). Use {dismissed} and optionally {bowler}. NEVER use {batter}.',
  wicket_runout: 'Dismissal run out: direct hit or mix-up, short of the crease. Use {dismissed}. NEVER use {batter}. Keep natural word order ("{dismissed} is run out", never ending with "run {dismissed}" or "short {dismissed}").',
  wicket_stumped: 'Dismissal stumped: beaten in flight, stumped out. Use {dismissed} and optionally {bowler}. NEVER use {batter}, NEVER mention keeper or gloves.',
  wicket_runout_noball: 'Dismissal run out on a no-ball: mix-up between the wickets, {dismissed} is run out on the no-ball. NEVER use {batter}, NEVER say "free hit".',
  wicket_stumped_wide: 'Dismissal stumped off a wide: drifts wide, {dismissed} misses and is stumped. NEVER use {batter}, NEVER mention keeper or gloves.'
};

const responseSchema = z.object({
  lines: z.array(z.string())
});

function buildPromptForCategory(category: BankCategory): { system: string; user: string } {
  const isWicket = category.startsWith('wicket_');
  const allowedPlaceholders = isWicket
    ? '{dismissed}, {bowler}, {over}'
    : '{batter}, {bowler}, {over}';

  const system = [
    'You write lively present-tense cricket commentary templates for a phrasebook.',
    'Reply ONLY with JSON: {"lines":[...30 strings...]}.',
    `Each line must be 4 to 16 words, single line, using ONLY these placeholders: ${allowedPlaceholders}.`,
    'Each placeholder may appear AT MOST ONCE per line.',
    isWicket
      ? '{dismissed} is a player NAME; the word out is ordinary text, never a placeholder. Wicket lines MUST contain {dismissed}. Do NOT use {batter} or {out}.'
      : 'Every line MUST include {batter} or {bowler}.',
    'Grammar rule: NEVER end a line with "and {dismissed}", "run {dismissed}", or "short {dismissed}". Put verbs after {dismissed} (e.g. "{dismissed} is run out").',
    'NO digits anywhere. Use ONLY lowercase number word matching this category if applicable ("two" for two, "three" for three, "four" for four, "six" for six; NEVER "one").',
    'NO capitalized words mid-sentence except placeholders.',
    'NO real cricketer names, NO teams, NO hashtags, NO URLs, at most ONE emoji.',
    'NO claim words: century, fifty, hundred, record, career, average, tally, total, target, need, required, milestone, partnership, win, won, lose, lost, series, tournament, world cup, so far.',
    `NEVER mention these banned detail words: ${BANNED_DETAIL_TERMS.join(', ')}` +
      (category === 'four' || category === 'six'
        ? ' (EXCEPTION: boundary and stands are allowed here).'
        : category === 'bye'
          ? ' (EXCEPTION: keeper is allowed here).'
          : category === 'wide' ||
              category === 'wide_runs' ||
              category === 'noball' ||
              category === 'noball_runs'
            ? ' (EXCEPTION: umpire and signals are allowed here).'
            : '.'),
    'NEVER write "stumped by", "caught by", or "run out by". Only write "bowled by {bowler}" inside wicket_bowled.',
    isWicket
      ? 'Every line MUST include a wicket word (bowled, caught, lbw, stumped, run out, out, gone, dismissed, departs).'
      : 'Non-wicket lines MUST NOT include any wicket words (out, wicket, bowled, caught, lbw, stumped, run out, gone, dismissed, departs, walks).'
  ].join(' ');

  const user = `Category: "${category}"\nSituation: ${CATEGORY_HINTS[category]}\nGenerate 30 distinct, varied commentary lines.`;
  return { system, user };
}

function loadExistingBank(filePath: string): CommentaryBankFile {
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as CommentaryBankFile;
      if (parsed && parsed.categories) {
        return parsed;
      }
    } catch {
      // Ignore corrupt file and rebuild cleanly.
    }
  }
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    model: 'unknown',
    categories: {}
  };
}

function dedupeMerge(
  existing: string[],
  candidates: string[],
  category: BankCategory,
  removedBlocklist: Set<string>
): { merged: string[]; rejected: number } {
  const seen = new Set(existing.map((s) => s.toLowerCase()));
  const merged = [...existing];
  let rejected = 0;

  for (const raw of candidates) {
    const clean = raw.replace(/\s+/g, ' ').trim();
    const key = clean.toLowerCase();
    if (seen.has(key) || removedBlocklist.has(key)) continue;
    const verdict = validateBankLine(clean, category);
    if (verdict.ok) {
      seen.add(key);
      merged.push(clean);
    } else {
      rejected += 1;
    }
  }

  return { merged, rejected };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function main(): Promise<void> {
  const config = requireRealFlag('bank:generate');
  const { dbConnected, usageStore } = await openScriptUsageStore(config);

  try {
    const lanes: LaneConfig[] = [];
    if (config.GEMINI_API_KEY) {
      lanes.push({
        id: 'gemini-lite',
        provider: new GeminiProvider(config.GEMINI_API_KEY, config.GEMINI_MODEL),
        model: config.GEMINI_MODEL,
        rpm: config.GEMINI_RPM,
        rpd: config.GEMINI_RPD
      });
    }
    if (config.GROQ_API_KEY) {
      lanes.push({
        id: 'groq-120b',
        provider: new GroqProvider(config.GROQ_API_KEY, config.GROQ_120B_MODEL),
        model: config.GROQ_120B_MODEL,
        rpm: config.GROQ_120B_RPM,
        rpd: config.GROQ_120B_RPD
      });
      lanes.push({
        id: 'groq-20b',
        provider: new GroqProvider(config.GROQ_API_KEY, config.GROQ_MODEL),
        model: config.GROQ_MODEL,
        rpm: config.GROQ_RPM,
        rpd: config.GROQ_20B_RPD
      });
    }

    if (lanes.length === 0) {
      console.error('No LLM keys configured in server/.env');
      process.exitCode = 1;
      return;
    }

    const router = new LlmRouter({
      enabled: true,
      lanes,
      orders: { commentary: ['gemini-lite', 'groq-120b', 'groq-20b'] },
      dailyMax: { commentary: Math.max(config.COMMENTARY_LLM_DAILY_MAX, MAX_CALLS + 100) },
      hourlyMax: { commentary: Math.max(config.COMMENTARY_LLM_HOURLY_MAX, MAX_CALLS + 100) },
      usageStore
    });
    await router.initPersistence();
    const before = snapshotRouterCalls(router);

    const filePath = resolveBankPath();
    const bank = loadExistingBank(filePath);
    const removedBlocklist = loadRemovedBankLines();
    const modelsUsed = new Set<string>(
      bank.model && bank.model !== 'unknown' ? bank.model.split(',') : []
    );
    let callsUsed = 0;

    for (const cat of BANK_CATEGORIES) {
      while ((bank.categories[cat]?.length ?? 0) < MIN_LINES && callsUsed < MAX_CALLS) {
        if (callsUsed > 0) {
          await sleep(CALL_GAP_MS);
        }

        callsUsed += 1;
        const { system, user } = buildPromptForCategory(cat);
        const res = await router.complete(
          'commentary',
          {
            system,
            user,
            json: true,
            maxTokens: 1600,
            timeoutMs: 12000
          },
          { bypassHourlyCap: true }
        );

        if (!res.ok) {
          console.warn(
            `[${cat}] call=${callsUsed} failed: ${res.reason} (${res.laneOutcomes.map((o) => `${o.lane}:${o.outcome}`).join(', ')})`
          );
          break;
        }

        modelsUsed.add(res.lane);
        let rawLines: string[] = [];
        try {
          const parsed = responseSchema.safeParse(JSON.parse(res.text));
          if (parsed.success) rawLines = parsed.data.lines;
        } catch {
          console.warn(`[${cat}] call=${callsUsed} malformed JSON from ${res.lane}`);
        }

        const prevCount = bank.categories[cat]?.length ?? 0;
        const { merged, rejected } = dedupeMerge(
          bank.categories[cat] ?? [],
          rawLines,
          cat,
          removedBlocklist
        );
        // Trim only above TARGET_LINES if not already larger.
        bank.categories[cat] = merged;
        bank.generatedAt = new Date().toISOString();
        bank.model = Array.from(modelsUsed).join(',') || 'unknown';
        fs.writeFileSync(filePath, JSON.stringify(bank, null, 2) + '\n', 'utf8');

        console.log(
          `[${cat.padEnd(20)}] call=${callsUsed} lane=${res.lane} +${merged.length - prevCount} accepted (${rejected} rejected) -> total=${merged.length}`
        );

        if (merged.length >= TARGET_LINES || (merged.length === prevCount && prevCount >= 12)) {
          break;
        }
      }
    }

    let anyBelowMin = false;
    console.log('\n--- Bank Summary ---');
    for (const cat of BANK_CATEGORIES) {
      const count = bank.categories[cat]?.length ?? 0;
      if (count < MIN_LINES) anyBelowMin = true;
      console.log(`${cat.padEnd(22)} ${count}`);
    }
    const after = snapshotRouterCalls(router);
    printUsageDelta(before, after, dbConnected);

    if (anyBelowMin) {
      console.warn(`Note: one or more categories remain below ${MIN_LINES} lines.`);
    }
  } finally {
    await closeScriptDb(dbConnected);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
