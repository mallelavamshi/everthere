import type { Env } from '../env';

/** Subscription statuses that let a family use paid features (Task 16 maintains them from RevenueCat). */
export const ACTIVE_PLAN_STATUSES = ['trial', 'active', 'grace'] as const;

/** True when the family is on a trial, a paid plan, or in the store's grace period. */
export async function hasActivePlan(env: Pick<Env, 'DB'>, familyId: string): Promise<boolean> {
  const row = await env.DB
    .prepare(`SELECT 1 AS ok FROM family_subscription WHERE family_id = ? AND status IN (${ACTIVE_PLAN_STATUSES.map(() => '?').join(', ')})`)
    .bind(familyId, ...ACTIVE_PLAN_STATUSES)
    .first<{ ok: number }>();
  return row != null;
}
