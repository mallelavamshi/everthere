import type { Env } from '../env';
import { apiError } from '../http';
import { newId } from '../lib/ids';

export type Staff = { email: string; role: 'owner' | 'support' };

export type AuditEntry = {
  action: string;
  targetType: string;
  targetId: string | null;
  reason: string;
  /** Ids and amounts only, never names, emails or child data. */
  details?: Record<string, string | number | boolean | null>;
};

export function auditStmt(env: Pick<Env, 'DB'>, actor: Staff, e: AuditEntry, now: number): D1PreparedStatement {
  return env.DB
    .prepare(
      'INSERT INTO audit_log (id, at, actor_email, actor_role, action, target_type, target_id, reason, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(newId(), now, actor.email, actor.role, e.action, e.targetType, e.targetId, e.reason.trim(), e.details ? JSON.stringify(e.details) : null);
}

/** Like auditStmt, but the row is written only when `condition` (SQL with `?` marks bound from `binds`) holds. */
export function auditStmtIf(
  env: Pick<Env, 'DB'>,
  actor: Staff,
  e: AuditEntry,
  now: number,
  condition: string,
  binds: unknown[],
): D1PreparedStatement {
  if (e.reason.trim().length < 5) throw apiError('INVALID', 'A reason is required');
  return env.DB
    .prepare(
      `INSERT INTO audit_log (id, at, actor_email, actor_role, action, target_type, target_id, reason, details_json)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${condition}`,
    )
    .bind(newId(), now, actor.email, actor.role, e.action, e.targetType, e.targetId, e.reason.trim(), e.details ? JSON.stringify(e.details) : null, ...binds);
}

/** Every owner write goes through here: the audit row and the change succeed or fail together. */
export async function auditedBatch(
  env: Pick<Env, 'DB'>,
  actor: Staff,
  e: AuditEntry,
  stmts: D1PreparedStatement[],
  now = Date.now(),
): Promise<D1Result[]> {
  if (e.reason.trim().length < 5) throw apiError('INVALID', 'A reason is required');
  return env.DB.batch([auditStmt(env, actor, e, now), ...stmts]);
}
