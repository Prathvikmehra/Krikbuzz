/**
 * PostgreSQL persistence helpers for innings_summaries.
 * Uses ON CONFLICT DO NOTHING for idempotent creation and conditional UPDATE for LLM upgrades.
 */
import { query } from '../db';
import { InningsSummaryFacts } from './facts';

export interface InningsSummaryRow {
  match_id: string;
  game_no: number;
  innings: 1 | 2;
  headline: string;
  highlights: [string, string, string];
  facts: InningsSummaryFacts;
  source: 'template' | 'llm';
  created_at: Date | string;
}

export interface InningsSummaryDto {
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  headline: string;
  highlights: [string, string, string];
  source: 'template' | 'llm';
  createdAt: string;
}

export function toInningsSummaryDto(row: InningsSummaryRow): InningsSummaryDto {
  const createdAt =
    row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
  return {
    matchId: row.match_id,
    gameNo: row.game_no,
    innings: row.innings,
    headline: row.headline,
    highlights: row.highlights,
    source: row.source,
    createdAt
  };
}

export async function insertTemplateSummary(params: {
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  headline: string;
  highlights: [string, string, string];
  facts: InningsSummaryFacts;
}): Promise<InningsSummaryDto | null> {
  const res = await query<InningsSummaryRow>(
    `INSERT INTO innings_summaries (match_id, game_no, innings, headline, highlights, facts, source)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, 'template')
     ON CONFLICT (match_id, game_no, innings) DO NOTHING
     RETURNING *`,
    [
      params.matchId,
      params.gameNo,
      params.innings,
      params.headline,
      JSON.stringify(params.highlights),
      JSON.stringify(params.facts)
    ]
  );
  return res.rows[0] ? toInningsSummaryDto(res.rows[0]) : null;
}

export async function upgradeSummaryToLlm(params: {
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  headline: string;
  highlights: [string, string, string];
}): Promise<InningsSummaryDto | null> {
  const res = await query<InningsSummaryRow>(
    `UPDATE innings_summaries
     SET source = 'llm', headline = $4, highlights = $5::jsonb
     WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND source = 'template'
     RETURNING *`,
    [
      params.matchId,
      params.gameNo,
      params.innings,
      params.headline,
      JSON.stringify(params.highlights)
    ]
  );
  return res.rows[0] ? toInningsSummaryDto(res.rows[0]) : null;
}

export async function getSummariesForMatch(
  matchId: string,
  currentGameNo: number,
  requestedGameNo?: number
): Promise<InningsSummaryDto[]> {
  if (requestedGameNo !== undefined) {
    const res = await query<InningsSummaryRow>(
      `SELECT * FROM innings_summaries
       WHERE match_id = $1 AND game_no = $2
       ORDER BY game_no ASC, innings ASC`,
      [matchId, requestedGameNo]
    );
    return res.rows.map(toInningsSummaryDto);
  }

  const minGame = Math.max(1, currentGameNo - 1);
  const res = await query<InningsSummaryRow>(
    `SELECT * FROM innings_summaries
     WHERE match_id = $1 AND game_no >= $2
     ORDER BY game_no ASC, innings ASC`,
    [matchId, minGame]
  );
  return res.rows.map(toInningsSummaryDto);
}
