/**
 * Diagnostic script printing every phrasebook category, its line count, validation status, and lines.
 * Usage: npm run bank:review (inspect hand edits or generated output before committing).
 */
import { loadCommentaryBank } from '../src/commentary/bank';
import { validateBankLine } from '../src/commentary/bankValidate';
import { BANK_CATEGORIES } from '../src/commentary/categories';

function main(): void {
  const bank = loadCommentaryBank(true);
  if (!bank) {
    console.error('Could not find bank.generated.json');
    process.exitCode = 1;
    return;
  }

  console.log(`Bank v${bank.version} | model=${bank.model} | generatedAt=${bank.generatedAt}\n`);
  let totalInvalid = 0;

  for (const cat of BANK_CATEGORIES) {
    const lines = bank.categories[cat] ?? [];
    console.log(`=== ${cat} (${lines.length} lines) ===`);
    for (let i = 0; i < lines.length; i++) {
      const check = validateBankLine(lines[i], cat);
      const status = check.ok ? 'OK' : `INVALID(${check.reason})`;
      if (!check.ok) totalInvalid += 1;
      console.log(`  [${i + 1}] ${status} ${lines[i]}`);
    }
    console.log('');
  }

  if (totalInvalid > 0) {
    console.error(`Found ${totalInvalid} invalid line(s).`);
    process.exitCode = 1;
  }
}

main();
