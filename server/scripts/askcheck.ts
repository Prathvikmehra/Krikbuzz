/**
 * Real-provider diagnostic script running AskService against the live PostgreSQL dev database.
 * Requires --real, persists attempts to llm_usage, and prints per-lane usage delta after the run.
 */
import { AskService } from '../src/ask/service';
import { loadConfig } from '../src/config';
import { createLlmRouterFromConfig } from '../src/llm/router';
import {
  closeScriptDb,
  openScriptUsageStore,
  printUsageDelta,
  snapshotRouterCalls
} from './scriptHelpers';

async function main(): Promise<void> {
  const isReal = process.argv.includes('--real');
  process.env.LLM_ENABLED = isReal ? 'true' : 'false';
  const config = loadConfig();
  const question = process.argv
    .slice(2)
    .filter((arg) => arg !== '--real')
    .join(' ')
    .trim();
  if (!question) {
    console.error('Usage: npm run askcheck -- [--real] "<question>"');
    process.exitCode = 1;
    return;
  }

  const { dbConnected, usageStore } = await openScriptUsageStore(config);
  try {
    const router = createLlmRouterFromConfig(config, usageStore);
    await router.initPersistence();
    const before = snapshotRouterCalls(router);
    const service = new AskService(router);
    const diag = await service.runWithDiagnostics('demo', question);

    console.log(
      JSON.stringify(
        {
          question,
          intent: diag.response.intent,
          matchedBy: diag.matchedBy,
          grounded: diag.response.grounded,
          refused: diag.response.refused,
          basedOn: diag.response.basedOn,
          usedClassifierLlm: diag.usedClassifierLlm,
          usedPhraserLlm: diag.usedPhraserLlm,
          validatorOk: diag.validatorOk,
          validatorReason: diag.validatorReason ?? null,
          templateAnswer: diag.templateAnswer,
          finalAnswer: diag.response.answer
        },
        null,
        2
      )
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
