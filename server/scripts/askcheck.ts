/**
 * Real-provider diagnostic script running AskService against the live PostgreSQL dev database.
 * Usage: npm run askcheck -- "<question>" (prints intent, LLM usage, facts, template, and final answer).
 */
import path from 'path';
import dotenv from 'dotenv';
import { AskService } from '../src/ask/service';
import { loadConfig } from '../src/config';
import { closeDb, initDb } from '../src/db';
import { createLlmRouterFromConfig } from '../src/llm/router';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

async function main(): Promise<void> {
  const question = process.argv.slice(2).join(' ').trim();
  if (!question) {
    console.error('Usage: npm run askcheck -- "<question>"');
    process.exit(1);
  }

  const config = loadConfig();
  initDb(config.DATABASE_URL);

  try {
    const router = createLlmRouterFromConfig(config);
    const service = new AskService(router);
    const diag = await service.runWithDiagnostics('demo', question);

    console.log(
      JSON.stringify(
        {
          question,
          intent: diag.response.intent,
          grounded: diag.response.grounded,
          refused: diag.response.refused,
          basedOn: diag.response.basedOn,
          usedClassifierLlm: diag.usedClassifierLlm,
          usedPhraserLlm: diag.usedPhraserLlm,
          validatorOk: diag.validatorOk,
          validatorReason: diag.validatorReason ?? null,
          templateAnswer: diag.templateAnswer,
          finalAnswer: diag.response.answer,
          facts: {
            ...diag.facts,
            allowedNumbers: Array.from(diag.facts.allowedNumbers),
            allowedNames: Array.from(diag.facts.allowedNames)
          }
        },
        null,
        2
      )
    );
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
