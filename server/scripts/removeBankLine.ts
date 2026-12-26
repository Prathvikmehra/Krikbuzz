/**
 * Permanently blacklists a phrasebook line in bank.removed.json and deletes it from bank.generated.json.
 * Usage: npm run bank:remove -- "<exact line>"
 */
import { removePhrasebookLine } from '../src/commentary/bank';

function main(): void {
  const line = process.argv.slice(2).join(' ').trim();
  if (!line) {
    console.error('Usage: npm run bank:remove -- "<line>"');
    process.exitCode = 1;
    return;
  }

  const res = removePhrasebookLine(line);
  console.log(
    JSON.stringify({
      line,
      addedToRemovedList: res.addedToRemoved,
      deletedFromGeneratedCount: res.deletedFromBank
    })
  );
}

main();
