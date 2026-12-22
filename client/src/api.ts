/**
 * Typed HTTP API client with an 8-second abort timeout and structured ApiError handling.
 * Fetches match lists and full match state snapshots from the backend REST endpoints.
 */
import { BallDto, MatchState, MatchStatus } from '@domain/types';

export interface MatchSummary {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: MatchStatus;
  oversLimit: number;
  startsAt: string | null;
  score?: {
    runs: number;
    wickets: number;
    legalBalls: number;
    overs: string;
    runRate: number;
  };
}

export interface MatchDetail {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: MatchStatus;
  oversLimit: number;
  isSimulated: boolean;
  simRunning: boolean;
  currentGameNo: number;
  lastSeq: number;
  startsAt: string | null;
}

export interface MatchStateResponse {
  match: MatchDetail;
  gameNo: number;
  battingFirst: string;
  battingSecond: string;
  state: MatchState;
  recentBalls: BallDto[];
  gameBalls: BallDto[];
  latestSeq: number;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function fetchJson<T>(url: string, timeoutMs = 8000): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      cache: 'no-store',
      signal: controller.signal
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const errObj =
        typeof parsed === 'object' &&
        parsed !== null &&
        'error' in parsed &&
        typeof (parsed as { error?: unknown }).error === 'object'
          ? (parsed as { error: { code?: string; message?: string } }).error
          : null;
      throw new ApiError(
        res.status,
        errObj?.code ?? 'HTTP_ERROR',
        errObj?.message ?? `Request failed (${res.status})`
      );
    }

    return parsed as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError(0, 'TIMEOUT', 'Request timed out');
    }
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach server');
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchMatches(): Promise<MatchSummary[]> {
  const data = await fetchJson<{ matches: MatchSummary[] }>('/api/matches');
  return data.matches;
}

export async function fetchMatchState(matchId: string): Promise<MatchStateResponse> {
  return fetchJson<MatchStateResponse>(`/api/matches/${encodeURIComponent(matchId)}/state`);
}
