/**
 * Match header control for subscribing to Web Push wicket notifications and sending test alerts.
 * Requests Notification permission strictly on explicit click and stays hidden when push is disabled.
 */
import { useEffect, useState } from 'react';
import {
  ApiError,
  fetchPushConfig,
  sendTestPush,
  subscribePush,
  unsubscribePush
} from '../api';
import { useAuth } from '../auth/AuthContext';
import { isIosSafariBrowser, isStandaloneDisplay } from '../pwa/state';
import { pushPanelState, urlBase64ToUint8Array } from '../push/pushState';

interface WicketAlertsControlProps {
  matchId: string;
}

function arrayBufferToBase64Url(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function WicketAlertsControl({ matchId }: WicketAlertsControlProps) {
  const { token } = useAuth();
  const [config, setConfig] = useState<{ enabled: boolean; publicKey: string | null } | null>(null);
  const [subscribedEndpoint, setSubscribedEndpoint] = useState<string | null>(null);
  const [permission, setPermission] = useState<'default' | 'granted' | 'denied'>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'default'
  );
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const supported =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    typeof Notification !== 'undefined';

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const cfg = await fetchPushConfig();
        if (!active) return;
        setConfig(cfg);
        if (!cfg.enabled || !supported) return;
        const reg = await navigator.serviceWorker.ready;
        const existing = await reg.pushManager.getSubscription();
        if (active) {
          setSubscribedEndpoint(existing ? existing.endpoint : null);
          setPermission(Notification.permission);
        }
      } catch {
        // Leave control hidden if config endpoint cannot be reached.
      }
    })();
    return () => {
      active = false;
    };
  }, [supported]);

  if (!config || !config.enabled) {
    return null;
  }

  const secureContext = typeof window !== 'undefined' ? window.isSecureContext : false;
  const isIos =
    typeof navigator !== 'undefined'
      ? isIosSafariBrowser(navigator.userAgent, isStandaloneDisplay()) ||
        (/iPad|iPhone|iPod/i.test(navigator.userAgent) && !isStandaloneDisplay())
      : false;
  const standalone = isStandaloneDisplay();

  const panelState = pushPanelState({
    enabled: config.enabled,
    supported,
    secureContext,
    isIos,
    standalone,
    permission,
    subscribed: Boolean(subscribedEndpoint)
  });

  const handleSubscribe = async (): Promise<void> => {
    if (!config.publicKey || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        setFeedback('Notification permission was not granted.');
        return;
      }

      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(config.publicKey)
        });
      }

      const json = sub.toJSON();
      const p256dh = json.keys?.p256dh ?? arrayBufferToBase64Url(sub.getKey('p256dh'));
      const auth = json.keys?.auth ?? arrayBufferToBase64Url(sub.getKey('auth'));
      await subscribePush(matchId, { endpoint: sub.endpoint, keys: { p256dh, auth } }, token);
      setSubscribedEndpoint(sub.endpoint);
      setFeedback('Wicket alerts enabled.');
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Could not enable wicket alerts.');
    } finally {
      setBusy(false);
    }
  };

  const handleUnsubscribe = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      const endpoint = existing?.endpoint ?? subscribedEndpoint;
      if (existing) {
        await existing.unsubscribe();
      }
      if (endpoint) {
        await unsubscribePush(endpoint);
      }
      setSubscribedEndpoint(null);
      setFeedback('Wicket alerts turned off.');
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Could not turn off wicket alerts.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendTest = async (): Promise<void> => {
    if (!subscribedEndpoint || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await sendTestPush(subscribedEndpoint);
      setFeedback('Test alert sent.');
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Could not send test alert.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="menu-section push-control" aria-label="Wicket alerts">
      {panelState === 'unsupported' ? (
        <span className="muted push-note">Wicket alerts not supported in this browser.</span>
      ) : panelState === 'insecure' ? (
        <span className="muted push-note">Wicket alerts require an HTTPS connection.</span>
      ) : panelState === 'ios_not_installed' ? (
        <span className="muted push-note">
          Install this app to your Home Screen first (Share → Add to Home Screen) for wicket
          alerts.
        </span>
      ) : panelState === 'denied' ? (
        <span className="muted push-note">
          Notifications are blocked. Re-enable Notifications in your browser&apos;s site settings.
        </span>
      ) : panelState === 'subscribed' ? (
        <div className="push-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy}
            onClick={() => void handleSendTest()}
          >
            Send test alert
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy}
            onClick={() => void handleUnsubscribe()}
          >
            Turn off wicket alerts
          </button>
        </div>
      ) : panelState === 'prompt' ? (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={busy}
          onClick={() => void handleSubscribe()}
        >
          {busy ? 'Enabling...' : 'Turn on wicket alerts'}
        </button>
      ) : null}

      {feedback ? (
        <span className="muted push-feedback" role="status">
          {feedback}
        </span>
      ) : null}
    </div>
  );
}
