/**
 * Sticky site header displaying the Krikbuzz Live wordmark, connection badge, and user auth controls.
 * Shows the signed-in user's name with a Log out button, or a Log in link when signed out.
 */
import { useAuth } from '../auth/AuthContext';
import { ConnectionStatus } from '../net/socket';
import { ConnectionBadge } from './ConnectionBadge';

interface HeaderProps {
  connectionStatus?: ConnectionStatus;
}

export function Header({ connectionStatus }: HeaderProps) {
  const { user, logout } = useAuth();
  const fallbackStatus: ConnectionStatus =
    typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'live';

  return (
    <header className="site-header">
      <div className="header-inner">
        <a className="brand-link" href="#/">
          Krikbuzz Live
        </a>

        <div className="header-actions">
          {connectionStatus ? (
            <ConnectionBadge status={connectionStatus} />
          ) : fallbackStatus === 'offline' ? (
            <ConnectionBadge status="offline" />
          ) : null}

          {user ? (
            <div className="header-user">
              <span className="muted" style={{ fontWeight: 600 }}>
                {user.name}
              </span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={logout}>
                Log out
              </button>
            </div>
          ) : (
            <a className="btn btn-secondary btn-sm" href="#/login">
              Log in
            </a>
          )}
        </div>
      </div>
    </header>
  );
}
