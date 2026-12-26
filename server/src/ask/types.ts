/**
 * Shared TypeScript types for the expanded grounded Ask-the-match pipeline.
 * Defines all 33 closed intents, structured facts, prediction-refusal flag, and API response shape.
 */
export const ASK_INTENTS = [
  'current_score',
  'match_status',
  'who_is_batting',
  'who_is_on_strike',
  'who_is_bowling',
  'top_scorer',
  'top_wicket_taker',
  'best_player',
  'highest_score',
  'batter_stats',
  'strike_rate',
  'bowler_stats',
  'economy',
  'last_wicket',
  'last_ball',
  'over_runs',
  'run_rate',
  'required_rate',
  'target',
  'runs_needed',
  'balls_remaining',
  'wickets_down',
  'partnership',
  'extras',
  'fours_count',
  'sixes_count',
  'boundaries',
  'dot_balls',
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
  isPredictionRefusal?: boolean;
}

export interface Facts {
  intent: AskIntent;
  gameNo: number;
  basedOn: string;
  isEmpty: boolean;
  refusalReason?: string;
  isPredictionRefusal?: boolean;
  questionTokens?: string[];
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
