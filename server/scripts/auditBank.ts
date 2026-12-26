/**
 * Audits server/src/commentary/bank.generated.json offline without calling any LLM.
 * Auto-migrates safe {out} -> {dismissed} wicket lines, drops invalid lines with reasons, and writes back.
 */
import fs from 'fs';
import {
  CommentaryBankFile,
  fillBankPlaceholders,
  loadRemovedBankLines,
  resolveBankPath
} from '../src/commentary/bank';
import {
  checkRenderedEndGrammar,
  validateBankLine
} from '../src/commentary/bankValidate';
import { BANK_CATEGORIES, BankCategory } from '../src/commentary/categories';
import { BallDto } from '../src/domain/types';

function makeSampleBallForCategory(cat: BankCategory): BallDto {
  const isWicket = cat.startsWith('wicket_');
  return {
    type: 'ball',
    seq: 1,
    matchId: 'demo',
    gameNo: 1,
    innings: 1,
    over: 1,
    delivery: 1,
    legal: !cat.startsWith('wide') && !cat.startsWith('noball') && cat !== 'wicket_runout_noball' && cat !== 'wicket_stumped_wide',
    batter: 'Zed Alpha',
    nonStriker: 'Kiran Joshi',
    bowler: 'Moe Beta',
    runsBat: cat === 'four' ? 4 : cat === 'six' ? 6 : 1,
    extraType: cat.startsWith('wide') || cat === 'wicket_stumped_wide' ? 'wide' : cat.startsWith('noball') || cat === 'wicket_runout_noball' ? 'noball' : null,
    extraRuns: cat.startsWith('wide') || cat.startsWith('noball') ? 1 : 0,
    totalRuns: 1,
    wicket: isWicket,
    wicketKind: isWicket ? 'bowled' : null,
    playerOut: isWicket ? 'Zed Alpha' : null,
    commentary: null,
    commentarySource: null,
    ts: '2026-12-26T00:00:00.000Z',
    score: { runs: 1, wickets: 0, legalBalls: 1, overs: '0.1', runRate: 6 }
  };
}

function checkRendered(line: string, cat: BankCategory): string | null {
  const sampleBall = makeSampleBallForCategory(cat);
  const rendered = fillBankPlaceholders(line, sampleBall);
  if (/[{}]/.test(rendered)) {
    return 'leftover_braces_after_fill';
  }
  const actor1Count = rendered.split('Zed Alpha').length - 1;
  const actor2Count = rendered.split('Moe Beta').length - 1;
  if (actor1Count > 1 || actor2Count > 1) {
    return 'duplicate_rendered_name';
  }
  if (!checkRenderedEndGrammar(rendered, ['Zed Alpha', 'Moe Beta'])) {
    return 'bad_rendered_end_grammar';
  }
  return null;
}

function main(): void {
  const filePath = resolveBankPath();
  if (!fs.existsSync(filePath)) {
    console.error(`Bank file not found at ${filePath}`);
    process.exitCode = 1;
    return;
  }

  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as CommentaryBankFile;
  const removedBlocklist = loadRemovedBankLines();
  const nextCategories: Partial<Record<BankCategory, string[]>> = {};
  const removedRows: Array<{ category: BankCategory; reason: string; line: string }> = [];
  const summaryRows: Array<{
    category: BankCategory;
    before: number;
    migrated: number;
    removed: number;
    after: number;
  }> = [];

  for (const cat of BANK_CATEGORIES) {
    const rawLines = parsed.categories[cat] ?? [];
    const seen = new Set<string>();
    const kept: string[] = [];
    let migratedCount = 0;
    let removedCount = 0;

    for (const raw of rawLines) {
      const line = raw.replace(/\s+/g, ' ').trim();
      let candidate = line;
      let wasMigrated = false;

      if (cat.startsWith('wicket_') && line.includes('{out}')) {
        if (line.includes('{batter}')) {
          removedCount += 1;
          removedRows.push({ category: cat, reason: 'has_batter_and_out_in_wicket', line });
          continue;
        }
        candidate = line.replace(/\{out\}/g, '{dismissed}');
        wasMigrated = true;
      }

      const key = candidate.toLowerCase();
      if (removedBlocklist.has(key)) {
        removedCount += 1;
        removedRows.push({ category: cat, reason: 'in_removed_list', line });
        continue;
      }

      const validation = validateBankLine(candidate, cat);
      if (!validation.ok) {
        removedCount += 1;
        removedRows.push({ category: cat, reason: validation.reason, line });
        continue;
      }

      const renderErr = checkRendered(candidate, cat);
      if (renderErr) {
        removedCount += 1;
        removedRows.push({ category: cat, reason: renderErr, line });
        continue;
      }

      if (seen.has(key)) {
        removedCount += 1;
        removedRows.push({ category: cat, reason: 'duplicate', line });
        continue;
      }

      seen.add(key);
      kept.push(candidate);
      if (wasMigrated) migratedCount += 1;
    }

    nextCategories[cat] = kept;
    summaryRows.push({
      category: cat,
      before: rawLines.length,
      migrated: migratedCount,
      removed: removedCount,
      after: kept.length
    });
  }

  const nextBank: CommentaryBankFile = {
    version: parsed.version ?? 1,
    generatedAt: parsed.generatedAt ?? new Date().toISOString(),
    model: parsed.model ?? 'unknown',
    categories: nextCategories
  };
  fs.writeFileSync(filePath, JSON.stringify(nextBank, null, 2) + '\n', 'utf8');

  console.log('=== Bank Audit Summary ===');
  console.log(
    `${'Category'.padEnd(22)} ${'Before'.padStart(6)} ${'Migr'.padStart(6)} ${'Rem'.padStart(6)} ${'After'.padStart(6)}`
  );
  for (const row of summaryRows) {
    console.log(
      `${row.category.padEnd(22)} ${String(row.before).padStart(6)} ${String(row.migrated).padStart(6)} ${String(row.removed).padStart(6)} ${String(row.after).padStart(6)}`
    );
  }

  console.log(`\nRemoved lines (${removedRows.length}):`);
  for (const item of removedRows) {
    console.log(`  [${item.category}] ${item.reason} | ${item.line}`);
  }

  const below12 = summaryRows.filter((r) => r.after < 12);
  if (below12.length > 0) {
    console.log(
      `\nCategories below 12 lines: ${below12.map((r) => `${r.category}(${r.after})`).join(', ')}`
    );
  }
}

main();
