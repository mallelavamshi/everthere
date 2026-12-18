import { PRICES, type OverviewDays, type OverviewView, type PlanStatus } from '@everthere/shared';
import type { Env } from '../env';
import { effectiveStatusSql, LAPSE_MS, PLAN_SECONDS } from './billing';
import { guardStatus } from './creditGuard';
import { PUSH_FAILED, PUSH_SENT } from './ops';

type E = Pick<Env, 'DB'>;

const DAY_MS = 86_400_000;
const round2 = (n: number): number => Math.round(n * 100) / 100;
const share = (n: number, d: number): number | null => (d > 0 ? n / d : null);
const dayKey = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const DAY_SQL = (col: string): string => `strftime('%Y-%m-%d', ${col} / 1000, 'unixepoch')`;

/** A daycare that is not demo-only: it has no members yet, or at least one real (non-demo) member. Alias the org table `o`. */
export const REAL_ORG_SQL = `NOT (EXISTS (SELECT 1 FROM org_member m WHERE m.org_id = o.id)
         AND NOT EXISTS (SELECT 1 FROM org_member m JOIN user u ON u.id = m.user_id WHERE m.org_id = o.id AND u.is_demo = 0))`;

/**
 * The families the owner numbers count, with each one's effective plan status at ?1 (a time in ms). The CASE below is
 * `effectiveStatus` in billing.ts written in SQL; metrics.test.ts checks the two agree for every kind of row. Left
 * out: families that are not 'standard' (demo and hackathon worlds) and any family with a demo user.
 */
const FAM_CTE = `fam AS (
  SELECT f.id AS id, COALESCE(s.is_trial, 0) AS is_trial, s.status AS raw, s.sub_started_at AS sub_started_at, s.period_end AS period_end,
    ${effectiveStatusSql('s', '?1')} AS eff,
    EXISTS (SELECT 1 FROM plan_grant g WHERE g.family_id = f.id AND g.revoked_at IS NULL AND g.starts_at <= ?1 AND g.ends_at > ?1) AS granted
  FROM family f LEFT JOIN family_subscription s ON s.family_id = f.id
  WHERE f.kind = 'standard'
    AND NOT EXISTS (SELECT 1 FROM family_member fm JOIN user u ON u.id = fm.user_id WHERE fm.family_id = f.id AND u.is_demo = 1)
)`;

const PAYING = `eff IN ('active', 'grace', 'cancelled') AND is_trial = 0`;

/** Each counted family and its effective status at `now` (what the Overview counts are built from). */
export async function familyStates(env: E, now: number): Promise<{ id: string; status: PlanStatus }[]> {
  const r = await env.DB.prepare(`WITH ${FAM_CTE} SELECT id, eff FROM fam ORDER BY id`).bind(now).all<{ id: string; eff: PlanStatus }>();
  return r.results.map((x) => ({ id: x.id, status: x.eff }));
}

export async function overview(env: E, opts: { days: OverviewDays; now: number }): Promise<OverviewView> {
  const { days, now } = opts;
  const since = Math.floor(now / DAY_MS) * DAY_MS - (days - 1) * DAY_MS;
  const db = env.DB;
  const q = <T>(sql: string, ...binds: unknown[]) => db.prepare(sql).bind(...binds).all<T>().then((r) => r.results);
  const one = async <T>(sql: string, ...binds: unknown[]): Promise<T> => (await q<T>(sql, ...binds))[0]!;
  // ?1 now, ?2 start of the period (UTC midnight of its first day)

  const [signups, active, counts, trials, churn, calls, packs, prices, avatars, push, daycares, referrals, owed, overdue, guard] = await Promise.all([
    q<{ day: string; n: number }>(
      `SELECT ${DAY_SQL('created_at')} AS day, COUNT(*) AS n FROM user
       WHERE is_demo = 0 AND id NOT IN (SELECT user_id FROM nanny_login)
         AND id NOT IN (SELECT fm.user_id FROM family_member fm JOIN family f ON f.id = fm.family_id WHERE f.kind = 'daycare_demo')
         AND created_at >= ?1 AND created_at <= ?2 GROUP BY day`,
      since, now,
    ),
    one<{ a7: number; a30: number }>(
      `WITH ${FAM_CTE}
       SELECT COUNT(DISTINCT CASE WHEN s.started_at >= ?1 - ${7 * DAY_MS} THEN c.family_id END) AS a7,
              COUNT(DISTINCT CASE WHEN s.started_at >= ?1 - ${30 * DAY_MS} THEN c.family_id END) AS a30
       FROM comfort_session s JOIN child c ON c.id = s.child_id JOIN fam ON fam.id = c.family_id
       WHERE s.kind = 'child' AND s.status != 'failed' AND s.started_at <= ?1`,
      now,
    ),
    one<{ paying: number; on_trial: number; comped: number }>(
      `WITH ${FAM_CTE}
       SELECT COALESCE(SUM(${PAYING}), 0) AS paying, COALESCE(SUM(eff = 'trial'), 0) AS on_trial,
              COALESCE(SUM(eff IN ('none', 'expired') AND granted = 1), 0) AS comped
       FROM fam`,
      now,
    ),
    one<{ started: number; paid: number }>(
      `WITH ${FAM_CTE},
       ev AS (
         SELECT family_id, type, period_type, COALESCE(event_at, received_at) AS t FROM revenuecat_event
         WHERE family_id IN (SELECT id FROM fam) AND type IS NOT NULL AND type != 'NON_RENEWING_PURCHASE'
           AND COALESCE(outcome, 'applied') = 'applied'
       ),
       first_ev AS (SELECT family_id, MIN(t) AS t0 FROM ev GROUP BY family_id),
       trial AS (
         SELECT DISTINCT fe.family_id AS family_id, fe.t0 AS t0 FROM first_ev fe
         JOIN ev ON ev.family_id = fe.family_id AND ev.t = fe.t0 AND ev.period_type = 'TRIAL'
         WHERE fe.t0 >= ?2 AND fe.t0 <= ?1
       )
       SELECT COUNT(*) AS started,
         COALESCE(SUM(EXISTS (
           SELECT 1 FROM ev WHERE ev.family_id = trial.family_id AND ev.period_type = 'NORMAL' AND ev.t > trial.t0
             AND ev.type IN ('INITIAL_PURCHASE', 'RENEWAL', 'PRODUCT_CHANGE', 'UNCANCELLATION')
         )), 0) AS paid
       FROM trial`,
      now, since,
    ),
    // Paying at the start of the period: families paying now that began paying earlier, plus the ones that lapsed since.
    // A lapse is dated by when the plan stopped being usable (period end, plus the grace for a missed webhook).
    one<{ retained: number; churned: number }>(
      `WITH ${FAM_CTE}
       SELECT COALESCE(SUM(${PAYING} AND (sub_started_at IS NULL OR sub_started_at < ?2)), 0) AS retained,
         COALESCE(SUM(eff = 'expired' AND is_trial = 0 AND period_end IS NOT NULL AND
           (CASE WHEN raw IN ('trial', 'active', 'grace') THEN period_end + ${LAPSE_MS} ELSE period_end END) BETWEEN ?2 AND ?1
           AND (sub_started_at IS NULL OR sub_started_at < ?2)), 0) AS churned
       FROM fam`,
      now, since,
    ),
    q<{ day: string; calls: number; seconds: number; cost: number }>(
      `WITH ${FAM_CTE}
       SELECT ${DAY_SQL('s.started_at')} AS day, COUNT(*) AS calls, COALESCE(SUM(s.duration_s), 0) AS seconds, COALESCE(SUM(s.cost_usd), 0) AS cost
       FROM comfort_session s JOIN child c ON c.id = s.child_id JOIN fam ON fam.id = c.family_id
       WHERE s.kind = 'child' AND s.status != 'failed' AND s.started_at >= ?2 AND s.started_at <= ?1 GROUP BY day`,
      now, since,
    ),
    q<{ day: string; n: number }>(
      `WITH ${FAM_CTE}
       SELECT ${DAY_SQL('purchased_at')} AS day, COUNT(*) AS n FROM minute_pack
       WHERE family_id IN (SELECT id FROM fam) AND store_txn_id NOT LIKE 'grant:%' AND purchased_at >= ?2 AND purchased_at <= ?1 GROUP BY day`,
      now, since,
    ),
    q<{ day: string; usd: number }>(
      `WITH ${FAM_CTE}
       SELECT ${DAY_SQL('COALESCE(event_at, received_at)')} AS day, SUM(price_usd) AS usd FROM revenuecat_event
       WHERE family_id IN (SELECT id FROM fam) AND price_usd > 0 AND COALESCE(outcome, 'applied') = 'applied'
         AND COALESCE(event_at, received_at) >= ?2 AND COALESCE(event_at, received_at) <= ?1 GROUP BY day`,
      now, since,
    ),
    one<{ started: number; ready: number; failed: number }>(
      `WITH ${FAM_CTE}
       SELECT COUNT(*) AS started, COALESCE(SUM(a.status IN ('ready', 'approved')), 0) AS ready, COALESCE(SUM(a.status = 'failed'), 0) AS failed
       FROM avatar a
       WHERE a.created_at >= ?2 AND a.created_at <= ?1
         AND EXISTS (SELECT 1 FROM family_member fm WHERE fm.user_id = a.user_id AND fm.family_id IN (SELECT id FROM fam))`,
      now, since,
    ),
    one<{ sent: number; failed: number }>(
      `SELECT COALESCE(SUM(CASE WHEN kind = ? THEN status_code END), 0) AS sent, COALESCE(SUM(CASE WHEN kind = ? THEN status_code END), 0) AS failed
       FROM ops_event WHERE kind IN (?, ?) AND at >= ? AND at <= ?`,
      PUSH_SENT, PUSH_FAILED, PUSH_SENT, PUSH_FAILED, since, now,
    ),
    one<{ pending: number; approved: number }>(
      `SELECT COALESCE(SUM(status = 'pending'), 0) AS pending, COALESCE(SUM(status = 'approved'), 0) AS approved FROM org o
       WHERE ${REAL_ORG_SQL}`,
    ),
    // A family a daycare brought counts once it pays (or has paid); a family still waiting does not.
    one<{ n: number }>(
      `WITH ${FAM_CTE}
       SELECT COUNT(*) AS n FROM daycare_referral WHERE family_id IN (SELECT id FROM fam) AND eligible = 1 AND (first_paid_at IS NOT NULL OR status IN ('qualified', 'payable', 'paid'))`,
      now,
    ),
    // Commission owed: ledger lines (clawbacks are negative) not on a statement that has been paid.
    one<{ cents: number }>(
      `SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM daycare_ledger
       WHERE (statement_id IS NULL OR statement_id NOT IN (SELECT id FROM daycare_statement WHERE status = 'paid'))
         AND org_id IN (SELECT o.id FROM org o WHERE ${REAL_ORG_SQL})`,
    ),
    one<{ n: number }>(`SELECT COUNT(*) AS n FROM deletion_request WHERE status = 'open' AND due_at IS NOT NULL AND due_at < ?`, now),
    guardStatus(env as Env, now),
  ]);

  const perDay = <T extends { day: string }>(rows: T[]) => new Map(rows.map((r) => [r.day, r]));
  const sMap = perDay(signups);
  const cMap = perDay(calls);
  const pMap = perDay(packs);
  const rMap = perDay(prices);
  const dailyPlan = (counts.paying * PRICES.planUsd) / 30;

  const signupsByDay: OverviewView['signupsByDay'] = [];
  const callsByDay: OverviewView['callsByDay'] = [];
  for (let i = 0; i < days; i++) {
    const day = dayKey(since + i * DAY_MS);
    signupsByDay.push({ day, n: sMap.get(day)?.n ?? 0 });
    const c = cMap.get(day);
    const priced = rMap.get(day);
    const estimate = dailyPlan + (pMap.get(day)?.n ?? 0) * PRICES.packUsd;
    callsByDay.push({
      day,
      calls: c?.calls ?? 0,
      minutes: round2((c?.seconds ?? 0) / 60),
      costUsd: round2(c?.cost ?? 0),
      revenueUsd: round2(priced ? priced.usd : estimate),
    });
  }

  const packCount = packs.reduce((n, r) => n + r.n, 0);
  const totalSeconds = calls.reduce((n, r) => n + r.seconds, 0);
  const totalCost = calls.reduce((n, r) => n + r.cost, 0);
  const mrrGross = counts.paying * PRICES.planUsd;

  return {
    signupsByDay,
    activeFamilies7: active.a7,
    activeFamilies30: active.a30,
    trialsStarted: trials.started,
    trialToPaid: share(trials.paid, trials.started),
    paying: counts.paying,
    onTrial: counts.on_trial,
    comped: counts.comped,
    mrrGross: round2(mrrGross),
    mrrNet: round2(mrrGross * (1 - PRICES.storeShare)),
    packSales: { count: packCount, usd: round2(packCount * PRICES.packUsd) },
    churn: share(churn.churned, churn.retained + churn.churned),
    callsByDay,
    costPerMinute: totalSeconds > 0 ? totalCost / (totalSeconds / 60) : null,
    pricePerIncludedMinute: PRICES.planUsd / (PLAN_SECONDS / 60),
    avatarBuilds: { started: avatars.started, ready: avatars.ready, failed: avatars.failed, failureRate: share(avatars.failed, avatars.ready + avatars.failed) },
    push: { sent: push.sent, failed: push.failed },
    daycares: { pending: daycares.pending, approved: daycares.approved, familiesBrought: referrals.n, commissionOwedCents: owed.cents },
    deletionOverdue: overdue.n,
    capWarn: guard.warn,
  };
}
