/**
 * Pure voice-input reducer and browser capability/language helpers for Ask-the-match.
 * Models idle -> listening -> processing -> error transitions cleanly without browser globals.
 */
export type VoiceLanguage = 'en-IN' | 'hi-IN';

export type VoiceStatus =
  | { status: 'idle'; interimTranscript: string }
  | { status: 'listening'; interimTranscript: string }
  | { status: 'processing'; interimTranscript: string }
  | { status: 'error'; code: string; message: string; interimTranscript: string };

export type VoiceAction =
  | { type: 'start' }
  | { type: 'interim'; text: string }
  | { type: 'final'; text: string }
  | { type: 'end' }
  | { type: 'error'; code: string }
  | { type: 'reset' };

export const initialVoiceState: VoiceStatus = {
  status: 'idle',
  interimTranscript: ''
};

export function voiceErrorMessage(code: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Allow microphone access in your browser site settings and try again.';
    case 'no-speech':
      return 'I did not hear anything, try again.';
    case 'network':
      return 'Speech service is unreachable right now. Check your connection or type your question.';
    case 'audio-capture':
      return 'No microphone was found on this device.';
    case 'aborted':
      return 'Voice input stopped.';
    case 'unsupported':
      return 'Voice input needs Chrome or Edge on Android or desktop, or Safari on iOS where supported.';
    default:
      return 'Voice recognition failed. Please try again or type your question.';
  }
}

export function voiceReducer(state: VoiceStatus, action: VoiceAction): VoiceStatus {
  switch (action.type) {
    case 'start':
      return { status: 'listening', interimTranscript: '' };
    case 'interim':
      if (state.status !== 'listening') return state;
      return { status: 'listening', interimTranscript: action.text };
    case 'final':
      return { status: 'processing', interimTranscript: action.text };
    case 'end':
      if (state.status === 'error') return state;
      return initialVoiceState;
    case 'error':
      return {
        status: 'error',
        code: action.code,
        message: voiceErrorMessage(action.code),
        interimTranscript: ''
      };
    case 'reset':
      return initialVoiceState;
  }
}

export function defaultVoiceLanguage(navigatorLang?: string): VoiceLanguage {
  if (navigatorLang && navigatorLang.trim().toLowerCase().startsWith('hi')) {
    return 'hi-IN';
  }
  return 'en-IN';
}
