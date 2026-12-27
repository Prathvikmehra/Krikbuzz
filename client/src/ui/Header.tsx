/**
 * Sticky 56px blurred app bar with brand mark, connection pill, and settings/account popover menu.
 * Houses Theme selector, Wicket alerts control, PWA install prompts, auth links, and status banners.
 */
import { ChevronDown, Download, LogOut, Shield, Sparkles, User } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useFx } from '../fx/FxContext';
import { ConnectionStatus } from '../net/socket';
import { usePwaInstall } from '../pwa/install';
import { useServiceWorkerUpdate } from '../pwa/register';
import { ThemePreference } from '../theme/preference';
import { useTheme } from '../theme/ThemeContext';
import { ConnectionBadge, connectionStatusSummary } from './ConnectionBadge';
import { BrandMark, Button, Icon, Menu, Monogram, SegmentedControl, SegmentedOption, teamInitials } from './kit';
import { WicketAlertsControl } from './WicketAlertsControl';

interface HeaderProps {
  connectionStatus?: ConnectionStatus;
  matchId?: string;
}

const THEME_OPTIONS: readonly SegmentedOption<ThemePreference>[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
];

export function Header({ connectionStatus, matchId }: HeaderProps) {
  const { user, logout } = useAuth();
  const { preference, setPreference } = useTheme();
  const { fxEnabled, setFxEnabled } = useFx();
  const { updateAvailable, updating, applyUpdate } = useServiceWorkerUpdate();
  const { canInstall, promptInstall, showIosHint, dismissIosHint } = usePwaInstall();

  const browserOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  const effectiveStatus: ConnectionStatus =
    connectionStatus ?? (browserOnline ? 'live' : 'offline');
  const statusInfo = connectionStatusSummary(effectiveStatus);

  return (
    <header className="site-header">
      <div className="header-inner">
        <a className="brand-link" href="#/">
          <BrandMark />
        </a>

        <div className="header-actions">
          <ConnectionBadge status={effectiveStatus} />

          <Menu
            triggerLabel={user ? `${teamInitials(user.name)} · ${user.name} menu` : 'Log in and settings menu'}
            panelLabel="Account and display settings"
            triggerContent={
              user ? (
                <>
                  <Monogram name={user.name} size="sm" decorative />
                  <Icon icon={ChevronDown} size={16} />
                </>
              ) : (
                <>
                  <Icon icon={User} size={18} />
                  <span>Log in</span>
                </>
              )
            }
          >
            {({ close }) => (
              <>
                <div className="menu-section">
                  {user ? (
                    <>
                      <div className="menu-user-row">
                        <div>
                          <div style={{ fontWeight: 700 }}>{user.name}</div>
                          <div className="muted" style={{ fontSize: '0.84rem' }}>
                            {user.email}
                          </div>
                        </div>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            close();
                            logout();
                          }}
                        >
                          <Icon icon={LogOut} size={16} />
                          Log out
                        </Button>
                      </div>
                      {user.role === 'admin' ? (
                        <div style={{ marginTop: '8px' }}>
                          <a
                            className="ui-btn ui-btn-secondary ui-btn-sm"
                            href="#/admin"
                            onClick={close}
                          >
                            <Icon icon={Shield} size={16} />
                            Admin console
                          </a>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <div className="menu-link-row">
                      <a className="ui-btn ui-btn-primary ui-btn-sm" href="#/login" onClick={close}>
                        Log in
                      </a>
                      <a className="ui-btn ui-btn-secondary ui-btn-sm" href="#/signup" onClick={close}>
                        Sign up
                      </a>
                    </div>
                  )}
                </div>

                <div className="menu-section">
                  <span className="label-caps muted">Theme</span>
                  <SegmentedControl
                    label="Theme preference"
                    value={preference}
                    options={THEME_OPTIONS}
                    onChange={setPreference}
                  />
                </div>

                <div className="menu-section">
                  <div className="fx-switch-row">
                    <span
                      id="celebrations-label"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 600 }}
                    >
                      <Icon icon={Sparkles} size={16} />
                      <span>Celebrations</span>
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-labelledby="celebrations-label"
                      aria-checked={fxEnabled}
                      className="fx-switch-btn"
                      onClick={() => setFxEnabled(!fxEnabled)}
                    >
                      <span>{fxEnabled ? 'On' : 'Off'}</span>
                    </button>
                  </div>
                </div>

                <WicketAlertsControl matchId={matchId ?? 'demo'} />

                {canInstall ? (
                  <div className="menu-section">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        void promptInstall();
                      }}
                    >
                      <Icon icon={Download} size={16} />
                      Install app
                    </Button>
                  </div>
                ) : null}

                {showIosHint ? (
                  <div className="menu-section">
                    <div className="ios-install-note" role="note">
                      <span>Share, then Add to Home Screen</span>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Dismiss install hint"
                        onClick={dismissIosHint}
                      >
                        Dismiss
                      </Button>
                    </div>
                  </div>
                ) : null}

                <div className="menu-section">
                  <div className="muted" style={{ fontSize: '0.84rem' }}>
                    <strong>Connection:</strong> {statusInfo.fullLabel}
                  </div>
                </div>
              </>
            )}
          </Menu>
        </div>
      </div>

      {updateAvailable ? (
        <div className="header-banners">
          <div className="update-banner" role="status">
            <span>New version available:</span>
            <Button variant="primary" size="sm" disabled={updating} onClick={applyUpdate}>
              {updating ? 'Updating...' : 'Update'}
            </Button>
          </div>
        </div>
      ) : null}
    </header>
  );
}
