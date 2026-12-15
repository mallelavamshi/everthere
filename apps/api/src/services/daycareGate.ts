import { effectiveStatusSql } from './billing';

/**
 * What a daycare sees of a family (design 7.3), as one SQL table of (fid, cls) for every family, where cls is:
 * - 'demo'    the daycare's own demo family (kind 'daycare_demo' with this org): always shown, never "plan ended";
 * - 'paying'  a paid store plan (active, grace, or cancelled but still in its period) that is not a trial, or a current
 *             comp while the store plan isn't usable (the same rule as billing.ts);
 * - 'ended'   no usable plan, but it once had a subscription or a comp: shown as "Plan ended, calls paused";
 * - 'hidden'  everyone else (joined, no plan yet; or on a store trial).
 * `nowP` and `orgP` are the statement's placeholders for the time (ms) and the org id, e.g. '?1' and '?2'. Use numbered
 * placeholders throughout the statement. Only applied where billing is enforced (see billingEnabled).
 */
export const familyClassSql = (nowP: string, orgP: string): string => `(
  SELECT fid,
    CASE
      WHEN kind = 'daycare_demo' AND org_id = ${orgP} THEN 'demo'
      WHEN (eff IN ('active', 'grace', 'cancelled') AND is_trial = 0)
        OR (eff NOT IN ('trial', 'active', 'grace', 'cancelled')
            AND EXISTS (SELECT 1 FROM plan_grant g WHERE g.family_id = fid AND g.revoked_at IS NULL AND g.starts_at <= ${nowP} AND g.ends_at > ${nowP})) THEN 'paying'
      WHEN eff NOT IN ('trial', 'active', 'grace', 'cancelled')
        AND (has_sub = 1 OR EXISTS (SELECT 1 FROM plan_grant g WHERE g.family_id = fid)) THEN 'ended'
      ELSE 'hidden'
    END AS cls
  FROM (
    SELECT f.id AS fid, f.kind AS kind, f.org_id AS org_id, COALESCE(s.is_trial, 0) AS is_trial, s.family_id IS NOT NULL AS has_sub,
      ${effectiveStatusSql('s', nowP)} AS eff
    FROM family f LEFT JOIN family_subscription s ON s.family_id = f.id
  )
)`;
