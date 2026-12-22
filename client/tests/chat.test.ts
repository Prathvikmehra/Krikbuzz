/**
 * Unit tests for client chatReducer, character counter, send gating, and Retry-After parsing.
 */
import { describe, expect, it } from 'vitest';
import { canSendChat, countChatChars, parseRetryAfterSeconds } from '../src/feed/chatInput';
import { ChatMessage, chatReducer, initialChatState } from '../src/feed/chatReducer';

function msg(id: number, text = `msg-${id}`): ChatMessage {
  return {
    id,
    matchId: 'demo',
    userId: 'u1',
    name: 'Fan',
    text,
    createdAt: '2026-12-22T00:00:00.000Z'
  };
}

describe('chatReducer & chatInput', () => {
  it('deduplicates by id, maintains ascending order, and caps DOM state at 200 messages', () => {
    let state = chatReducer(initialChatState, {
      type: 'merge',
      incoming: [msg(3), msg(1), msg(2), msg(2)]
    });
    expect(state.messages.map((m) => m.id)).toEqual([1, 2, 3]);
    expect(state.lastId).toBe(3);

    const bulk = Array.from({ length: 220 }, (_, i) => msg(i + 10));
    state = chatReducer(state, { type: 'merge', incoming: bulk });
    expect(state.messages).toHaveLength(200);
    expect(state.messages[0].id).toBe(30);
    expect(state.messages[199].id).toBe(229);

    const deduped = chatReducer(state, { type: 'append', message: msg(229, 'dup') });
    expect(deduped).toBe(state);
  });

  it('counts code points, gates send button, and parses Retry-After values', () => {
    expect(countChatChars('  🏏🔥  ')).toBe(2);
    expect(canSendChat('   ', false, 0)).toBe(false);
    expect(canSendChat('a'.repeat(280), false, 0)).toBe(true);
    expect(canSendChat('a'.repeat(281), false, 0)).toBe(false);
    expect(canSendChat('hello', true, 0)).toBe(false);
    expect(canSendChat('hello', false, 3)).toBe(false);

    expect(parseRetryAfterSeconds('7', undefined)).toBe(7);
    expect(parseRetryAfterSeconds(null, 2300)).toBe(3);
  });
});
