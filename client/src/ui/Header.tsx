/**
 * Sticky site header displaying the Krikbuzz Live wordmark, connection badge, PWA install/update controls, and auth.
 * Shows the signed-in user's name with a Log out button, or a Log in link when signed out.
 */
import { useAuth } from '../auth/AuthContext';
import { ConnectionStatus } from '../net/socket';
import { usePwaInstall } from '../pwa/install';
import { useServiceWorkerUpdate } from '../pwa/register';
import { ConnectionBadge } from './ConnectionBadge';

interface HeaderProps {
  connectionStatus?: ConnectionStatus;
}

export function Header({ connectionStatus }: HeaderProps) {
  const { user, logout } = useAuth();
  const { updateAvailable, updating, applyUpdate } = useServiceWorkerUpdate();
  const { canInstall, promptInstall, showIosHint, dismissIosHint } = usePwaInstall();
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

          {canInstall ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={promptInstall}
            >
              Install app
            </button>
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

      {updateAvailable ? (
        <div className="update-banner" role="status">
          <span>New version available:</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={updating}
            onClick={applyUpdate}
          >
            {updating ? 'Updating...' : 'Update'}
          </button>
        </div>
      ) : null}

      {showIosHint ? (
        <div className="ios-install-note" role="note">
          <span>Share, then Add to Home Screen</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            aria-label="Dismiss install hint"
            onClick={dismissIosHint}
          >
            Dismiss
          </button>
        </div>
      ) : null}
    </header>
  );
}
