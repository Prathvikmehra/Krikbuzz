/**
 * Pure client state helper for the Wicket alerts panel and base64url -> Uint8Array key decoder.
 * Decides among disabled, unsupported, insecure, ios_not_installed, denied, prompt, and subscribed.
 */
export interface PushEnv {
  enabled: boolean;
  supported: boolean;
  secureContext: boolean;
  isIos: boolean;
  standalone: boolean;
  permission: 'default' | 'granted' | 'denied';
  subscribed: boolean;
}

export type PushPanelState =
  | 'disabled'
  | 'unsupported'
  | 'insecure'
  | 'ios_not_installed'
  | 'denied'
  | 'subscribed'
  | 'prompt';

export function pushPanelState(env: PushEnv): PushPanelState {
  if (!env.enabled) return 'disabled';
  if (!env.supported) return 'unsupported';
  if (!env.secureContext) return 'insecure';
  if (env.isIos && !env.standalone) return 'ios_not_installed';
  if (env.permission === 'denied') return 'denied';
  if (env.permission === 'granted' && env.subscribed) return 'subscribed';
  return 'prompt';
}

export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buf = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}
