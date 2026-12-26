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

  it('handles optimistic sends, WS echo arriving before OR after HTTP ack without dupes, and failure states', () => {
    // Case A: HTTP 201 ack arrives BEFORE WS echo -> stored replaces pending, WS echo ignored cleanly
    let state = chatReducer(initialChatState, {
      type: 'optimistic_add',
      item: {
        clientId: 'tmp-1',
        matchId: 'demo',
        userId: 'u1',
        name: 'Fan',
        text: 'What a six!',
        createdAt: '2026-12-26T00:00:00.000Z'
      }
    });
    expect(state.pending).toHaveLength(1);
    expect(state.pending[0].status).toBe('sending');

    const stored1 = msg(50, 'What a six!');
    state = chatReducer(state, { type: 'optimistic_ack', clientId: 'tmp-1', message: stored1 });
    expect(state.pending).toHaveLength(0);
    expect(state.messages.map((m) => m.id)).toEqual([50]);

    const afterWs1 = chatReducer(state, { type: 'append', message: stored1 });
    expect(afterWs1).toBe(state);
    expect(afterWs1.messages).toHaveLength(1);

    // Case B: WS echo arrives BEFORE HTTP 201 ack -> pending removed & confirmed added, ack dedupes cleanly
    state = chatReducer(state, {
      type: 'optimistic_add',
      item: {
        clientId: 'tmp-2',
        matchId: 'demo',
        userId: 'u1',
        name: 'Fan',
        text: 'Second cheer!',
        createdAt: '2026-12-26T00:00:01.000Z'
      }
    });
    expect(state.pending).toHaveLength(1);

    const stored2 = msg(51, 'Second cheer!');
    state = chatReducer(state, { type: 'append', message: stored2 });
    expect(state.pending).toHaveLength(0);
    expect(state.messages.map((m) => m.id)).toEqual([50, 51]);

    state = chatReducer(state, { type: 'optimistic_ack', clientId: 'tmp-2', message: stored2 });
    expect(state.pending).toHaveLength(0);
    expect(state.messages.map((m) => m.id)).toEqual([50, 51]);

    // Case C: Failure preserves draft text on failed item and supports Retry removal
    state = chatReducer(state, {
      type: 'optimistic_add',
      item: {
        clientId: 'tmp-3',
        matchId: 'demo',
        userId: 'u1',
        name: 'Fan',
        text: 'Blocked or slow',
        createdAt: '2026-12-26T00:00:02.000Z'
      }
    });
    state = chatReducer(state, {
      type: 'optimistic_fail',
      clientId: 'tmp-3',
      errorMessage: 'Slow down: try again in 5 s'
    });
    expect(state.pending).toHaveLength(1);
    expect(state.pending[0]).toMatchObject({
      clientId: 'tmp-3',
      status: 'failed',
      text: 'Blocked or slow',
      errorMessage: 'Slow down: try again in 5 s'
    });

    state = chatReducer(state, { type: 'optimistic_remove', clientId: 'tmp-3' });
    expect(state.pending).toHaveLength(0);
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
