/**
 * Admin read-only tables for moderation log blocks, users/activity stats, and the privileged audit trail.
 * Uses accessible captions, th scope attributes, focusable horizontal scroll containers, and masked emails.
 */
import {
  AdminAuditEntryItem,
  AdminModerationEntry,
  AdminOverviewCounts,
  AdminUserSummaryItem
} from '../../api';
import { formatMaskedEmail } from '../../admin/adminLogic';
import { Badge, Card } from '../kit';

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString([], { hour12: false });
}

export function ModerationLogCard({ entries }: { entries: readonly AdminModerationEntry[] | null }) {
  return (
    <Card className="admin-card admin-card-desktop-wide" aria-labelledby="admin-modlog-heading">
      <div className="admin-card-head">
        <h2 id="admin-modlog-heading">Moderation log</h2>
        <Badge tone="neutral">{entries ? `${entries.length} entries` : 'Loading'}</Badge>
      </div>

      {entries && entries.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Nothing blocked yet
        </p>
      ) : entries ? (
        <div className="admin-table-wrap" tabIndex={0} role="region" aria-label="Moderation log">
          <table>
            <caption className="admin-table-caption">Recent blocked messages (60-char excerpts)</caption>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Layer</th>
                <th scope="col">Category</th>
                <th scope="col">Excerpt</th>
                <th scope="col">User</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="tabular">{formatShortTime(entry.createdAt)}</td>
                  <td>{entry.layer}</td>
                  <td>{entry.category ?? '—'}</td>
                  <td>{entry.excerpt}</td>
                  <td>{entry.userName ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Card>
  );
}

export function UsersCard({
  counts,
  users
}: {
  counts: AdminOverviewCounts | undefined;
  users: readonly AdminUserSummaryItem[] | null;
}) {
  return (
    <Card className="admin-card admin-card-full" aria-labelledby="admin-users-heading">
      <div className="admin-card-head">
        <h2 id="admin-users-heading">Users &amp; activity</h2>
      </div>

      {counts ? (
        <div className="admin-stat-tiles">
          <div className="admin-stat-tile">
            <span className="label-caps muted">Fans</span>
            <span className="admin-stat-value">{counts.usersByRole.fan}</span>
          </div>
          <div className="admin-stat-tile">
            <span className="label-caps muted">Admins</span>
            <span className="admin-stat-value">{counts.usersByRole.admin}</span>
          </div>
          <div className="admin-stat-tile">
            <span className="label-caps muted">Chats</span>
            <span className="admin-stat-value">{counts.chatMessages}</span>
          </div>
          <div className="admin-stat-tile">
            <span className="label-caps muted">Predictions</span>
            <span className="admin-stat-value">{counts.predictions}</span>
          </div>
          <div className="admin-stat-tile">
            <span className="label-caps muted">Push subs</span>
            <span className="admin-stat-value">{counts.pushSubscriptions}</span>
          </div>
        </div>
      ) : null}

      {users ? (
        <div className="admin-table-wrap" tabIndex={0} role="region" aria-label="Newest users">
          <table>
            <caption className="admin-table-caption">Newest accounts (emails masked)</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Joined</th>
                <th scope="col">Chats</th>
                <th scope="col">Predictions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td className="admin-mono">{formatMaskedEmail(u.emailMasked)}</td>
                  <td>{u.role}</td>
                  <td className="tabular">{new Date(u.createdAt).toLocaleDateString()}</td>
                  <td className="tabular">{u.chatCount}</td>
                  <td className="tabular">{u.predictionCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Card>
  );
}

export function AuditCard({ entries }: { entries: readonly AdminAuditEntryItem[] | null }) {
  return (
    <Card className="admin-card admin-card-desktop-wide" aria-labelledby="admin-audit-heading">
      <div className="admin-card-head">
        <h2 id="admin-audit-heading">Audit trail</h2>
        <Badge tone="neutral">{entries ? `Latest ${entries.length}` : 'Loading'}</Badge>
      </div>

      {entries && entries.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          No admin actions recorded yet.
        </p>
      ) : entries ? (
        <div className="admin-table-wrap" tabIndex={0} role="region" aria-label="Audit trail">
          <table>
            <caption className="admin-table-caption">Latest 20 privileged admin and system actions</caption>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Admin</th>
                <th scope="col">Action</th>
                <th scope="col">Params</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="tabular">{formatShortTime(entry.createdAt)}</td>
                  <td>{entry.adminName}</td>
                  <td>{entry.action}</td>
                  <td className="admin-mono">{JSON.stringify(entry.params)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Card>
  );
}
