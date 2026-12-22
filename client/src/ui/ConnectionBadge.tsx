/**
 * Connection status pill showing whether the live match feed is connected, reconnecting, or offline.
 * Uses explicit text labels so status is never conveyed by colour alone.
 */
import { ConnectionStatus } from '../net/socket';

interface ConnectionBadgeProps {
  status: ConnectionStatus;
}

export function ConnectionBadge({ status }: ConnectionBadgeProps) {
  switch (status) {
    case 'live':
      return <span className="badge badge-accent">Live</span>;
    case 'connecting':
      return <span className="badge">Connecting...</span>;
    case 'reconnecting':
      return <span className="badge badge-warn">Reconnecting...</span>;
    case 'offline':
      return <span className="badge badge-warn">Offline: showing last known score</span>;
  }
}
