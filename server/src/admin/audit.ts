/**
 * Admin audit trail recorder persisting privileged operator actions and system auto-resumes.
 * Retains the newest 500 entries by pruning cheaply on every 50th insert.
 */
import { query } from '../db';

const AUDIT_RETENTION_LIMIT = 500;
const AUDIT_PRUNE_EVERY = 50;

export interface RecordAdminAuditInput {
  adminId: string | null;
  adminName: string;
  action: string;
  params?: Record<string, unknown>;
}

export async function recordAdminAudit(input: RecordAdminAuditInput): Promise<void> {
  const res = await query<{ id: string | number }>(
    `INSERT INTO admin_audit (admin_id, admin_name, action, params)
     VALUES ($1, $2, $3, $4::jsonb)
     RETURNING id`,
    [input.adminId, input.adminName, input.action, JSON.stringify(input.params ?? {})]
  );

  const insertedId = Number(res.rows[0]?.id ?? 0);
  if (insertedId > 0 && insertedId % AUDIT_PRUNE_EVERY === 0) {
    await query(
      `DELETE FROM admin_audit
       WHERE id NOT IN (
         SELECT id FROM admin_audit
         ORDER BY created_at DESC, id DESC
         LIMIT $1
       )`,
      [AUDIT_RETENTION_LIMIT]
    );
  }
}
