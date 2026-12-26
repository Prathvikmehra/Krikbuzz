/**
 * Pure unit tests for the client Wicket alerts UI state helper and base64url VAPID key converter.
 */
import { describe, expect, it } from 'vitest';
import { PushEnv, pushPanelState, urlBase64ToUint8Array } from '../src/push/pushState';

const baseEnv: PushEnv = {
  enabled: true,
  supported: true,
  secureContext: true,
  isIos: false,
  standalone: false,
  permission: 'default',
  subscribed: false
};

describe('push/pushState helpers', () => {
  it('resolves every panel state cleanly', () => {
    expect(pushPanelState({ ...baseEnv, enabled: false })).toBe('disabled');
    expect(pushPanelState({ ...baseEnv, supported: false })).toBe('unsupported');
    expect(pushPanelState({ ...baseEnv, secureContext: false })).toBe('insecure');
    expect(pushPanelState({ ...baseEnv, isIos: true, standalone: false })).toBe(
      'ios_not_installed'
    );
    expect(
      pushPanelState({ ...baseEnv, isIos: true, standalone: true, permission: 'default' })
    ).toBe('prompt');
    expect(pushPanelState({ ...baseEnv, permission: 'denied' })).toBe('denied');
    expect(pushPanelState({ ...baseEnv, permission: 'granted', subscribed: false })).toBe('prompt');
    expect(pushPanelState({ ...baseEnv, permission: 'granted', subscribed: true })).toBe(
      'subscribed'
    );
  });

  it('decodes base64url VAPID keys cleanly into a Uint8Array', () => {
    // "hello" in base64url is "aGVsbG8"
    const decoded = urlBase64ToUint8Array('aGVsbG8');
    expect(Array.from(decoded)).toEqual([104, 101, 108, 108, 111]);
  });
});
