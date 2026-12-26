/**
 * Accessible offline/stale-cache banner displaying the timestamp of the cached scorecard or match list.
 */
import { formatOfflineSavedTime } from '../pwa/state';

interface OfflineBannerProps {
  savedAt?: string;
}

export function OfflineBanner({ savedAt }: OfflineBannerProps) {
  const hhmm = formatOfflineSavedTime(savedAt);
  return (
    <div className="offline-banner" role="status" aria-live="polite">
      Offline: showing the scorecard saved at {hhmm}. It will update when you are back online.
    </div>
  );
}
