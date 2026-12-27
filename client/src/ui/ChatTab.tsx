/**
 * Live fan chat tab with 200-row DOM cap, auto-scroll pause, reconnect catch-up, and failure recovery.
 * Removes 422-blocked bubbles while restoring editable drafts, and provides Retry/Edit/Discard + reconcile.
 */
import { FormEvent, KeyboardEvent, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { ApiError, fetchChatMessages, sendChatMessage } from '../api';
import { useAuth } from '../auth/AuthContext';
import {
  canSendChat,
  countChatChars,
  MAX_CHAT_CHARS,
  parseRetryAfterSeconds
} from '../feed/chatInput';
import {
  ChatMessage,
  chatReducer,
  failureOutcome,
  findReconcileMatch,
  initialChatState,
  PendingChatMessage
} from '../feed/chatReducer';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';
import { Skeleton } from './Skeleton';

interface ChatTabProps {
  matchId: string;
  incomingChat: ChatMessage | null;
  caughtUpCount: number;
  onChatAnnouncement?: (text: string) => void;
}

interface InlineNoteState {
  text: string;
  restoreText: string | null;
  restoreLabel: string;
}

function previewLabel(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > 20 ? `${trimmed.slice(0, 20)}...` : trimmed;
}

export function ChatTab({
  matchId,
  incomingChat,
  caughtUpCount,
  onChatAnnouncement
}: ChatTabProps) {
  const { user, token } = useAuth();
  const [state, dispatch] = useReducer(chatReducer, initialChatState);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [inlineNote, setInlineNote] = useState<InlineNoteState | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [autoScroll, setAutoScroll] = useState(true);
  const [hasUnseenBelow, setHasUnseenBelow] = useState(false);

  const logRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const draftRef = useRef('');
  draftRef.current = draft;
  const lastIdRef = useRef(0);
  lastIdRef.current = state.lastId;
  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = state.messages;
  const loadedInitialRef = useRef(false);
  const clientSeqRef = useRef(1);

  const focusTextareaAtEnd = useCallback((nextText: string) => {
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const len = nextText.length;
      el.setSelectionRange(len, len);
    });
  }, []);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchChatMessages(matchId, { limit: 50 });
      dispatch({ type: 'merge', incoming: res.messages });
      loadedInitialRef.current = true;
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Could not load chat messages');
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    loadedInitialRef.current = false;
    dispatch({ type: 'reset' });
    void loadInitial();
  }, [matchId, loadInitial]);

  // Catch up missed chat messages after a WebSocket reconnect (caught_up).
  useEffect(() => {
    if (caughtUpCount === 0 || !loadedInitialRef.current) return;
    let active = true;
    void (async () => {
      try {
        const res = await fetchChatMessages(matchId, { since: lastIdRef.current, limit: 200 });
        if (active && res.messages.length > 0) {
          dispatch({ type: 'merge', incoming: res.messages });
        }
      } catch {
        // Ignore transient catch-up failures.
      }
    })();
    return () => {
      active = false;
    };
  }, [caughtUpCount, matchId]);

  useEffect(() => {
    if (!incomingChat || incomingChat.matchId !== matchId) return;
    dispatch({ type: 'append', message: incomingChat });
    if (!autoScroll) {
      setHasUnseenBelow(true);
    }
  }, [incomingChat, matchId, autoScroll]);

  useEffect(() => {
    if (autoScroll && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
      setHasUnseenBelow(false);
    }
  }, [state.messages, state.pending, autoScroll]);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((c) => (c <= 1 ? 0 : c - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  const handleScroll = () => {
    const el = logRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 32;
    setAutoScroll(nearBottom);
    if (nearBottom) {
      setHasUnseenBelow(false);
    }
  };

  const jumpToBottom = () => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
    setAutoScroll(true);
    setHasUnseenBelow(false);
  };

  const sendOptimisticText = async (
    textToSend: string,
    clearDraft: boolean,
    sentBeforeId = lastIdRef.current
  ): Promise<void> => {
    if (!token || !user || !canSendChat(textToSend, sending, cooldownSec)) return;
    const clientId = `pending-${Date.now()}-${clientSeqRef.current++}`;
    setSending(true);
    setInlineNote(null);
    if (clearDraft) {
      setDraft('');
      draftRef.current = '';
    }
    setAutoScroll(true);

    dispatch({
      type: 'optimistic_add',
      item: {
        clientId,
        matchId,
        userId: user.id,
        name: user.name,
        text: textToSend,
        createdAt: new Date().toISOString(),
        sentBeforeId
      }
    });
    onChatAnnouncement?.('Sending message');

    try {
      const res = await sendChatMessage(matchId, token, textToSend);
      dispatch({ type: 'optimistic_ack', clientId, message: res.message });
      onChatAnnouncement?.('Message sent');
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      const code = err instanceof ApiError ? err.code : 'NETWORK_ERROR';
      const retrySecs =
        status === 429 && err instanceof ApiError
          ? parseRetryAfterSeconds(err.retryAfterHeader, err.details?.retryAfterMs)
          : undefined;
      if (retrySecs !== undefined) {
        setCooldownSec(retrySecs);
      }

      const ownDraftIsEmpty = draftRef.current.trim().length === 0;
      const outcome = failureOutcome(status, code, ownDraftIsEmpty, retrySecs);

      if (outcome.removeBubble) {
        dispatch({ type: 'optimistic_remove', clientId });
      } else {
        const messageText =
          outcome.kind === 'rate_limit'
            ? outcome.note
            : err instanceof ApiError && err.message
              ? err.message
              : outcome.note;
        dispatch({
          type: 'optimistic_fail',
          clientId,
          errorMessage: messageText,
          failureKind: outcome.kind === 'rate_limit' ? 'rate_limit' : 'transient',
          reconcileBeforeRetry: outcome.reconcileBeforeRetry
        });
      }

      if (outcome.draftAction === 'restore') {
        setDraft(textToSend);
        draftRef.current = textToSend;
        if (outcome.kind === 'blocked') {
          focusTextareaAtEnd(textToSend);
        }
      }

      if (outcome.kind === 'blocked') {
        setInlineNote({
          text: outcome.note,
          restoreText: outcome.draftAction === 'offer_restore' ? textToSend : null,
          restoreLabel: 'Restore blocked text'
        });
      }

      onChatAnnouncement?.(outcome.announcement);
    } finally {
      setSending(false);
    }
  };

  const submitMessage = async () => {
    const trimmed = draft.trim();
    await sendOptimisticText(trimmed, true);
  };

  const handleRetryFailed = async (item: PendingChatMessage) => {
    if (!token || !user || sending) return;
    if (item.failureKind === 'rate_limit' && cooldownSec > 0) return;

    if (item.reconcileBeforeRetry) {
      setSending(true);
      try {
        const afterId = item.sentBeforeId ?? 0;
        const alreadyLocal = findReconcileMatch(messagesRef.current, user.id, item.text, afterId);
        if (alreadyLocal) {
          dispatch({ type: 'optimistic_ack', clientId: item.clientId, message: alreadyLocal });
          onChatAnnouncement?.('Message sent');
          return;
        }
        const res = await fetchChatMessages(matchId, { since: afterId, limit: 200 });
        if (res.messages.length > 0) {
          dispatch({ type: 'merge', incoming: res.messages });
        }
        const matched = findReconcileMatch(res.messages, user.id, item.text, afterId);
        if (matched) {
          dispatch({ type: 'optimistic_ack', clientId: item.clientId, message: matched });
          onChatAnnouncement?.('Message sent');
          return;
        }
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : 'Still offline: could not verify delivery.';
        dispatch({
          type: 'optimistic_fail',
          clientId: item.clientId,
          errorMessage: msg,
          failureKind: 'transient',
          reconcileBeforeRetry: true
        });
        return;
      } finally {
        setSending(false);
      }
    }

    dispatch({ type: 'optimistic_remove', clientId: item.clientId });
    void sendOptimisticText(item.text, false, item.sentBeforeId ?? lastIdRef.current);
  };

  const handleEditFailed = (item: PendingChatMessage) => {
    dispatch({ type: 'optimistic_remove', clientId: item.clientId });
    if (draftRef.current.trim().length === 0) {
      setDraft(item.text);
      draftRef.current = item.text;
      setInlineNote(null);
      focusTextareaAtEnd(item.text);
    } else {
      setInlineNote({
        text: 'Draft already contains new text. Click below to replace it with your unsent message.',
        restoreText: item.text,
        restoreLabel: 'Restore unsent text'
      });
    }
  };

  const handleDiscardFailed = (item: PendingChatMessage) => {
    dispatch({ type: 'optimistic_remove', clientId: item.clientId });
    onChatAnnouncement?.('Unsent message discarded');
  };

  const handleRestoreText = () => {
    if (!inlineNote?.restoreText) return;
    const restored = inlineNote.restoreText;
    setDraft(restored);
    draftRef.current = restored;
    setInlineNote((prev) => (prev ? { ...prev, restoreText: null } : null));
    focusTextareaAtEnd(restored);
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitMessage();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitMessage();
    }
  };

  const charCount = countChatChars(draft);

  return (
    <section className="card" aria-label="Match chat">
      {loading ? (
        <Skeleton label="Loading chat" />
      ) : loadError ? (
        <ErrorState message={loadError} onRetry={() => void loadInitial()} />
      ) : (
        <>
          <div
            ref={logRef}
            className="chat-log"
            role="log"
            aria-live="off"
            aria-label="Chat messages"
            tabIndex={0}
            onScroll={handleScroll}
          >
            {state.messages.length === 0 && state.pending.length === 0 ? (
              <EmptyState message="No messages yet: start the conversation." />
            ) : (
              <ul className="chat-list">
                {state.messages.map((m) => {
                  const isMine = Boolean(user && m.userId === user.id);
                  return (
                    <li key={m.id} className={`chat-item${isMine ? ' chat-item-me' : ''}`}>
                      <div className="chat-meta">
                        <strong>{m.name}</strong>
                        {isMine ? <span className="badge badge-accent">You</span> : null}
                      </div>
                      <p className="chat-text">{m.text}</p>
                    </li>
                  );
                })}
                {state.pending.map((p) => {
                  const shortText = previewLabel(p.text);
                  const rateLimitedReason =
                    p.failureKind === 'rate_limit' && cooldownSec > 0
                      ? `Slow down: try again in ${cooldownSec} s`
                      : p.errorMessage ?? 'Could not send message';
                  const retryDisabled =
                    sending || (p.failureKind === 'rate_limit' && cooldownSec > 0);
                  return (
                    <li
                      key={p.clientId}
                      className={`chat-item chat-item-me${
                        p.status === 'failed' ? ' chat-item-failed' : ' chat-item-pending'
                      }`}
                    >
                      <div className="chat-meta">
                        <strong>{p.name}</strong>
                        <span className="badge badge-accent">You</span>
                        {p.status === 'sending' ? (
                          <span className="muted" style={{ fontSize: '0.8rem' }}>
                            Sending...
                          </span>
                        ) : (
                          <span className="badge badge-live">Not sent</span>
                        )}
                      </div>
                      <p className="chat-text">{p.text}</p>
                      {p.status === 'failed' ? (
                        <div className="chat-failed-row">
                          <span className="form-error" style={{ margin: 0, padding: '0.2rem 0.45rem' }}>
                            {rateLimitedReason}
                          </span>
                          <div className="chat-failed-actions">
                            <button
                              type="button"
                              className="ui-btn ui-btn-secondary ui-btn-sm"
                              aria-label={`Retry sending: ${shortText}`}
                              disabled={retryDisabled}
                              onClick={() => void handleRetryFailed(p)}
                            >
                              Retry
                            </button>
                            <button
                              type="button"
                              className="ui-btn ui-btn-secondary ui-btn-sm"
                              aria-label={`Edit unsent message: ${shortText}`}
                              disabled={sending}
                              onClick={() => handleEditFailed(p)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="ui-btn ui-btn-ghost ui-btn-sm"
                              aria-label={`Discard unsent message: ${shortText}`}
                              disabled={sending}
                              onClick={() => handleDiscardFailed(p)}
                            >
                              Discard
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {hasUnseenBelow ? (
            <div style={{ marginTop: '0.5rem' }}>
              <button type="button" className="btn btn-secondary" onClick={jumpToBottom}>
                New messages
              </button>
            </div>
          ) : null}
        </>
      )}

      <div className="chat-composer">
        {user && token ? (
          <form onSubmit={handleFormSubmit} noValidate>
            <label htmlFor="chat-input" className="chat-label">
              Message
            </label>
            <textarea
              ref={textareaRef}
              id="chat-input"
              className="chat-textarea"
              rows={2}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                draftRef.current = e.target.value;
                if (inlineNote) {
                  setInlineNote(null);
                }
              }}
              onKeyDown={handleKeyDown}
              placeholder="Share your thoughts on the match..."
              aria-describedby={inlineNote ? 'chat-inline-note chat-char-count' : 'chat-char-count'}
            />
            {inlineNote ? (
              <div id="chat-inline-note" className="chat-inline-note">
                <span>{inlineNote.text}</span>
                {inlineNote.restoreText ? (
                  <button
                    type="button"
                    className="ui-btn ui-btn-secondary ui-btn-sm"
                    onClick={handleRestoreText}
                  >
                    {inlineNote.restoreLabel}
                  </button>
                ) : null}
              </div>
            ) : null}
            <div className="chat-actions">
              <span
                id="chat-char-count"
                className={`muted tabular${charCount > MAX_CHAT_CHARS ? ' chat-over-limit' : ''}`}
              >
                {charCount} / {MAX_CHAT_CHARS}
              </span>
              <button
                type="submit"
                className="btn"
                disabled={!canSendChat(draft, sending, cooldownSec)}
              >
                {sending ? 'Sending...' : 'Send'}
              </button>
            </div>
          </form>
        ) : (
          <p className="muted" style={{ marginBottom: 0 }}>
            <a href="#/login">Log in</a> to join the match chat.
          </p>
        )}
      </div>
    </section>
  );
}
