/**
 * Admin system and discovered instances card showing build commit and live load-balanced nodes.
 */
import { AdminOverviewResponse } from '../../api';
import { DiscoveredInstance, formatUptime } from '../../admin/adminLogic';
import { Badge, Card } from '../kit';

interface SystemCardProps {
  build: AdminOverviewResponse['build'] | undefined;
  instance: AdminOverviewResponse['instance'] | undefined;
  instances: readonly DiscoveredInstance[];
}

export function SystemCard({ build, instance, instances }: SystemCardProps) {
  return (
    <Card className="admin-card admin-card-wide" aria-labelledby="admin-system-heading">
      <div className="admin-card-head">
        <h2 id="admin-system-heading">System &amp; instances</h2>
        {build ? (
          <Badge tone="neutral">
            Commit {build.commit.slice(0, 7)}
          </Badge>
        ) : null}
      </div>

      {build && instance ? (
        <p className="admin-note tabular">
          Configured instances: <strong>{instance.count}</strong> · Started{' '}
          {new Date(build.startedAt).toLocaleString()}
        </p>
      ) : null}

      <div className="admin-table-wrap" tabIndex={0} role="region" aria-label="Discovered instances">
        <table>
          <caption className="admin-table-caption">
            Instances seen in the last 60 seconds
          </caption>
          <thead>
            <tr>
              <th scope="col">ID</th>
              <th scope="col">Leader</th>
              <th scope="col">Redis</th>
              <th scope="col">WS</th>
              <th scope="col">Ring seq</th>
              <th scope="col">Uptime</th>
            </tr>
          </thead>
          <tbody className="tabular">
            {instances.map((item) => (
              <tr key={item.id}>
                <td className="admin-mono">{item.shortId}</td>
                <td>{item.leader ? 'Yes' : 'No'}</td>
                <td>{item.redis}</td>
                <td>{item.wsConnections}</td>
                <td>{item.ringLastSeq ?? '—'}</td>
                <td>{formatUptime(item.uptimeSeconds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="admin-note">Instances are discovered by sampling the load balancer.</p>
    </Card>
  );
}
