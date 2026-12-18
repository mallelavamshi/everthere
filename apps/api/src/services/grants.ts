import type { Env } from '../env';

type E = Pick<Env, 'DB'>;

const DAY_MS = 86_400_000;
/** One goodwill grant per family per this long. */
export const GOODWILL_WINDOW_MS = 30 * DAY_MS;

export type ActiveGrant = { id: string; startsAt: number; endsAt: number };

/**
 * The comp (free plan) in force at `at`: not revoked, started, not ended. With several, the one that ends last.
 * A comp only applies when the family has no usable store plan (see billing.ts).
 */
export async function activeGrant(env: E, familyId: string, at: number): Promise<ActiveGrant | null> {
  const r = await env.DB
    .prepare(
      `SELECT id, starts_at, ends_at FROM plan_grant
       WHERE family_id = ? AND revoked_at IS NULL AND starts_at <= ? AND ends_at > ?
       ORDER BY ends_at DESC LIMIT 1`,
    )
    .bind(familyId, at, at)
    .first<{ id: string; starts_at: number; ends_at: number }>();
  return r ? { id: r.id, startsAt: r.starts_at, endsAt: r.ends_at } : null;
}

/** Adds `minutes` as a minute pack. The unique store_txn_id ('grant:<grantId>') makes a repeated grant credit once. */
export function grantMinutesStmts(env: E, familyId: string, minutes: number, grantId: string, now: number): D1PreparedStatement[] {
  return [
    env.DB
      .prepare('INSERT OR IGNORE INTO minute_pack (id, family_id, minutes, purchased_at, store_txn_id) VALUES (?, ?, ?, ?, ?)')
      .bind(`mp_grant_${grantId}`, familyId, minutes, now, `grant:${grantId}`),
  ];
}

export type CompInput = { id: string; familyId: string; startsAt: number; endsAt: number; reason: string; createdBy: string; now: number };

export function compStmt(env: E, c: CompInput): D1PreparedStatement {
  return env.DB
    .prepare('INSERT INTO plan_grant (id, family_id, starts_at, ends_at, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(c.id, c.familyId, c.startsAt, c.endsAt, c.reason, c.createdBy, c.now);
}

/** Ends a comp now (kept as history). Revoking twice keeps the first time. */
export function revokeGrantStmt(env: E, id: string, now: number): D1PreparedStatement {
  return env.DB.prepare('UPDATE plan_grant SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(now, id);
}

/** True when a goodwill pack ('grant:goodwill:<id>') was added to the family in the last 30 days. */
export async function goodwillUsedRecently(env: E, familyId: string, now: number): Promise<boolean> {
  const r = await env.DB
    .prepare("SELECT 1 AS x FROM minute_pack WHERE family_id = ? AND store_txn_id LIKE 'grant:goodwill:%' AND purchased_at > ? LIMIT 1")
    .bind(familyId, now - GOODWILL_WINDOW_MS)
    .first();
  return r != null;
}
