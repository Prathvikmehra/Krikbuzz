/**
 * Shared TypeScript types for the grounded Ask-the-match pipeline.
 * Defines the closed intent enum, structured facts container, and HTTP response payload.
 */
export const ASK_INTENTS = [
  'current_score',
  'who_is_batting',
  'who_is_bowling',
  'top_scorer',
  'top_wicket_taker',
  'batter_stats',
  'bowler_stats',
  'last_wicket',
  'last_ball',
  'over_runs',
  'run_rate',
  'required_rate',
  'target',
  'extras',
  'fours_count',
  'sixes_count',
  'match_result',
  'fall_of_wickets',
  'innings_summary',
  'prediction_leaderboard_top',
  'unsupported'
] as const;

export type AskIntent = (typeof ASK_INTENTS)[number];
export type AskScope = 'current' | 'all';

export interface AskParams {
  innings?: 1 | 2;
  scope?: AskScope;
  over?: number;
  player?: string;
}

export interface AskClassification {
  intent: AskIntent;
  params: AskParams;
}

export interface Facts {
  intent: AskIntent;
  gameNo: number;
  basedOn: string;
  isEmpty: boolean;
  refusalReason?: string;
  ambiguousCandidates?: string[];
  data: Record<string, unknown>;
  allowedNumbers: Set<string>;
  allowedNames: Set<string>;
}

export interface AskResponse {
  answer: string;
  intent: AskIntent;
  grounded: boolean;
  refused: boolean;
  basedOn: string;
}
