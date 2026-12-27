/**
 * Typed HTTP API client with an 8-second abort timeout, auth support, and automatic 401 logout hook.
 * Covers matches, auth (signup/login/me), over predictions, and match leaderboards.
 */
import { Bucket, PredictionStatus } from '@domain/predictions';
import { BallDto, MatchState, MatchStatus, UserPublic } from '@domain/types';
import { ChatMessage } from './feed/chatReducer';
import { parseSwCacheHeaders, SwCacheMeta } from './pwa/state';

export type { SwCacheMeta };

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

export interface AuthResponse {
  token: string;
  user: UserPublic;
}

export interface OpenOverInfo {
  gameNo: number;
  innings: 1 | 2;
  over: number;
}

export interface PredictionItem {
  id: number;
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  over: number;
  bucket: Bucket;
  status: PredictionStatus;
  actualRuns: number | null;
  points: number;
  createdAt: string;
  scoredAt: string | null;
}

export interface OpenPredictionResponse {
  open: OpenOverInfo | null;
  myPrediction: PredictionItem | null;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  score: number;
  predictions: number;
  correct: number;
}

export interface LeaderboardResponse {
  leaderboard: LeaderboardEntry[];
  me: LeaderboardEntry | null;
  updatedAt: string;
}

export interface AskResponse {
  answer: string;
  intent: string;
  grounded: boolean;
  refused: boolean;
  basedOn: string;
}

export interface InningsSummaryItem {
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  headline: string;
  highlights: [string, string, string];
  source: 'template' | 'llm';
  createdAt?: string;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly retryAfterHeader?: string | null,
    public readonly details?: { retryAfterMs?: number; category?: string }
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

async function fetchJsonWithMeta<T>(
  url: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
    timeoutMs?: number;
  } = {}
): Promise<{ data: T; cacheMeta: SwCacheMeta }> {
  const { method = 'GET', body, token, timeoutMs = 8000 } = options;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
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
      if (res.status === 401 && token && unauthorizedHandler) {
        unauthorizedHandler();
      }
      const errObj =
        typeof parsed === 'object' &&
        parsed !== null &&
        'error' in parsed &&
        typeof (parsed as { error?: unknown }).error === 'object'
          ? (parsed as {
              error: {
                code?: string;
                message?: string;
                details?: { retryAfterMs?: number; category?: string };
              };
            }).error
          : null;
      throw new ApiError(
        res.status,
        errObj?.code ?? 'HTTP_ERROR',
        errObj?.message ?? `Request failed (${res.status})`,
        res.headers.get('retry-after'),
        errObj?.details
      );
    }

    return {
      data: parsed as T,
      cacheMeta: parseSwCacheHeaders(res.headers)
    };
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

async function fetchJson<T>(
  url: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
    timeoutMs?: number;
  } = {}
): Promise<T> {
  const { data } = await fetchJsonWithMeta<T>(url, options);
  return data;
}

export async function fetchMatchesWithMeta(): Promise<{
  matches: MatchSummary[];
  cacheMeta: SwCacheMeta;
}> {
  const { data, cacheMeta } = await fetchJsonWithMeta<{ matches: MatchSummary[] }>('/api/matches');
  return { matches: data.matches, cacheMeta };
}

export async function fetchMatches(): Promise<MatchSummary[]> {
  const { matches } = await fetchMatchesWithMeta();
  return matches;
}

export async function fetchMatchStateWithMeta(matchId: string): Promise<{
  data: MatchStateResponse;
  cacheMeta: SwCacheMeta;
}> {
  return fetchJsonWithMeta<MatchStateResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/state`
  );
}

export async function fetchMatchState(matchId: string): Promise<MatchStateResponse> {
  const { data } = await fetchMatchStateWithMeta(matchId);
  return data;
}

export async function signupApi(
  email: string,
  password: string,
  name: string
): Promise<AuthResponse> {
  return fetchJson<AuthResponse>('/api/auth/signup', {
    method: 'POST',
    body: { email, password, name }
  });
}

export async function loginApi(email: string, password: string): Promise<AuthResponse> {
  return fetchJson<AuthResponse>('/api/auth/login', {
    method: 'POST',
    body: { email, password }
  });
}

export async function fetchMe(token: string): Promise<{ user: UserPublic }> {
  return fetchJson<{ user: UserPublic }>('/api/auth/me', { token });
}

export async function fetchOpenPrediction(
  matchId: string,
  token?: string | null
): Promise<OpenPredictionResponse> {
  return fetchJson<OpenPredictionResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/predictions/open`,
    { token }
  );
}

export async function submitPrediction(
  matchId: string,
  token: string,
  body: { innings: 1 | 2; over: number; bucket: Bucket }
): Promise<{ prediction: PredictionItem }> {
  return fetchJson<{ prediction: PredictionItem }>(
    `/api/matches/${encodeURIComponent(matchId)}/predictions`,
    { method: 'POST', token, body }
  );
}

export async function fetchMyPredictions(
  matchId: string,
  token: string,
  limit = 20
): Promise<{ predictions: PredictionItem[] }> {
  return fetchJson<{ predictions: PredictionItem[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/predictions/mine?limit=${limit}`,
    { token }
  );
}

export async function fetchLeaderboard(
  matchId: string,
  token?: string | null,
  limit = 20
): Promise<LeaderboardResponse> {
  return fetchJson<LeaderboardResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/leaderboard?limit=${limit}`,
    { token }
  );
}

export async function fetchChatMessages(
  matchId: string,
  opts: { since?: number; limit?: number } = {}
): Promise<{ messages: ChatMessage[]; latestId: number }> {
  const params = new URLSearchParams();
  if (opts.since !== undefined) params.set('since', String(opts.since));
  if (opts.limit !== undefined) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return fetchJson<{ messages: ChatMessage[]; latestId: number }>(
    `/api/matches/${encodeURIComponent(matchId)}/chat${qs ? `?${qs}` : ''}`
  );
}

export async function sendChatMessage(
  matchId: string,
  token: string,
  text: string
): Promise<{ message: ChatMessage }> {
  return fetchJson<{ message: ChatMessage }>(
    `/api/matches/${encodeURIComponent(matchId)}/chat`,
    { method: 'POST', token, body: { text } }
  );
}

export async function fetchAskSuggestions(matchId: string): Promise<{ suggestions: string[] }> {
  return fetchJson<{ suggestions: string[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/ask/suggestions`
  );
}

export async function askMatchQuestion(
  matchId: string,
  question: string,
  token?: string | null
): Promise<AskResponse> {
  return fetchJson<AskResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/ask`,
    { method: 'POST', token, body: { question } }
  );
}

export async function fetchMatchSummaries(
  matchId: string,
  gameNo?: number
): Promise<{ summaries: InningsSummaryItem[] }> {
  const qs = gameNo !== undefined ? `?gameNo=${gameNo}` : '';
  return fetchJson<{ summaries: InningsSummaryItem[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/summaries${qs}`
  );
}

export interface PushConfigResponse {
  enabled: boolean;
  publicKey: string | null;
}

export async function fetchPushConfig(): Promise<PushConfigResponse> {
  return fetchJson<PushConfigResponse>('/api/push/config');
}

export async function subscribePush(
  matchId: string,
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  token?: string | null
): Promise<{ ok: boolean }> {
  return fetchJson<{ ok: boolean }>('/api/push/subscribe', {
    method: 'POST',
    token,
    body: { matchId, subscription }
  });
}

export async function unsubscribePush(endpoint: string): Promise<{ ok: boolean }> {
  return fetchJson<{ ok: boolean }>('/api/push/subscribe', {
    method: 'DELETE',
    body: { endpoint }
  });
}

export async function sendTestPush(endpoint: string): Promise<{ ok: boolean }> {
  return fetchJson<{ ok: boolean }>('/api/push/test', {
    method: 'POST',
    body: { endpoint }
  });
}

export interface AdminOverviewMatch {
  id: string;
  title: string;
  status: MatchStatus;
  isSimulated: boolean;
  simRunning: boolean;
  gameNo: number;
  latestSeq: number;
  lastBallAt: string | null;
  pausedAt: string | null;
  autoResumeAt: string | null;
}

export interface AdminLlmLaneStatus {
  id: string;
  usedToday: number;
  capToday: number;
  circuit: string;
}

export interface AdminLlmPurposeStatus {
  name: string;
  usedToday: number;
  capToday: number;
}

export interface AdminLlmStatus {
  enabled: boolean;
  lanes: AdminLlmLaneStatus[];
  purposes: AdminLlmPurposeStatus[];
  latency?: {
    moderation?: { count: number; p50Ms: number; p95Ms: number; lastLane: string | null };
  };
}

export interface AdminOverviewCounts {
  usersByRole: { fan: number; admin: number };
  chatMessages: number;
  predictions: number;
  scoredPredictions: number;
  pushSubscriptions: number;
  moderationBlocks24h: number;
  balls: number;
}

export interface AdminOverviewResponse {
  generatedAt: string;
  matches: AdminOverviewMatch[];
  counts: AdminOverviewCounts;
  boost: { active: boolean; until: string | null };
  llm: AdminLlmStatus;
  instance: {
    id: string;
    count: number;
    leader: boolean;
    redis: 'connected' | 'down' | 'disabled';
    wsConnections: number;
  };
  build: { commit: string; startedAt: string };
}

export interface PublicStatusResponse {
  status: string;
  build: { commit: string; startedAt: string };
  instanceId: string;
  instanceCount: number;
  uptimeSeconds: number;
  redis: 'connected' | 'down' | 'disabled';
  leader: boolean;
  wsConnections: number;
  rooms: Record<string, { clients: number; ringLastSeq: number | null }>;
  llm: AdminLlmStatus;
  chat: { sendLatency: { count: number; p50Ms: number; p95Ms: number } };
  boost: { active: boolean; until: string | null };
}

export interface AdminModerationEntry {
  id: number;
  createdAt: string;
  matchId: string | null;
  layer: 'rules' | 'llm';
  category: string | null;
  excerpt: string;
  userName: string | null;
}

export interface AdminUserSummaryItem {
  id: string;
  name: string;
  emailMasked: string;
  role: 'fan' | 'admin';
  createdAt: string;
  chatCount: number;
  predictionCount: number;
}

export interface AdminAuditEntryItem {
  id: number;
  createdAt: string;
  adminName: string;
  action: string;
  params: Record<string, unknown>;
}

export async function fetchPublicStatus(): Promise<PublicStatusResponse> {
  return fetchJson<PublicStatusResponse>('/api/status');
}

export async function fetchAdminOverview(token: string): Promise<AdminOverviewResponse> {
  return fetchJson<AdminOverviewResponse>('/api/admin/overview', { token });
}

export async function fetchAdminModerationLog(
  token: string,
  limit = 50
): Promise<{ entries: AdminModerationEntry[] }> {
  return fetchJson<{ entries: AdminModerationEntry[] }>(
    `/api/admin/moderation-log?limit=${limit}`,
    { token }
  );
}

export async function fetchAdminUsers(
  token: string,
  limit = 50
): Promise<{ users: AdminUserSummaryItem[] }> {
  return fetchJson<{ users: AdminUserSummaryItem[] }>(`/api/admin/users?limit=${limit}`, {
    token
  });
}

export async function fetchAdminAudit(
  token: string,
  limit = 30
): Promise<{ entries: AdminAuditEntryItem[] }> {
  return fetchJson<{ entries: AdminAuditEntryItem[] }>(`/api/admin/audit?limit=${limit}`, {
    token
  });
}

export async function adminSimulateAction(
  token: string,
  matchId: string,
  action: 'tick' | 'start' | 'stop' | 'reset'
): Promise<{ ok: boolean; action: string; latestSeq: number }> {
  return fetchJson<{ ok: boolean; action: string; latestSeq: number }>(
    `/api/matches/${encodeURIComponent(matchId)}/simulate`,
    { method: 'POST', token, body: { action } }
  );
}

export async function adminStartCommentaryBoost(
  token: string,
  minutes: number
): Promise<{ boost: { active: boolean; until: string | null } }> {
  return fetchJson<{ boost: { active: boolean; until: string | null } }>(
    '/api/admin/commentary-boost',
    { method: 'POST', token, body: { minutes } }
  );
}

export async function adminCancelCommentaryBoost(
  token: string
): Promise<{ boost: { active: boolean; until: string | null } }> {
  return fetchJson<{ boost: { active: boolean; until: string | null } }>(
    '/api/admin/commentary-boost',
    { method: 'DELETE', token }
  );
}
