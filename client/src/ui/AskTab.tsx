/**
 * Accessible Ask-the-match Q&A tab supporting keyboard suggestion chips, grounded badges, and cooldowns.
 * Announces the latest answer politely in its own visually hidden live region and works logged out or in.
 */
import { FormEvent, useEffect, useRef, useState } from 'react';
import { ApiError, askMatchQuestion, fetchAskSuggestions } from '../api';
import { useAuth } from '../auth/AuthContext';
import {
  AskQaEntry,
  MAX_QUESTION_LEN,
  parseAskRetrySeconds,
  prependQaEntry,
  validateQuestionInput
} from '../feed/askState';

interface AskTabProps {
  matchId: string;
}

const FALLBACK_SUGGESTIONS: readonly string[] = [
  'What is the current score?',
  'Who is batting right now?',
  'Who is the top scorer?',
  'Who has taken the most wickets?'
];

export function AskTab({ matchId }: AskTabProps) {
  const { token } = useAuth();
  const [question, setQuestion] = useState('');
  const [suggestions, setSuggestions] = useState<string[]>([...FALLBACK_SUGGESTIONS]);
  const [history, setHistory] = useState<AskQaEntry[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [announcement, setAnnouncement] = useState('');
  const nextIdRef = useRef(1);

  useEffect(() => {
    let active = true;
    void fetchAskSuggestions(matchId)
      .then((res) => {
        if (active && res.suggestions.length > 0) {
          setSuggestions(res.suggestions);
        }
      })
      .catch(() => {
        // Keep static fallback suggestions on transient fetch failure.
      });
    return () => {
      active = false;
    };
  }, [matchId]);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setTimeout(() => {
      setCooldownSec((c) => Math.max(0, c - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cooldownSec]);

  const submitQuestion = async (rawText: string, clearInput: boolean): Promise<void> => {
    const check = validateQuestionInput(rawText);
    if (!check.canSubmit || submitting || cooldownSec > 0) return;

    setSubmitting(true);
    setErrorMsg(null);
    setLastFailedQuestion(null);

    try {
      const response = await askMatchQuestion(matchId, check.trimmed, token);
      const entry: AskQaEntry = {
        id: nextIdRef.current++,
        question: check.trimmed,
        response
      };
      setHistory((prev) => prependQaEntry(prev, entry));
      setAnnouncement(response.answer);
      if (clearInput) {
        setQuestion('');
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        const secs = parseAskRetrySeconds(err);
        setCooldownSec(secs);
        setErrorMsg(`Slow down: try again in ${secs} s.`);
      } else {
        setErrorMsg(
          err instanceof ApiError ? err.message : 'Could not check the scorecard right now.'
        );
        setLastFailedQuestion(check.trimmed);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    void submitQuestion(question, true);
  };

  const check = validateQuestionInput(question);
  const disabled = submitting || cooldownSec > 0 || !check.canSubmit;

  return (
    <section className="card" aria-label="Ask the match">
      <h2 style={{ marginTop: 0, fontSize: '1.05rem' }}>Ask the match</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Ask about live scores, batters, bowlers, overs, wickets, or predictions. Every answer is
        checked against recorded match data.
      </p>

      <div className="ask-suggestions" role="group" aria-label="Suggested questions">
        {suggestions.map((s) => (
          <button
            key={s}
            type="button"
            className="btn btn-secondary ask-chip"
            disabled={submitting || cooldownSec > 0}
            onClick={() => void submitQuestion(s, false)}
          >
            {s}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="ask-form">
        <label htmlFor="ask-question-input" className="chat-label">
          Your question
        </label>
        <div className="ask-input-row">
          <input
            id="ask-question-input"
            type="text"
            className="ask-input"
            value={question}
            maxLength={320}
            placeholder="Ask e.g. Who is the top scorer?"
            disabled={submitting}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <button type="submit" className="btn" disabled={disabled}>
            {submitting ? (
              <>
                <span className="spinner" aria-hidden="true" />
                Checking...
              </>
            ) : cooldownSec > 0 ? (
              `Wait ${cooldownSec}s`
            ) : (
              'Ask'
            )}
          </button>
        </div>
        <div className="chat-actions" style={{ marginTop: '0.35rem' }}>
          <span
            className={check.overLimit ? 'chat-over-limit tabular' : 'muted tabular'}
            aria-live="off"
          >
            {check.length}/{MAX_QUESTION_LEN}
          </span>
        </div>
      </form>

      {submitting ? (
        <p className="muted" style={{ marginTop: '0.75rem' }}>
          Checking the scorecard...
        </p>
      ) : null}

      {errorMsg ? (
        <div className="form-error" role="alert" style={{ marginTop: '0.75rem' }}>
          <span>{errorMsg}</span>
          {lastFailedQuestion ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ marginLeft: '0.75rem' }}
              onClick={() => void submitQuestion(lastFailedQuestion, false)}
            >
              Retry
            </button>
          ) : null}
        </div>
      ) : null}

      {history.length === 0 ? (
        <p className="muted" style={{ marginTop: '0.85rem' }}>
          No questions asked yet. Pick an example above or type your own question.
        </p>
      ) : (
        <ul className="qa-list" aria-label="Question and answer history">
          {history.map((item) => (
            <li key={item.id} className="qa-item">
              <p className="qa-question">
                <strong>Q:</strong> {item.question}
              </p>
              <p className="qa-answer">{item.response.answer}</p>
              <div className="qa-meta">
                <span
                  className={
                    item.response.grounded ? 'badge badge-accent' : 'badge badge-warn'
                  }
                >
                  {item.response.grounded
                    ? 'From match data'
                    : "Can't answer from match data"}
                </span>
                <span className="muted">{item.response.basedOn}</span>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </section>
  );
}
