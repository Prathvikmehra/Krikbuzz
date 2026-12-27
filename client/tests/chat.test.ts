/**
 * Unit tests for chatReducer, failureOutcome matrix, reconcile matching, character counter, and Retry-After parsing.
 */
import { describe, expect, it } from 'vitest';
import { canSendChat, countChatChars, parseRetryAfterSeconds } from '../src/feed/chatInput';
import {
  ChatMessage,
  chatReducer,
  failureOutcome,
  findReconcileMatch,
  initialChatState
} from '../src/feed/chatReducer';

function msg(id: number, text = `msg-${id}`, userId = 'u1'): ChatMessage {
  return {
    id,
    matchId: 'demo',
    userId,
    name: 'Fan',
    text,
    createdAt: '2026-12-22T00:00:00.000Z'
  };
}

describe('chat/failureOutcome matrix', () => {
  it('handles 422, 429, 500, 503, network (0), and 401 across empty and non-empty drafts', () => {
    // 422 MESSAGE_BLOCKED: removes bubble, no Retry, restores empty draft or offers button on non-empty
    const bEmpty = failureOutcome(422, 'MESSAGE_BLOCKED', true);
    expect(bEmpty).toMatchObject({
      kind: 'blocked',
      removeBubble: true,
      draftAction: 'restore',
      allowRetry: false,
      reconcileBeforeRetry: false
    });
    const bTyped = failureOutcome(422, 'MESSAGE_BLOCKED', false);
    expect(bTyped).toMatchObject({
      kind: 'blocked',
      removeBubble: true,
      draftAction: 'offer_restore',
      allowRetry: false
    });

    // 429 RATE_LIMITED: keeps Not sent bubble, allows Retry/Edit/Discard, never reconciles
    const rl = failureOutcome(429, 'RATE_LIMITED', true, 7);
    expect(rl).toMatchObject({
      kind: 'rate_limit',
      removeBubble: false,
      draftAction: 'keep',
      allowRetry: true,
      allowEdit: true,
      allowDiscard: true,
      reconcileBeforeRetry: false,
      note: 'Slow down: try again in 7 s'
    });
    expect(failureOutcome(429, 'RATE_LIMITED', false, 3).draftAction).toBe('keep');

    // 500, 503 MODERATION_UNAVAILABLE, and 0 network error: keep Not sent, enable Retry/Edit/Discard, reconcile=true
    const err500 = failureOutcome(500, 'INTERNAL_ERROR', true);
    expect(err500).toMatchObject({
      kind: 'transient',
      removeBubble: false,
      allowRetry: true,
      allowEdit: true,
      allowDiscard: true,
      reconcileBeforeRetry: true
    });
    expect(failureOutcome(503, 'MODERATION_UNAVAILABLE', false).reconcileBeforeRetry).toBe(true);
    expect(failureOutcome(0, 'NETWORK_ERROR', true).reconcileBeforeRetry).toBe(true);

    // 401 UNAUTHORIZED: removes pending bubble, preserves draft when empty, keeps when non-empty
    expect(failureOutcome(401, 'UNAUTHORIZED', true)).toMatchObject({
      kind: 'auth',
      removeBubble: true,
      draftAction: 'restore',
      allowRetry: false
    });
    expect(failureOutcome(401, 'UNAUTHORIZED', false)).toMatchObject({
      kind: 'auth',
      removeBubble: true,
      draftAction: 'keep',
      allowRetry: false
    });
  });
});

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

  it('handles optimistic sends, WS echo before/after ack, blocked removal, and network reconcile without duplicates', () => {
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

    const stored1 = msg(50, 'What a six!');
    state = chatReducer(state, { type: 'optimistic_ack', clientId: 'tmp-1', message: stored1 });
    expect(state.pending).toHaveLength(0);
    expect(state.messages.map((m) => m.id)).toEqual([50]);

    const afterWs1 = chatReducer(state, { type: 'append', message: stored1 });
    expect(afterWs1).toBe(state);

    // Case B: WS echo arrives BEFORE HTTP 201 ack -> pending removed, ack dedupes cleanly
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
    const stored2 = msg(51, 'Second cheer!');
    state = chatReducer(state, { type: 'append', message: stored2 });
    state = chatReducer(state, { type: 'optimistic_ack', clientId: 'tmp-2', message: stored2 });
    expect(state.pending).toHaveLength(0);
    expect(state.messages.map((m) => m.id)).toEqual([50, 51]);

    // Case C: 422 blocked -> optimistic_remove clears bubble completely
    state = chatReducer(state, {
      type: 'optimistic_add',
      item: {
        clientId: 'tmp-blocked',
        matchId: 'demo',
        userId: 'u1',
        name: 'Fan',
        text: 'blocked text',
        createdAt: '2026-12-26T00:00:02.000Z'
      }
    });
    state = chatReducer(state, { type: 'optimistic_remove', clientId: 'tmp-blocked' });
    expect(state.pending).toHaveLength(0);
    expect(state.messages.some((m) => m.text === 'blocked text')).toBe(false);

    // Case D: Network failure -> retry reconcile finds message via GET /chat?since=lastId -> ack + later WS echo -> single entry
    state = chatReducer(state, {
      type: 'optimistic_add',
      item: {
        clientId: 'tmp-net',
        matchId: 'demo',
        userId: 'u1',
        name: 'Fan',
        text: 'Lost response message',
        createdAt: '2026-12-26T00:00:03.000Z',
        sentBeforeId: 51
      }
    });
    state = chatReducer(state, {
      type: 'optimistic_fail',
      clientId: 'tmp-net',
      errorMessage: 'Network error',
      failureKind: 'transient',
      reconcileBeforeRetry: true
    });
    expect(state.pending[0]).toMatchObject({
      clientId: 'tmp-net',
      status: 'failed',
      failureKind: 'transient',
      reconcileBeforeRetry: true
    });

    const serverCatchup = [msg(52, 'Lost response message', 'u1')];
    state = chatReducer(state, { type: 'merge', incoming: serverCatchup });
    const match = findReconcileMatch(serverCatchup, 'u1', 'Lost response message', 51);
    expect(match?.id).toBe(52);
    state = chatReducer(state, { type: 'optimistic_ack', clientId: 'tmp-net', message: match! });
    state = chatReducer(state, { type: 'append', message: match! });
    expect(state.pending).toHaveLength(0);
    expect(state.messages.filter((m) => m.text === 'Lost response message')).toHaveLength(1);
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
