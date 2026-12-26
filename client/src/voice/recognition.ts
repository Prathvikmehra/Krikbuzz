/**
 * Wrapper around the Web Speech API (SpeechRecognition / webkitSpeechRecognition).
 * Configured for single-utterance interim dictation with clean abort/stop cleanup on errors or tab hide.
 */
import { VoiceLanguage } from './voiceState';

export interface SpeechAlternativeLike {
  transcript: string;
}

export interface SpeechResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechAlternativeLike | undefined;
}

export interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechResultLike>;
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
}

export interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous: boolean;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

interface WindowWithSpeech {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
}

export function getSpeechRecognitionCtor(
  host: unknown = typeof window !== 'undefined' ? window : undefined
): SpeechRecognitionCtor | null {
  if (!host || typeof host !== 'object') return null;
  const w = host as WindowWithSpeech;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isVoiceRecognitionSupported(host?: unknown): boolean {
  return getSpeechRecognitionCtor(host) !== null;
}

export interface VoiceRecognizerOptions {
  ctor?: SpeechRecognitionCtor | null;
  lang: VoiceLanguage;
  onStart: () => void;
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (code: string) => void;
  onEnd: () => void;
}

export interface VoiceRecognizerController {
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export function createVoiceRecognizer(
  opts: VoiceRecognizerOptions
): VoiceRecognizerController | null {
  const Ctor = opts.ctor !== undefined ? opts.ctor : getSpeechRecognitionCtor();
  if (!Ctor) return null;

  let activeInstance: SpeechRecognitionInstance | null = null;
  let closedByError = false;

  const stopCleanly = (abortMode: boolean): void => {
    const inst = activeInstance;
    activeInstance = null;
    if (!inst) return;
    try {
      if (abortMode) inst.abort();
      else inst.stop();
    } catch {
      // Ignore already-stopped errors.
    }
  };

  return {
    start() {
      stopCleanly(true);
      closedByError = false;

      const rec = new Ctor();
      rec.lang = opts.lang;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.continuous = false;

      rec.onstart = () => {
        opts.onStart();
      };

      rec.onresult = (event) => {
        let interimText = '';
        let finalText = '';
        for (let i = 0; i < event.results.length; i++) {
          const res = event.results[i];
          const alt = res?.[0];
          const chunk = alt?.transcript ?? '';
          if (res?.isFinal) {
            finalText += chunk;
          } else {
            interimText += chunk;
          }
        }
        const cleanFinal = finalText.trim();
        if (cleanFinal.length > 0) {
          opts.onFinal(cleanFinal);
          return;
        }
        const cleanInterim = interimText.trim();
        if (cleanInterim.length > 0) {
          opts.onInterim(cleanInterim);
        }
      };

      rec.onerror = (event) => {
        closedByError = true;
        stopCleanly(true);
        opts.onError(event.error || 'unknown');
      };

      rec.onend = () => {
        activeInstance = null;
        if (!closedByError) {
          opts.onEnd();
        }
      };

      activeInstance = rec;
      try {
        rec.start();
      } catch {
        closedByError = true;
        activeInstance = null;
        opts.onError('aborted');
      }
    },
    stop() {
      stopCleanly(false);
    },
    abort() {
      stopCleanly(true);
    }
  };
}
