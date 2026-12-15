import type { Env } from '../env';

type E = Pick<Env, 'DB'>;

/**
 * A family joined a daycare through an emailed invite. The first daycare to bring a family keeps it (the family id is
 * the key, and INSERT OR IGNORE leaves an existing row alone). A family that already had a plan is recorded as not
 * eligible for a referral reward.
 */
export async function onFamilyJoined(
  env: E,
  a: { familyId: string; orgId: string; inviteId: string; hadPlan: boolean; now: number },
): Promise<void> {
  await env.DB
    .prepare(
      `INSERT OR IGNORE INTO daycare_referral (family_id, org_id, invite_id, joined_at, eligible, ineligible_reason, status)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      a.familyId,
      a.orgId,
      a.inviteId,
      a.now,
      a.hadPlan ? 0 : 1,
      a.hadPlan ? 'already a customer' : null,
      a.hadPlan ? 'ineligible' : 'waiting',
    )
    .run();
}
