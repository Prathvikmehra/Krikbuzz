/**
 * Shared TypeScript types for cricket balls, scorecards, match state, and API DTOs.
 * Keeps domain logic, database rows, and HTTP JSON contracts strictly typed with zero `any`.
 */
export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';
export type WicketKind = 'bowled' | 'caught' | 'lbw' | 'runout' | 'stumped';
export type InningsStatus = 'in_progress' | 'all_out' | 'overs_done' | 'target_reached';
export type MatchStatus = 'upcoming' | 'live' | 'completed';
export type UserRole = 'fan' | 'admin';
export type CommentarySource = 'template' | 'llm' | 'bank';

export interface BallInput {
  innings: 1 | 2;
  over: number;          // 1-based
  delivery: number;      // 1-based, counts every delivery in the over
  batter: string;
  nonStriker: string;
  bowler: string;
  runsBat: number;       // runs off the bat (a no-ball's bat runs go here)
  extraType: ExtraType | null;
  extraRuns: number;     // wide: 1 penalty + runs run; noball: always exactly 1; bye/legbye: runs run
  wicket: boolean;
  wicketKind: WicketKind | null;
  playerOut: string | null;
}

export interface ExtrasSummary {
  wides: number;
  noBalls: number;
  byes: number;
  legByes: number;
  total: number;
}

export interface BatterLine {
  name: string;
  runs: number;
  ballsFaced: number;
  fours: number;
  sixes: number;
  out: boolean;
  wicketKind: WicketKind | null;
  strikeRate: number;
}

export interface BowlerLine {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  economy: number;
}

export interface FallOfWicket {
  wicket: number;
  runs: number;
  player: string;
  over: string;
}

export interface OverSummary {
  over: number;
  ballsInOver: number;
  runsInOver: number;
}

export interface InningsScore {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: ExtrasSummary;
  status: InningsStatus;
  battingCard: BatterLine[];
  bowlingCard: BowlerLine[];
  fallOfWickets: FallOfWicket[];
  currentOver: OverSummary;
}

export interface MatchResult {
  winner: string | null;
  text: string;
}

export interface MatchState {
  innings1: InningsScore;
  innings2: InningsScore | null;
  target: number | null;
  currentInnings: 1 | 2;
  gameComplete: boolean;
  result: MatchResult | null;
}

export interface BallScoreSnapshot {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
}

export interface BallDto {
  type: 'ball';
  seq: number;
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  over: number;
  delivery: number;
  legal: boolean;
  batter: string;
  nonStriker: string;
  bowler: string;
  runsBat: number;
  extraType: ExtraType | null;
  extraRuns: number;
  totalRuns: number;
  wicket: boolean;
  wicketKind: WicketKind | null;
  playerOut: string | null;
  commentary: string | null;
  commentarySource: CommentarySource | null;
  ts: string;
  score: BallScoreSnapshot;
}

export interface BallRow {
  match_id: string;
  seq: string | number;
  game_no: number;
  innings: 1 | 2;
  over_no: number;
  delivery: number;
  legal: boolean;
  batter: string;
  non_striker: string;
  bowler: string;
  runs_bat: number;
  extra_type: ExtraType | null;
  extra_runs: number;
  total_runs: number;
  wicket: boolean;
  wicket_kind: WicketKind | null;
  player_out: string | null;
  inn_runs: number;
  inn_wickets: number;
  inn_legal: number;
  commentary: string | null;
  commentary_source: CommentarySource | null;
  created_at: Date | string;
}

export interface MatchRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  status: MatchStatus;
  overs_limit: number;
  is_simulated: boolean;
  sim_running: boolean;
  sim_paused_at?: Date | string | null;
  current_game_no: number;
  last_seq: string | number;
  starts_at: Date | string | null;
  created_at: Date | string;
}

export interface UserPublic {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}
