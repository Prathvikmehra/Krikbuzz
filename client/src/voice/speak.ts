/**
 * Text-to-speech helpers built on window.speechSynthesis for reading Ask answers aloud.
 * Strips markdown/emojis cleanly and selects a matching locale voice with clean cancel/stop hooks.
 */
import { VoiceLanguage } from './voiceState';

export interface VoiceLike {
  name: string;
  lang: string;
  default?: boolean;
}

export interface SpeechSynthLike {
  cancel(): void;
  speak(utterance: SpeechSynthesisUtterance): void;
  getVoices(): VoiceLike[];
}

export function sanitizeForSpeech(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~>#]+/g, ' ')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function pickVoice<T extends VoiceLike>(
  voices: readonly T[],
  targetLang: VoiceLanguage | string
): T | null {
  if (voices.length === 0) return null;
  const norm = targetLang.trim().toLowerCase().replace(/_/g, '-');
  const base = norm.split('-')[0];

  const exact = voices.find((v) => v.lang.trim().toLowerCase().replace(/_/g, '-') === norm);
  if (exact) return exact;

  const sameLang = voices.find((v) => {
    const vLang = v.lang.trim().toLowerCase().replace(/_/g, '-');
    return vLang === base || vLang.startsWith(`${base}-`);
  });
  if (sameLang) return sameLang;

  const defaultVoice = voices.find((v) => Boolean(v.default));
  return defaultVoice ?? voices[0];
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

export function stopSpeaking(synth?: Pick<SpeechSynthLike, 'cancel'> | null): void {
  const target = synth ?? (typeof window !== 'undefined' ? window.speechSynthesis : null);
  if (!target) return;
  try {
    target.cancel();
  } catch {
    // Ignore browser speechSynthesis errors.
  }
}

export function speakAnswer(
  text: string,
  lang: VoiceLanguage,
  options?: {
    synth?: SpeechSynthLike | null;
    onStart?: () => void;
    onEnd?: () => void;
  }
): boolean {
  const clean = sanitizeForSpeech(text);
  if (!clean) return false;

  const synth =
    options?.synth ??
    (isSpeechSynthesisSupported() ? (window.speechSynthesis as unknown as SpeechSynthLike) : null);
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
    return false;
  }

  try {
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.lang = lang;
    const chosen = pickVoice(synth.getVoices(), lang);
    if (chosen) {
      utterance.voice = chosen as SpeechSynthesisVoice;
    }
    if (options?.onStart) utterance.onstart = options.onStart;
    if (options?.onEnd) {
      utterance.onend = options.onEnd;
      utterance.onerror = options.onEnd;
    }
    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
}
