/**
 * Pure chat message reducer that deduplicates by id, maintains ascending order, and caps at 200 items.
 * Handles initial loads, reconnect catch-up batches, and live roomBus chat deliveries.
 */
export interface ChatMessage {
  id: number;
  matchId: string;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
}

export interface ChatState {
  messages: ChatMessage[];
  lastId: number;
}

export type ChatAction =
  | { type: 'reset' }
  | { type: 'merge'; incoming: ChatMessage[] }
  | { type: 'append'; message: ChatMessage };

export const MAX_CHAT_DOM_MESSAGES = 200;

export const initialChatState: ChatState = {
  messages: [],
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
  if (action.type === 'reset') {
    return initialChatState;
  }

  if (action.type === 'merge') {
    if (action.incoming.length === 0) return state;
    const merged = dedupeSortCap([...state.messages, ...action.incoming]);
    const tailId = merged.length > 0 ? merged[merged.length - 1].id : state.lastId;
    return {
      messages: merged,
      lastId: Math.max(state.lastId, tailId)
    };
  }

  const msg = action.message;
  if (msg.id <= state.lastId && state.messages.some((m) => m.id === msg.id)) {
    return state;
  }
  const next = dedupeSortCap([...state.messages, msg]);
  const tailId = next.length > 0 ? next[next.length - 1].id : state.lastId;
  return {
    messages: next,
    lastId: Math.max(state.lastId, tailId)
  };
}
