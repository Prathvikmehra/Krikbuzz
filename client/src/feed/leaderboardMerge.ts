/**
 * Pure helper for merging WebSocket leaderboard broadcasts into the LeaderboardTab state.
 * Replaces top entries cleanly while preserving or updating the signed-in user's row.
 */
import { LeaderboardEntry, LeaderboardResponse } from '../api';

export function mergeLeaderboardUpdate(
  current: LeaderboardResponse | null,
  incomingTop: LeaderboardEntry[],
  updatedAt: string,
  currentUserId?: string | null
): LeaderboardResponse {
  let me: LeaderboardEntry | null = current?.me ?? null;
  if (currentUserId) {
    const inTop = incomingTop.find((e) => e.userId === currentUserId);
    if (inTop) {
      me = inTop;
    }
  } else {
    me = null;
  }

  return {
    leaderboard: incomingTop,
    me,
    updatedAt
  };
}
