/**
 * Pure unit tests for Voice Ask-the-match: state reducer, SpeechRecognition wrapper, TTS voice picking & sanitization.
 * Runs in Node Vitest using mocked SpeechRecognition without browser globals or real microphones.
 */
import { describe, expect, it } from 'vitest';
import {
  createVoiceRecognizer,
  isVoiceRecognitionSupported,
  SpeechRecognitionInstance
} from '../src/voice/recognition';
import { pickVoice, sanitizeForSpeech } from '../src/voice/speak';
import {
  defaultVoiceLanguage,
  initialVoiceState,
  voiceErrorMessage,
  voiceReducer
} from '../src/voice/voiceState';

describe('voice/voiceState reducer', () => {
  it('handles start, interim, final, end, error, and locale defaults cleanly', () => {
    expect(defaultVoiceLanguage('hi-IN')).toBe('hi-IN');
    expect(defaultVoiceLanguage('en-IN')).toBe('en-IN');
    expect(defaultVoiceLanguage('en-US')).toBe('en-IN');

    const listening = voiceReducer(initialVoiceState, { type: 'start' });
    expect(listening).toEqual({ status: 'listening', interimTranscript: '' });

    const interim = voiceReducer(listening, { type: 'interim', text: 'Who is' });
    expect(interim).toEqual({ status: 'listening', interimTranscript: 'Who is' });

    const processing = voiceReducer(interim, { type: 'final', text: 'Who is winning?' });
    expect(processing).toEqual({ status: 'processing', interimTranscript: 'Who is winning?' });

    expect(voiceReducer(processing, { type: 'end' })).toEqual(initialVoiceState);

    const err = voiceReducer(listening, { type: 'error', code: 'no-speech' });
    expect(err).toEqual({
      status: 'error',
      code: 'no-speech',
      message: 'I did not hear anything, try again.',
      interimTranscript: ''
    });

    // Error state stays visible on subsequent 'end' until next 'start' or 'reset'
    expect(voiceReducer(err, { type: 'end' })).toEqual(err);
    expect(voiceReducer(err, { type: 'reset' })).toEqual(initialVoiceState);

    expect(voiceErrorMessage('not-allowed')).toContain('Microphone permission');
    expect(voiceErrorMessage('network')).toContain('unreachable');
    expect(voiceErrorMessage('audio-capture')).toContain('microphone');
    expect(voiceErrorMessage('aborted')).toContain('stopped');
  });
});

describe('voice/recognition wrapper', () => {
  it('detects unsupported browsers and drives mocked SpeechRecognition lifecycle cleanly', () => {
    expect(isVoiceRecognitionSupported({})).toBe(false);
    expect(
      createVoiceRecognizer({
        ctor: null,
        lang: 'en-IN',
        onStart: () => {},
        onInterim: () => {},
        onFinal: () => {},
        onError: () => {},
        onEnd: () => {}
      })
    ).toBeNull();

    const instances: MockRec[] = [];
    class MockRec implements SpeechRecognitionInstance {
      lang = '';
      interimResults = false;
      maxAlternatives = 0;
      continuous = true;
      started = false;
      stopped = false;
      aborted = false;
      onstart: (() => void) | null = null;
      onresult: SpeechRecognitionInstance['onresult'] = null;
      onerror: SpeechRecognitionInstance['onerror'] = null;
      onend: (() => void) | null = null;

      constructor() {
        instances.push(this);
      }

      start() {
        this.started = true;
        this.onstart?.();
      }
      stop() {
        this.stopped = true;
      }
      abort() {
        this.aborted = true;
      }
    }

    const events: string[] = [];
    const rec = createVoiceRecognizer({
      ctor: MockRec,
      lang: 'hi-IN',
      onStart: () => events.push('start'),
      onInterim: (t) => events.push(`interim:${t}`),
      onFinal: (t) => events.push(`final:${t}`),
      onError: (c) => events.push(`error:${c}`),
      onEnd: () => events.push('end')
    })!;

    rec.start();
    const inst = instances[0];
    expect(inst.lang).toBe('hi-IN');
    expect(inst.interimResults).toBe(true);
    expect(inst.maxAlternatives).toBe(1);
    expect(inst.continuous).toBe(false);

    inst.onresult?.({
      results: [{ isFinal: false, length: 1, 0: { transcript: 'kaun' } }]
    });
    inst.onresult?.({
      results: [{ isFinal: true, length: 1, 0: { transcript: 'kaun khel raha hai' } }]
    });
    inst.onend?.();
    expect(events).toEqual(['start', 'interim:kaun', 'final:kaun khel raha hai', 'end']);

    // Error stops/aborts mic cleanly and emits error
    rec.start();
    const inst2 = instances[1];
    inst2.onerror?.({ error: 'not-allowed' });
    expect(inst2.aborted).toBe(true);
    expect(events).toContain('error:not-allowed');

    // Explicit stop
    rec.start();
    const inst3 = instances[2];
    rec.stop();
    expect(inst3.stopped).toBe(true);
  });
});

describe('voice/speak helpers', () => {
  it('picks exact locale voice, falls back by base language, handles empty voices, and strips markdown/emoji', () => {
    const voices = [
      { name: 'Default EN', lang: 'en-US', default: true },
      { name: 'India EN', lang: 'en-IN', default: false },
      { name: 'Hindi', lang: 'hi-IN', default: false }
    ];

    expect(pickVoice(voices, 'hi-IN')?.name).toBe('Hindi');
    expect(pickVoice(voices, 'en-IN')?.name).toBe('India EN');
    expect(pickVoice([{ name: 'Base HI', lang: 'hi' }], 'hi-IN')?.name).toBe('Base HI');
    expect(pickVoice([{ name: 'US', lang: 'en-US', default: true }], 'hi-IN')?.name).toBe('US');
    expect(pickVoice([], 'en-IN')).toBeNull();

    expect(sanitizeForSpeech('**SIX!** Check [Match](https://x.test) 🏏🔥 `4.2`')).toBe(
      'SIX! Check Match 4.2'
    );
  });
});
