/**
 * Resumable CLI generator for server/src/commentary/bank.generated.json using real configured LLMs.
 * Enforces a hard cap of 40 calls (>= 7s apart), validates every line strictly, and merges incrementally.
 */
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { z } from 'zod';
import { BANK_CATEGORIES, BankCategory } from '../src/commentary/categories';
import { CommentaryBankFile } from '../src/commentary/bank';
import { validateBankLine } from '../src/commentary/bankValidate';
import { loadConfig } from '../src/config';
import { GeminiProvider } from '../src/llm/gemini';
import { GroqProvider } from '../src/llm/groq';
import { LaneConfig, LlmRouter } from '../src/llm/router';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const TARGET_LINES = 24;
const MIN_LINES = 12;
const MAX_CALLS = 40;
const CALL_GAP_MS = 7000;
const BANK_FILE_PATH = path.resolve(__dirname, '..', 'src', 'commentary', 'bank.generated.json');

const CATEGORY_HINTS: Record<BankCategory, string> = {
  dot: '0 runs scored off a legal delivery (defence, beat outside off, tight line, dot ball). Do NOT mention wicket words.',
  single: '1 run scored off the bat (quick single, nudged into gap, rotated strike). Do NOT use the word "one" or wicket words.',
  two: '2 runs scored off the bat (good running, placed into gap for two). You may use "two", never "one".',
  three: '3 runs scored off the bat (great hustle, stopped near rope for three). You may use "three".',
  four: 'Boundary four hit off the bat (four, boundary, crunched through covers/mid-wicket). You may use "four".',
  six: 'Maximum six hit over the rope (six, stands, maximum, clean strike). You may use "six".',
  wide: 'Wide delivery down leg or outside off, 1 extra conceded without bat contact.',
  wide_runs: 'Wide delivery with batters scrambling extra wide runs past the keeper.',
  noball: 'Bowler oversteps for a front-foot no-ball with no runs off the bat.',
  noball_runs: 'No-ball punished off the bat by the striker for scoring runs.',
  bye: 'Batters steal a bye or byes after the ball misses the bat past the keeper.',
  legbye: 'Ball deflects off the striker pads for leg-bye runs.',
  wicket_bowled: 'Dismissal bowled: stumps shattered, timber disturbed, bowled out. Must include {out} or {batter} and a wicket word (bowled/out/dismissed/gone/departs).',
  wicket_caught: 'Dismissal caught: mistimed shot taken cleanly by a fielder. Must include {out} or {batter} and caught/out/dismissed/gone.',
  wicket_lbw: 'Dismissal lbw: trapped in front of the stumps, plumb lbw (use lowercase "lbw", not "LBW"). Must include {out} or {batter}.',
  wicket_runout: 'Dismissal run out: direct hit or mix-up in the middle, falling short of the crease. Must include {out} or {batter} and run out/out/gone.',
  wicket_stumped: 'Dismissal stumped: beaten in flight, quick glovework removes bails. Must include {out} or {batter} and stumped/out/dismissed.',
  wicket_runout_noball: 'Dismissal run out on a no-ball delivery: chaos between wickets off a no-ball, run out. Must include {out} or {batter} and run out/out.',
  wicket_stumped_wide: 'Dismissal stumped off a wide delivery: drifts wide, striker steps out and is stumped. Must include {out} or {batter} and stumped/out.'
};

const responseSchema = z.object({
  lines: z.array(z.string())
});

function buildPromptForCategory(category: BankCategory): { system: string; user: string } {
  const isWicket = category.startsWith('wicket_');
  const allowedPlaceholders = isWicket
    ? '{batter}, {bowler}, {out}, {over}'
    : '{batter}, {bowler}, {over}';

  const system = [
    'You write lively present-tense cricket commentary templates for a phrasebook.',
    'Reply ONLY with JSON: {"lines":[...30 strings...]}.',
    `Each line must be 4 to 16 words, single line, using ONLY these placeholders: ${allowedPlaceholders}.`,
    'Every line MUST include at least one of {batter}, {bowler}' + (isWicket ? ', or {out}' : '') + '.',
    'Do NOT write {over} without also writing {batter}, {bowler}' + (isWicket ? ', or {out}' : '') + '.',
    'NO digits anywhere (not even 1, 4, 6). Use ONLY lowercase number word matching this category if applicable (e.g. "two" for two, "three" for three, "four" for four, "six" for six; NEVER "one"!).',
    'NO capitalized words mid-sentence except placeholders like {batter} (even write "four", "six", "lbw", "wicket", "out" in lowercase mid-sentence).',
    'NO real cricketer names, NO teams, NO hashtags, NO URLs, at most ONE emoji.',
    'NO claim words: century, fifty, hundred, record, career, average, tally, total, target, need, required, milestone, partnership, win, won, lose, lost, series, tournament, world cup, so far.',
    isWicket
      ? 'Wicket lines MUST include {out} or {batter} AND a wicket word (bowled, caught, lbw, stumped, run out, out, gone, dismissed, departs).'
      : 'Non-wicket lines MUST NOT include any wicket words (out, wicket, bowled, caught, lbw, stumped, run out, gone, dismissed, departs, walks). Watch out: "outside" is okay, "out" is NOT.'
  ].join(' ');

  const user = `Category: "${category}"\nSituation: ${CATEGORY_HINTS[category]}\nGenerate 30 distinct, varied commentary lines.`;
  return { system, user };
}

function loadExistingBank(): CommentaryBankFile {
  if (fs.existsSync(BANK_FILE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(BANK_FILE_PATH, 'utf8')) as CommentaryBankFile;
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

function dedupeMerge(existing: string[], candidates: string[], category: BankCategory): { merged: string[]; rejected: number } {
  const seen = new Set(existing.map((s) => s.toLowerCase()));
  const merged = [...existing];
  let rejected = 0;

  for (const raw of candidates) {
    const clean = raw.replace(/\s+/g, ' ').trim();
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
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
  const config = loadConfig();
  const lanes: LaneConfig[] = [];
  if (config.GEMINI_API_KEY) {
    lanes.push({
      id: 'gemini-lite',
      provider: new GeminiProvider(config.GEMINI_API_KEY, config.GEMINI_MODEL),
      model: config.GEMINI_MODEL,
      rpm: 12,
      rpd: 40
    });
  }
  if (config.GROQ_API_KEY) {
    lanes.push({
      id: 'groq-120b',
      provider: new GroqProvider(config.GROQ_API_KEY, config.GROQ_120B_MODEL),
      model: config.GROQ_120B_MODEL,
      rpm: 8,
      rpd: 40
    });
    lanes.push({
      id: 'groq-20b',
      provider: new GroqProvider(config.GROQ_API_KEY, config.GROQ_MODEL),
      model: config.GROQ_MODEL,
      rpm: 8,
      rpd: 40
    });
  }

  if (lanes.length === 0) {
    console.error('No LLM keys configured in server/.env');
    process.exitCode = 1;
    return;
  }

  const router = new LlmRouter({
    lanes,
    orders: { commentary: ['gemini-lite', 'groq-120b', 'groq-20b'] },
    dailyMax: { commentary: MAX_CALLS },
    hourlyMax: { commentary: MAX_CALLS }
  });

  const bank = loadExistingBank();
  const modelsUsed = new Set<string>(bank.model && bank.model !== 'unknown' ? bank.model.split(',') : []);
  let callsUsed = 0;

  for (const cat of BANK_CATEGORIES) {
    while ((bank.categories[cat]?.length ?? 0) < TARGET_LINES && callsUsed < MAX_CALLS) {
      if (callsUsed > 0) {
        await sleep(CALL_GAP_MS);
      }

      callsUsed += 1;
      const { system, user } = buildPromptForCategory(cat);
      const res = await router.complete('commentary', {
        system,
        user,
        json: true,
        maxTokens: 1600,
        timeoutMs: 12000
      });

      if (!res.ok) {
        console.warn(`[${cat}] call=${callsUsed} failed: ${res.reason} (${res.errors.join(', ')})`);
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
      const { merged, rejected } = dedupeMerge(bank.categories[cat] ?? [], rawLines, cat);
      bank.categories[cat] = merged;
      bank.generatedAt = new Date().toISOString();
      bank.model = Array.from(modelsUsed).join(',') || 'unknown';
      fs.writeFileSync(BANK_FILE_PATH, JSON.stringify(bank, null, 2) + '\n', 'utf8');

      console.log(
        `[${cat.padEnd(20)}] call=${callsUsed} lane=${res.lane} +${merged.length - prevCount} accepted (${rejected} rejected) -> total=${merged.length}`
      );

      // Avoid burning extra calls once comfortably above minimum if quota is tight.
      if (merged.length >= MIN_LINES && callsUsed >= MAX_CALLS - 2) {
        break;
      }
      if (merged.length === prevCount && prevCount >= MIN_LINES) {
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
  if (anyBelowMin) {
    console.error(`Some categories are below the ${MIN_LINES}-line minimum.`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
