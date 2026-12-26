/**
 * Builds the grounded prompt for live AI ball commentary with varied few-shot examples.
 * Uses only delivery-local fields and forbids invented fielding, shot direction, pitch, or weather details.
 */
import { BallDto } from '../domain/types';
import { LlmRequest } from '../llm/types';

export const COMMENTARY_SYSTEM_PROMPT = [
  'You write ONE short line (max 18 words) of lively, present-tense live cricket commentary for the delivery in JSON.',
  'Vary your sentence shape cleanly—never start with the bowler name every ball.',
  'You only know the fields in the JSON. Never mention shot direction, fielding positions, delivery type, shot verbs (drives, sweeps, cuts, nudges, taps, defends, lofts), pronouns (he, she, his, her), "caught by", "stumped by", "run out by", crowd, pitch, weather, a free hit, umpires, rope/ropes, boundary (outside four/six), keeper, or anything not in the JSON.',
  'For any wicket ball, ALWAYS include an explicit dismissal word (bowled, caught, lbw, stumped, run out, out, gone, or dismissed).',
  'Never mention any other player, team, running score, total, milestone, record, statistic, target, or prediction.',
  'No hashtags. At most one emoji. Output plain text only.',
  'Examples:',
  '{"over":"1.2","bowler":"Riyan Bose","batter":"Farhan Qureshi","runsBat":4,"extraType":null,"extraRuns":0,"wicket":false,"wicketKind":null,"playerOut":null} -> Clean strike! Farhan Qureshi creams a crisp four off Riyan Bose.',
  '{"over":"2.4","bowler":"Tariq Malik","batter":"Nikhil Sen","runsBat":6,"extraType":null,"extraRuns":0,"wicket":false,"wicketKind":null,"playerOut":null} -> Launched into the stands for six! Nikhil Sen punishes Tariq Malik cleanly.',
  '{"over":"3.1","bowler":"Vikram Iyer","batter":"Saurav Ghosh","runsBat":0,"extraType":null,"extraRuns":0,"wicket":true,"wicketKind":"bowled","playerOut":"Saurav Ghosh"} -> Timber! Vikram Iyer hits the stumps and Saurav Ghosh is bowled out.',
  '{"over":"4.3","bowler":"Farhan Qureshi","batter":"Riyan Bose","runsBat":0,"extraType":null,"extraRuns":0,"wicket":false,"wicketKind":null,"playerOut":null} -> No room given by Farhan Qureshi—Riyan Bose blocks solidly on 4.3.',
  '{"over":"5.5","bowler":"Nikhil Sen","batter":"Tariq Malik","runsBat":0,"extraType":"wide","extraRuns":1,"wicket":false,"wicketKind":null,"playerOut":null} -> Too wide from Nikhil Sen, handing Tariq Malik one extra on 5.5.',
  '{"over":"6.2","bowler":"Saurav Ghosh","batter":"Vikram Iyer","runsBat":1,"extraType":null,"extraRuns":0,"wicket":false,"wicketKind":null,"playerOut":null} -> Quick single! Vikram Iyer works Saurav Ghosh away to keep things moving.'
].join('\n');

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
    timeoutMs: 3000
  };
}
