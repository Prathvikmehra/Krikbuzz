/**
 * Connection status pill showing live, connecting, reconnecting, or offline state.
 * Hides the text label below 380px while preserving an accessible aria-label on the status dot.
 */
import { ConnectionStatus } from '../net/socket';

interface ConnectionBadgeProps {
  status: ConnectionStatus;
}

export function connectionStatusSummary(status: ConnectionStatus): {
  shortLabel: string;
  fullLabel: string;
  dotClass: string;
} {
  switch (status) {
    case 'live':
      return {
        shortLabel: 'Live',
        fullLabel: 'Live',
        dotClass: 'conn-dot conn-dot-live'
      };
    case 'connecting':
      return {
        shortLabel: 'Connecting...',
        fullLabel: 'Connecting...',
        dotClass: 'conn-dot conn-dot-idle'
      };
    case 'reconnecting':
      return {
        shortLabel: 'Reconnecting...',
        fullLabel: 'Reconnecting...',
        dotClass: 'conn-dot conn-dot-warn'
      };
    case 'offline':
      return {
        shortLabel: 'Offline',
        fullLabel: 'Offline: showing last known score',
        dotClass: 'conn-dot conn-dot-warn'
      };
  }
}

export function ConnectionBadge({ status }: ConnectionBadgeProps) {
  const { shortLabel, dotClass } = connectionStatusSummary(status);
  return (
    <span className="connection-pill" title={shortLabel}>
      <span className={dotClass} role="img" aria-label={`Connection: ${shortLabel}`} />
      <span className="connection-pill-label" aria-hidden="true">
        {shortLabel}
      </span>
    </span>
  );
}
