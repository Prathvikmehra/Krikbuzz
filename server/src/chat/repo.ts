/**
 * PostgreSQL repository for persisted match chat messages and 2000-row per-match retention pruning.
 * Maps snake_case rows into the canonical ChatMessageDto returned by REST and roomBus.
 */
import { query } from '../db';

export interface ChatMessageRow {
  id: string | number;
  match_id: string;
  user_id: string;
  user_name: string;
  text: string;
  moderation: 'passed' | 'rules_only';
  created_at: Date | string;
}

export interface ChatMessageDto {
  id: number;
  matchId: string;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
}

const RETENTION_PER_MATCH = 2000;

export function toChatMessageDto(row: ChatMessageRow): ChatMessageDto {
  return {
    id: Number(row.id),
    matchId: row.match_id,
    userId: row.user_id,
    name: row.user_name,
    text: row.text,
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at)
  };
}

export async function insertChatMessage(input: {
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  moderation: 'passed' | 'rules_only';
}): Promise<ChatMessageDto> {
  const res = await query<ChatMessageRow>(
    `INSERT INTO chat_messages (match_id, user_id, user_name, text, moderation)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [input.matchId, input.userId, input.userName, input.text, input.moderation]
  );
  const row = res.rows[0];
  const insertedId = Number(row.id);

  // Prune cheaply every 100th insert so each match keeps at most 2000 recent messages.
  if (insertedId % 100 === 0) {
    await query(
      `DELETE FROM chat_messages
       WHERE match_id = $1
         AND id < COALESCE(
           (SELECT id FROM chat_messages WHERE match_id = $1 ORDER BY id DESC OFFSET $2 LIMIT 1),
           0
         )`,
      [input.matchId, RETENTION_PER_MATCH - 1]
    );
  }

  return toChatMessageDto(row);
}

export async function getChatMessagesSince(
  matchId: string,
  sinceId: number,
  limit: number
): Promise<ChatMessageDto[]> {
  const res = await query<ChatMessageRow>(
    `SELECT * FROM chat_messages
     WHERE match_id = $1 AND id > $2
     ORDER BY id ASC
     LIMIT $3`,
    [matchId, sinceId, limit]
  );
  return res.rows.map(toChatMessageDto);
}

export async function getLatestChatMessages(
  matchId: string,
  limit: number
): Promise<ChatMessageDto[]> {
  const res = await query<ChatMessageRow>(
    `SELECT * FROM (
       SELECT * FROM chat_messages
       WHERE match_id = $1
       ORDER BY id DESC
       LIMIT $2
     ) sub
     ORDER BY id ASC`,
    [matchId, limit]
  );
  return res.rows.map(toChatMessageDto);
}

export async function getLatestChatId(matchId: string): Promise<number> {
  const res = await query<{ latest_id: string | number }>(
    'SELECT COALESCE(MAX(id), 0) AS latest_id FROM chat_messages WHERE match_id = $1',
    [matchId]
  );
  return Number(res.rows[0]?.latest_id ?? 0);
}
