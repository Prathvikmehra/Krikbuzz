/**
 * Builds the grounded prompt for single-ball AI commentary without leaking running totals or match context.
 * Only delivery-local fields are serialized so the LLM cannot invent scores, milestones, or other players.
 */
import { BallDto } from '../domain/types';
import { LlmRequest } from '../llm/types';

export const COMMENTARY_SYSTEM_PROMPT =
  'You write ONE short line (max 20 words) of live cricket commentary for the single delivery described in the JSON. ' +
  'Use only facts present in the JSON. Do not mention any other player, team, score, total, milestone, record, statistic, target or prediction. ' +
  'No hashtags. At most one emoji. Output plain text only.';

export function buildCommentaryPrompt(ball: BallDto): LlmRequest {
  const payload = {
    over: `${ball.over}.${ball.delivery}`,
    bowler: ball.bowler,
    batter: ball.batter,
    runsBat: ball.runsBat,
    extraType: ball.extraType,
    extraRuns: ball.extraRuns,
    wicket: ball.wicket,
    wicketKind: ball.wicketKind,
    playerOut: ball.playerOut
  };

  return {
    system: COMMENTARY_SYSTEM_PROMPT,
    user: JSON.stringify(payload),
    json: false,
    maxTokens: 256,
    timeoutMs: 2000
  };
}
