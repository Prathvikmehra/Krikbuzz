/**
 * Accessible Ask-the-match Q&A tab supporting keyboard chips, voice dictation, speech readout, and cooldowns.
 * Converts speech to text purely in the browser and announces listening/answers via polite live regions.
 */
import { FormEvent, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { ApiError, askMatchQuestion, fetchAskSuggestions } from '../api';
import { useAuth } from '../auth/AuthContext';
import {
  AskQaEntry,
  MAX_QUESTION_LEN,
  parseAskRetrySeconds,
  prependQaEntry,
  validateQuestionInput
} from '../feed/askState';
import {
  createVoiceRecognizer,
  isVoiceRecognitionSupported,
  VoiceRecognizerController
} from '../voice/recognition';
import { isSpeechSynthesisSupported, speakAnswer, stopSpeaking } from '../voice/speak';
import {
  defaultVoiceLanguage,
  initialVoiceState,
  VoiceLanguage,
  voiceReducer
} from '../voice/voiceState';

interface AskTabProps {
  matchId: string;
}

const READ_ALOUD_KEY = 'krikbuzz_ask_read_aloud';

const FALLBACK_SUGGESTIONS: readonly string[] = [
  'What is the current score?',
  'Who is batting right now?',
  'Who is the top scorer?',
  'Who has taken the most wickets?'
];

function loadReadAloudPref(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(READ_ALOUD_KEY) === '1';
  } catch {
    return false;
  }
}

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
  const [voiceState, dispatchVoice] = useReducer(voiceReducer, initialVoiceState);
  const [voiceLang, setVoiceLang] = useState<VoiceLanguage>(() =>
    defaultVoiceLanguage(typeof navigator !== 'undefined' ? navigator.language : undefined)
  );
  const [autoSendVoice, setAutoSendVoice] = useState(true);
  const [readAloud, setReadAloud] = useState<boolean>(loadReadAloudPref);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const nextIdRef = useRef(1);
  const recognizerRef = useRef<VoiceRecognizerController | null>(null);
  const voiceSupported = isVoiceRecognitionSupported();
  const ttsSupported = isSpeechSynthesisSupported();

  const autoSendRef = useRef(autoSendVoice);
  autoSendRef.current = autoSendVoice;
  const readAloudRef = useRef(readAloud);
  readAloudRef.current = readAloud;
  const voiceLangRef = useRef(voiceLang);
  voiceLangRef.current = voiceLang;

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

  useEffect(() => {
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') {
        recognizerRef.current?.abort();
        dispatchVoice({ type: 'reset' });
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      recognizerRef.current?.abort();
      stopSpeaking();
    };
  }, []);

  const submitQuestion = useCallback(
    async (rawText: string, clearInput: boolean): Promise<void> => {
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
        if (readAloudRef.current) {
          speakAnswer(response.answer, voiceLangRef.current, {
            onStart: () => setIsSpeaking(true),
            onEnd: () => setIsSpeaking(false)
          });
        }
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
        dispatchVoice({ type: 'reset' });
      }
    },
    [matchId, token, submitting, cooldownSec]
  );

  const submitQuestionRef = useRef(submitQuestion);
  submitQuestionRef.current = submitQuestion;

  const handleToggleReadAloud = (checked: boolean): void => {
    setReadAloud(checked);
    try {
      window.localStorage.setItem(READ_ALOUD_KEY, checked ? '1' : '0');
    } catch {
      // Ignore storage failures cleanly.
    }
    if (!checked) {
      stopSpeaking();
      setIsSpeaking(false);
    }
  };

  const handleMicToggle = (): void => {
    if (!voiceSupported) return;
    if (voiceState.status === 'listening') {
      recognizerRef.current?.stop();
      dispatchVoice({ type: 'end' });
      return;
    }

    stopSpeaking();
    setIsSpeaking(false);

    const rec = createVoiceRecognizer({
      lang: voiceLang,
      onStart: () => {
        dispatchVoice({ type: 'start' });
        setAnnouncement('Listening for your cricket question');
      },
      onInterim: (interimText) => {
        dispatchVoice({ type: 'interim', text: interimText });
        setQuestion(interimText);
        setAnnouncement(`Heard: ${interimText}`);
      },
      onFinal: (finalText) => {
        dispatchVoice({ type: 'final', text: finalText });
        setQuestion(finalText);
        if (autoSendRef.current) {
          void submitQuestionRef.current(finalText, true);
        } else {
          dispatchVoice({ type: 'reset' });
          setAnnouncement(`Transcribed: ${finalText}`);
        }
      },
      onError: (code) => {
        dispatchVoice({ type: 'error', code });
      },
      onEnd: () => {
        dispatchVoice({ type: 'end' });
      }
    });

    if (!rec) {
      dispatchVoice({ type: 'error', code: 'unsupported' });
      return;
    }
    recognizerRef.current = rec;
    rec.start();
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    void submitQuestion(question, true);
  };

  const check = validateQuestionInput(question);
  const disabled = submitting || cooldownSec > 0 || !check.canSubmit;
  const isListening = voiceState.status === 'listening';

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
            placeholder={isListening ? 'Listening...' : 'Ask e.g. Who is the top scorer?'}
            disabled={submitting}
            onChange={(e) => setQuestion(e.target.value)}
          />
          {voiceSupported ? (
            <button
              type="button"
              className={isListening ? 'btn voice-btn voice-btn-active' : 'btn btn-secondary voice-btn'}
              aria-pressed={isListening}
              aria-label="Ask by voice"
              disabled={submitting || cooldownSec > 0}
              onClick={handleMicToggle}
            >
              {isListening ? 'Listening... Stop' : 'Ask by voice'}
            </button>
          ) : null}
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

        <div className="voice-controls">
          {voiceSupported ? (
            <>
              <label className="voice-option" htmlFor="ask-voice-lang">
                <span className="muted">Voice language</span>
                <select
                  id="ask-voice-lang"
                  className="voice-select"
                  value={voiceLang}
                  onChange={(e) => setVoiceLang(e.target.value as VoiceLanguage)}
                >
                  <option value="en-IN">English (India)</option>
                  <option value="hi-IN">Hindi</option>
                </select>
              </label>

              <label className="voice-option">
                <input
                  type="checkbox"
                  checked={autoSendVoice}
                  onChange={(e) => setAutoSendVoice(e.target.checked)}
                />
                <span>Send automatically</span>
              </label>
            </>
          ) : null}

          {ttsSupported ? (
            <label className="voice-option">
              <input
                type="checkbox"
                checked={readAloud}
                onChange={(e) => handleToggleReadAloud(e.target.checked)}
              />
              <span>Read answers aloud</span>
            </label>
          ) : null}

          {isSpeaking ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                stopSpeaking();
                setIsSpeaking(false);
              }}
            >
              Stop reading
            </button>
          ) : null}
        </div>

        {voiceSupported ? (
          <p className="muted voice-privacy-note">
            Your browser&apos;s speech service converts your voice to text; Krikbuzz only receives
            the text.
          </p>
        ) : (
          <p className="muted voice-privacy-note">
            Voice input needs Chrome or Edge on Android or desktop, or Safari on iOS where speech
            recognition is supported.
          </p>
        )}

        {voiceState.status === 'error' ? (
          <p className="form-error" role="alert">
            {voiceState.message}
          </p>
        ) : null}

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
