/**
 * Pure chat message reducer that deduplicates by id, maintains ascending order, and caps at 200 items.
 * Handles initial loads, optimistic sends/failures, and WS echoes arriving before or after HTTP acks.
 */
export interface ChatMessage {
  id: number;
  matchId: string;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
}

export type ChatFailureKind = 'blocked' | 'rate_limit' | 'transient' | 'auth';
export type ChatDraftAction = 'restore' | 'offer_restore' | 'keep';

export interface ChatFailureOutcome {
  kind: ChatFailureKind;
  removeBubble: boolean;
  draftAction: ChatDraftAction;
  allowRetry: boolean;
  allowEdit: boolean;
  allowDiscard: boolean;
  reconcileBeforeRetry: boolean;
  note: string;
  announcement: string;
}

export function failureOutcome(
  status: number,
  code: string | null | undefined,
  ownDraftIsEmpty: boolean,
  retryAfterSec?: number
): ChatFailureOutcome {
  if (status === 422 || code === 'MESSAGE_BLOCKED') {
    return {
      kind: 'blocked',
      removeBubble: true,
      draftAction: ownDraftIsEmpty ? 'restore' : 'offer_restore',
      allowRetry: false,
      allowEdit: false,
      allowDiscard: false,
      reconcileBeforeRetry: false,
      note: 'Your message was blocked: please keep chat respectful. Edit it and send again.',
      announcement: 'Message blocked'
    };
  }

  if (status === 429 || code === 'RATE_LIMITED') {
    const secs = typeof retryAfterSec === 'number' && retryAfterSec > 0 ? retryAfterSec : 5;
    return {
      kind: 'rate_limit',
      removeBubble: false,
      draftAction: 'keep',
      allowRetry: true,
      allowEdit: true,
      allowDiscard: true,
      reconcileBeforeRetry: false,
      note: `Slow down: try again in ${secs} s`,
      announcement: 'Slow down'
    };
  }

  if (status === 401 || code === 'UNAUTHORIZED') {
    return {
      kind: 'auth',
      removeBubble: true,
      draftAction: ownDraftIsEmpty ? 'restore' : 'keep',
      allowRetry: false,
      allowEdit: false,
      allowDiscard: false,
      reconcileBeforeRetry: false,
      note: 'Session expired. Please log in again.',
      announcement: 'Session expired. Please log in again.'
    };
  }

  const note =
    code === 'MODERATION_UNAVAILABLE'
      ? 'Chat is checking messages, please try again in a moment.'
      : 'Not sent due to a connection problem. You can retry, edit, or discard.';
  return {
    kind: 'transient',
    removeBubble: false,
    draftAction: 'keep',
    allowRetry: true,
    allowEdit: true,
    allowDiscard: true,
    reconcileBeforeRetry: status === 0 || status >= 500,
    note,
    announcement: 'Message not sent'
  };
}

export interface PendingChatMessage {
  clientId: string;
  matchId: string;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
  status: 'sending' | 'failed';
  errorMessage?: string;
  failureKind?: 'rate_limit' | 'transient';
  reconcileBeforeRetry?: boolean;
  sentBeforeId?: number;
}

export interface ChatState {
  messages: ChatMessage[];
  pending: PendingChatMessage[];
  lastId: number;
}

export type ChatAction =
  | { type: 'reset' }
  | { type: 'merge'; incoming: ChatMessage[] }
  | { type: 'append'; message: ChatMessage }
  | { type: 'optimistic_add'; item: Omit<PendingChatMessage, 'status'> }
  | { type: 'optimistic_ack'; clientId: string; message: ChatMessage }
  | {
      type: 'optimistic_fail';
      clientId: string;
      errorMessage: string;
      failureKind?: 'rate_limit' | 'transient';
      reconcileBeforeRetry?: boolean;
    }
  | { type: 'optimistic_remove'; clientId: string };

export function findReconcileMatch(
  messages: readonly ChatMessage[],
  userId: string,
  text: string,
  afterId = 0
): ChatMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.id > afterId && m.userId === userId && m.text === text) {
      return m;
    }
  }
  return null;
}

export const MAX_CHAT_DOM_MESSAGES = 200;

export const initialChatState: ChatState = {
  messages: [],
  pending: [],
  lastId: 0
};

function dedupeSortCap(list: ChatMessage[]): ChatMessage[] {
  const byId = new Map<number, ChatMessage>();
  for (const msg of list) {
    byId.set(msg.id, msg);
  }
  const sorted = Array.from(byId.values()).sort((a, b) => a.id - b.id);
  return sorted.slice(-MAX_CHAT_DOM_MESSAGES);
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'reset':
      return initialChatState;

    case 'merge': {
      if (action.incoming.length === 0) return state;
      const merged = dedupeSortCap([...state.messages, ...action.incoming]);
      const tailId = merged.length > 0 ? merged[merged.length - 1].id : state.lastId;
      return {
        ...state,
        messages: merged,
        lastId: Math.max(state.lastId, tailId)
      };
    }

    case 'append': {
      const msg = action.message;
      const alreadyPresent =
        msg.id <= state.lastId && state.messages.some((m) => m.id === msg.id);
      const matchIdx = state.pending.findIndex(
        (p) => p.status === 'sending' && p.userId === msg.userId && p.text === msg.text
      );
      if (alreadyPresent && matchIdx === -1) {
        return state;
      }
      const nextPending =
        matchIdx >= 0
          ? [...state.pending.slice(0, matchIdx), ...state.pending.slice(matchIdx + 1)]
          : state.pending;
      const nextMessages = alreadyPresent
        ? state.messages
        : dedupeSortCap([...state.messages, msg]);
      const tailId =
        nextMessages.length > 0 ? nextMessages[nextMessages.length - 1].id : state.lastId;
      return {
        messages: nextMessages,
        pending: nextPending,
        lastId: Math.max(state.lastId, tailId)
      };
    }

    case 'optimistic_add':
      return {
        ...state,
        pending: [...state.pending, { ...action.item, status: 'sending' }]
      };

    case 'optimistic_ack': {
      const nextPending = state.pending.filter((p) => p.clientId !== action.clientId);
      const nextMessages = dedupeSortCap([...state.messages, action.message]);
      const tailId =
        nextMessages.length > 0 ? nextMessages[nextMessages.length - 1].id : state.lastId;
      return {
        messages: nextMessages,
        pending: nextPending,
        lastId: Math.max(state.lastId, tailId)
      };
    }

    case 'optimistic_fail':
      return {
        ...state,
        pending: state.pending.map((p) =>
          p.clientId === action.clientId
            ? {
                ...p,
                status: 'failed',
                errorMessage: action.errorMessage,
                failureKind: action.failureKind,
                reconcileBeforeRetry: action.reconcileBeforeRetry
              }
            : p
        )
      };

    case 'optimistic_remove':
      return {
        ...state,
        pending: state.pending.filter((p) => p.clientId !== action.clientId)
      };
  }
}
