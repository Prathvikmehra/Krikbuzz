/**
 * Loads the committed AI-written phrasebook and selects non-repeating ball commentary lines.
 * Fills delivery placeholders purely from the ball record and validates before returning.
 */
import fs from 'fs';
import path from 'path';
import { BallDto } from '../domain/types';
import { logger } from '../logger';
import { ballToBankCategory, BANK_CATEGORIES, BankCategory } from './categories';
import { validateCommentary } from './validate';

export interface CommentaryBankFile {
  version: number;
  generatedAt: string;
  model: string;
  categories: Partial<Record<BankCategory, string[]>>;
}

let cachedBank: CommentaryBankFile | null = null;

export function resolveBankPath(): string {
  const sameDir = path.join(__dirname, 'bank.generated.json');
  if (fs.existsSync(sameDir)) {
    return sameDir;
  }
  // When running compiled code from dist/, fall back to src/commentary/bank.generated.json.
  return path.resolve(__dirname, '..', '..', 'src', 'commentary', 'bank.generated.json');
}

export function resolveRemovedBankPath(): string {
  const sameDir = path.join(__dirname, 'bank.removed.json');
  if (fs.existsSync(sameDir)) {
    return sameDir;
  }
  return path.resolve(__dirname, '..', '..', 'src', 'commentary', 'bank.removed.json');
}

export function loadRemovedBankLines(): Set<string> {
  const filePath = resolveRemovedBankPath();
  if (!fs.existsSync(filePath)) {
    return new Set();
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (!Array.isArray(raw)) return new Set();
    return new Set(
      raw.filter((s): s is string => typeof s === 'string').map((s) => s.trim().toLowerCase())
    );
  } catch (err) {
    logger.warn({ err, filePath }, 'Failed to load bank.removed.json');
    return new Set();
  }
}

export function removePhrasebookLine(line: string): {
  addedToRemoved: boolean;
  deletedFromBank: number;
} {
  const norm = line.trim().toLowerCase();
  const removedPath = resolveRemovedBankPath();
  let existingList: string[] = [];
  if (fs.existsSync(removedPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(removedPath, 'utf8')) as unknown;
      if (Array.isArray(parsed)) {
        existingList = parsed.filter((s): s is string => typeof s === 'string');
      }
    } catch {
      existingList = [];
    }
  }
  const existingKeys = new Set(existingList.map((s) => s.trim().toLowerCase()));
  let addedToRemoved = false;
  if (!existingKeys.has(norm)) {
    existingList.push(line.trim());
    fs.writeFileSync(removedPath, JSON.stringify(existingList, null, 2) + '\n', 'utf8');
    addedToRemoved = true;
  }

  let deletedFromBank = 0;
  const bankPath = resolveBankPath();
  if (fs.existsSync(bankPath)) {
    const bank = JSON.parse(fs.readFileSync(bankPath, 'utf8')) as CommentaryBankFile;
    for (const cat of BANK_CATEGORIES) {
      const arr = bank.categories[cat];
      if (!Array.isArray(arr)) continue;
      const filtered = arr.filter((item) => item.trim().toLowerCase() !== norm);
      deletedFromBank += arr.length - filtered.length;
      bank.categories[cat] = filtered;
    }
    fs.writeFileSync(bankPath, JSON.stringify(bank, null, 2) + '\n', 'utf8');
    clearCommentaryBankCache();
  }
  return { addedToRemoved, deletedFromBank };
}

export function loadCommentaryBank(forceReload = false): CommentaryBankFile | null {
  if (cachedBank && !forceReload) {
    return cachedBank;
  }
  const filePath = resolveBankPath();
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as CommentaryBankFile;
    if (!parsed || typeof parsed !== 'object' || !parsed.categories) {
      return null;
    }
    cachedBank = parsed;
    return cachedBank;
  } catch (err) {
    logger.warn({ err, filePath }, 'Failed to load bank.generated.json');
    return null;
  }
}

export function clearCommentaryBankCache(): void {
  cachedBank = null;
}

function hashCategory(cat: string): number {
  let h = 2166136261;
  for (let i = 0; i < cat.length; i++) {
    h ^= cat.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function fillBankPlaceholders(templateLine: string, ball: BallDto): string {
  const overLabel = `${ball.over}.${ball.delivery}`;
  const dismissedName = ball.playerOut ?? ball.batter;
  return templateLine
    .replace(/\{batter\}/g, ball.batter)
    .replace(/\{bowler\}/g, ball.bowler)
    .replace(/\{dismissed\}/g, dismissedName)
    .replace(/\{over\}/g, overLabel)
    .replace(/\s+/g, ' ')
    .trim();
}

export function bankCommentary(
  ball: BallDto,
  roster: readonly string[],
  recentIndices: readonly number[] = [],
  bankOverride?: CommentaryBankFile | null
): { text: string; category: BankCategory; index: number } | null {
  const category = ballToBankCategory(ball);
  if (!category) return null;

  const bank = bankOverride !== undefined ? bankOverride : loadCommentaryBank();
  if (!bank) return null;

  const lines = bank.categories[category];
  if (!Array.isArray(lines) || lines.length === 0) {
    return null;
  }

  const recentSet = new Set(recentIndices);
  const baseIdx = (Math.abs(ball.seq) + hashCategory(category)) % lines.length;

  for (let offset = 0; offset < lines.length; offset++) {
    const idx = (baseIdx + offset) % lines.length;
    if (lines.length > recentSet.size && recentSet.has(idx)) {
      continue;
    }
    const candidate = fillBankPlaceholders(lines[idx], ball);
    if (/[{}]/.test(candidate)) continue;

    const check = validateCommentary(candidate, ball, roster);
    if (check.ok) {
      return { text: candidate, category, index: idx };
    }
  }

  // Second pass ignoring recentSet in case every unused variant failed validation.
  for (let offset = 0; offset < lines.length; offset++) {
    const idx = (baseIdx + offset) % lines.length;
    const candidate = fillBankPlaceholders(lines[idx], ball);
    if (/[{}]/.test(candidate)) continue;
    if (validateCommentary(candidate, ball, roster).ok) {
      return { text: candidate, category, index: idx };
    }
  }

  return null;
}

export { BANK_CATEGORIES };
