/**
 * Slim offline/stale-cache banner displaying the saved scorecard timestamp in a polite live region.
 */
import { WifiOff } from 'lucide-react';
import { formatOfflineSavedTime } from '../pwa/state';
import { Icon, ToastBanner } from './kit';

interface OfflineBannerProps {
  savedAt?: string;
}

export function OfflineBanner({ savedAt }: OfflineBannerProps) {
  const hhmm = formatOfflineSavedTime(savedAt);
  return (
    <ToastBanner tone="warn" className="offline-banner">
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
        <Icon icon={WifiOff} size={18} />
        <span>
          Offline: showing the scorecard saved at {hhmm}. It will update when you are back online.
        </span>
      </span>
    </ToastBanner>
  );
}
