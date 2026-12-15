import type { Env } from '../env';

/**
 * A family joined a daycare through an emailed invite. Returns the statement that records it, to run in the same batch as
 * the accept: it writes only when the invite is now joined by this request (`joinedAt`). The first daycare to bring a
 * family keeps it (the family id is the key, and INSERT OR IGNORE leaves an existing row alone). A family that was
 * already a customer is recorded as not eligible for a referral reward.
 */
export function onFamilyJoined(
  env: Pick<Env, 'DB'>,
  a: { familyId: string; orgId: string; inviteId: string; hadPlan: boolean; now: number },
): D1PreparedStatement {
  return env.DB
    .prepare(
      `INSERT OR IGNORE INTO daycare_referral (family_id, org_id, invite_id, joined_at, eligible, ineligible_reason, status)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM family_invite WHERE id = ? AND status = 'joined' AND joined_at = ?)`,
    )
    .bind(
      a.familyId,
      a.orgId,
      a.inviteId,
      a.now,
      a.hadPlan ? 0 : 1,
      a.hadPlan ? 'already a customer' : null,
      a.hadPlan ? 'ineligible' : 'waiting',
      a.inviteId,
      a.now,
    );
}
