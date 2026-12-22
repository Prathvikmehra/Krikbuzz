/**
 * Sticky site header displaying the Krikbuzz Live wordmark and connection status badge.
 * Uses a semantic header landmark with a 44px+ accessible home link.
 */
import { ConnectionStatus } from '../net/socket';
import { ConnectionBadge } from './ConnectionBadge';

interface HeaderProps {
  connectionStatus?: ConnectionStatus;
}

export function Header({ connectionStatus }: HeaderProps) {
  const fallbackStatus: ConnectionStatus =
    typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'live';

  return (
    <header className="site-header">
      <div className="header-inner">
        <a className="brand-link" href="#/">
          Krikbuzz Live
        </a>
        {connectionStatus ? (
          <ConnectionBadge status={connectionStatus} />
        ) : fallbackStatus === 'offline' ? (
          <ConnectionBadge status="offline" />
        ) : null}
      </div>
    </header>
  );
}
