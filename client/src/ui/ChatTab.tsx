/**
 * Live fan chat tab with 200-row DOM cap, auto-scroll pause, reconnect catch-up, and cooldown handling.
 * Renders all messages strictly as plain text with overflow-wrap:anywhere and marks own messages with "You".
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
  const [sendError, setSendError] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [autoScroll, setAutoScroll] = useState(true);
  const [hasUnseenBelow, setHasUnseenBelow] = useState(false);

  const logRef = useRef<HTMLDivElement | null>(null);
  const lastIdRef = useRef(0);
  lastIdRef.current = state.lastId;
  const loadedInitialRef = useRef(false);
  const clientSeqRef = useRef(1);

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

  const sendOptimisticText = async (textToSend: string, clearDraft: boolean): Promise<void> => {
    if (!token || !user || !canSendChat(textToSend, sending, cooldownSec)) return;
    const clientId = `pending-${Date.now()}-${clientSeqRef.current++}`;
    setSending(true);
    setSendError(null);
    if (clearDraft) {
      setDraft('');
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
        createdAt: new Date().toISOString()
      }
    });
    onChatAnnouncement?.('Sending message');

    try {
      const res = await sendChatMessage(matchId, token, textToSend);
      dispatch({ type: 'optimistic_ack', clientId, message: res.message });
      onChatAnnouncement?.('Message sent');
    } catch (err) {
      let friendly = 'Could not send message';
      if (err instanceof ApiError && err.status === 429) {
        const secs = parseRetryAfterSeconds(err.retryAfterHeader, err.details?.retryAfterMs);
        setCooldownSec(secs);
        friendly = `Slow down: try again in ${secs} s`;
        onChatAnnouncement?.('Slow down');
      } else if (err instanceof ApiError && err.status === 422) {
        friendly = err.message;
        setSendError(err.message);
        onChatAnnouncement?.('Message blocked');
      } else if (err instanceof ApiError && err.status === 401) {
        friendly = 'Session expired. Please log in again.';
        setSendError(friendly);
        onChatAnnouncement?.(friendly);
      } else {
        friendly = err instanceof ApiError ? err.message : 'Could not send message';
        setSendError(friendly);
        onChatAnnouncement?.(friendly);
      }

      dispatch({ type: 'optimistic_fail', clientId, errorMessage: friendly });
      setDraft((prev) => (prev.trim().length > 0 ? prev : textToSend));
    } finally {
      setSending(false);
    }
  };

  const submitMessage = async () => {
    const trimmed = draft.trim();
    await sendOptimisticText(trimmed, true);
  };

  const handleRetryFailed = (item: PendingChatMessage) => {
    dispatch({ type: 'optimistic_remove', clientId: item.clientId });
    void sendOptimisticText(item.text, false);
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
  const displayCooldown = cooldownSec > 0 ? `Slow down: try again in ${cooldownSec} s` : null;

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
                {state.pending.map((p) => (
                  <li
                    key={p.clientId}
                    className={`chat-item chat-item-me${p.status === 'failed' ? ' chat-item-failed' : ' chat-item-pending'}`}
                  >
                    <div className="chat-meta">
                      <strong>{p.name}</strong>
                      <span className="badge badge-accent">You</span>
                      <span className="muted" style={{ fontSize: '0.8rem' }}>
                        {p.status === 'sending' ? 'Sending...' : 'Failed'}
                      </span>
                    </div>
                    <p className="chat-text">{p.text}</p>
                    {p.status === 'failed' ? (
                      <div className="chat-failed-row">
                        <span className="form-error" style={{ margin: 0, padding: '0.2rem 0.45rem' }}>
                          {p.errorMessage ?? 'Could not send message'}
                        </span>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={sending || cooldownSec > 0}
                          onClick={() => handleRetryFailed(p)}
                        >
                          Retry
                        </button>
                      </div>
                    ) : null}
                  </li>
                ))}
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
            {displayCooldown ? (
              <div className="form-error" role="status">
                {displayCooldown}
              </div>
            ) : sendError ? (
              <div className="form-error" role="alert">
                {sendError}
              </div>
            ) : null}

            <label htmlFor="chat-input" className="chat-label">
              Message
            </label>
            <textarea
              id="chat-input"
              className="chat-textarea"
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Share your thoughts on the match..."
              aria-describedby="chat-char-count"
            />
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
