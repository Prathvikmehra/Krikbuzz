/**
 * Protected #/admin console page guarded by adminRouteState and backed by polling server endpoints.
 * Keeps fan/guest browsers free of /api/admin requests and preserves last good data when stale.
 */
import { RefreshCw } from 'lucide-react';
import { useEffect } from 'react';
import { adminRouteState, computeServerNowMs } from '../admin/adminLogic';
import { useAdminConsole } from '../admin/useAdminConsole';
import { useAuth } from '../auth/AuthContext';
import { ErrorState } from './ErrorState';
import { Skeleton } from './Skeleton';
import { AuditCard, ModerationLogCard, UsersCard } from './admin/ActivityCards';
import { BoostCard } from './admin/BoostCard';
import { QuotaCard } from './admin/QuotaCard';
import { SimulatorCard } from './admin/SimulatorCard';
import { SystemCard } from './admin/SystemCard';
import { Badge, Button, Card, Icon } from './kit';

export function AdminPage() {
  const { user, token, authLoading, logout } = useAuth();
  const routeState = adminRouteState({ user });
  const isAdmin = !authLoading && routeState === 'ok' && Boolean(token);

  useEffect(() => {
    if (!authLoading && routeState === 'login') {
      window.location.hash = '#/login?next=/admin';
    }
  }, [authLoading, routeState]);

  const consoleState = useAdminConsole(isAdmin, token, logout);

  if (authLoading) {
    return <Skeleton label="Checking session..." />;
  }

  if (routeState === 'login') {
    return (
      <Card as="section" aria-labelledby="admin-login-redirect">
        <h1 id="admin-login-redirect" style={{ marginTop: 0 }}>
          Sign in required
        </h1>
        <p className="muted">Redirecting to login for admin access...</p>
        <a className="ui-btn ui-btn-primary" href="#/login?next=/admin">
          Continue to log in
        </a>
      </Card>
    );
  }

  if (routeState === 'denied' || consoleState.forbidden) {
    return (
      <Card as="section" aria-labelledby="admin-denied-heading">
        <h1 id="admin-denied-heading" style={{ marginTop: 0 }}>
          Admin only
        </h1>
        <p className="muted">
          This operations console is restricted to administrator accounts. Fans can follow live
          matches, predict overs, chat, and ask questions from the match centre.
        </p>
        <a className="ui-btn ui-btn-secondary" href="#/">
          Back to matches
        </a>
      </Card>
    );
  }

  const overview = consoleState.overview;
  const demoMatch = overview?.matches.find((m) => m.id === 'demo') ?? overview?.matches[0];
  const serverNowMs = computeServerNowMs(
    overview?.generatedAt ?? null,
    consoleState.overviewSampledClientMs,
    consoleState.nowMs
  );
  const lastUpdatedText = consoleState.lastUpdatedClientMs
    ? new Date(consoleState.lastUpdatedClientMs).toLocaleTimeString([], { hour12: false })
    : '—';

  return (
    <div className="admin-page">
      <Card as="section" className="admin-header" aria-labelledby="admin-console-heading">
        <div>
          <div className="admin-header-meta">
            <h1 id="admin-console-heading" className="admin-title">
              Admin console
            </h1>
            <Badge tone="success">Admin</Badge>
            {consoleState.stale ? <Badge tone="warn">Stale</Badge> : null}
          </div>
          <p className="admin-note tabular" style={{ marginTop: '4px' }}>
            Signed in as <strong>{user?.name}</strong> · Last updated {lastUpdatedText}
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          disabled={consoleState.refreshing}
          onClick={() => void consoleState.refreshAll()}
        >
          <Icon icon={RefreshCw} size={16} />
          <span>{consoleState.refreshing ? 'Refreshing...' : 'Refresh'}</span>
        </Button>
      </Card>

      {consoleState.stale && consoleState.errorMessage ? (
        <ErrorState
          title="Admin data may be stale"
          message={consoleState.errorMessage}
          onRetry={() => void consoleState.refreshAll()}
        />
      ) : null}

      {consoleState.loading && !overview ? (
        <div className="admin-grid" aria-label="Loading admin overview">
          <Skeleton label="Loading simulator metrics..." />
          <Skeleton label="Loading AI quota and system status..." />
        </div>
      ) : overview && token ? (
        <div className="admin-grid">
          <SimulatorCard
            match={demoMatch}
            token={token}
            serverNowMs={serverNowMs}
            onActionDone={consoleState.refreshFastAndAudit}
          />
          <BoostCard
            boost={overview.boost}
            token={token}
            serverNowMs={serverNowMs}
            onActionDone={consoleState.refreshFastAndAudit}
          />
          <SystemCard
            build={overview.build}
            instance={overview.instance}
            instances={consoleState.instances}
          />
          <QuotaCard llm={overview.llm} status={consoleState.status} />
          <ModerationLogCard entries={consoleState.moderationLog} />
          <UsersCard counts={overview.counts} users={consoleState.users} />
          <AuditCard entries={consoleState.audit} />
        </div>
      ) : null}
    </div>
  );
}
