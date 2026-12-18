import type { Env } from '../env';
import { newId } from '../lib/ids';
import { recordOps } from './ops';
import { refundSql } from './refund';
import { getSettings } from './platform';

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

// ---- commission -------------------------------------------------------------------------------------------------

const MAX_OPEN = 200;

type Referral = {
  family_id: string;
  org_id: string;
  eligible: number;
  first_paid_at: number | null;
  real_calls: number;
  paid_months: number;
  status: string;
  amount_cents: number | null;
};

type Line = { id: string; amount_cents: number; created_at: number; statement_id: string | null; st_status: string | null; has_clawback: number };

/**
 * Re-checks one referral against the three rules and the refunds, and writes every change in one batch.
 * waiting + rules met: payable (amount fixed now) with a commission line. payable/paid + a refund after the line: a
 * clawback line of minus the amount; before payout the referral goes back to waiting (void when the plan has ended),
 * after payout it is clawed_back for good. Never touches an ineligible referral.
 */
export async function evaluateReferral(env: Pick<Env, 'DB'>, familyId: string, now: number): Promise<void> {
  const DB = env.DB;
  const ref = await DB.prepare('SELECT * FROM daycare_referral WHERE family_id = ?').bind(familyId).first<Referral>();
  if (!ref || ref.eligible !== 1) return;
  if (ref.status !== 'waiting' && ref.status !== 'payable' && ref.status !== 'paid') return;

  const settings = await getSettings(env);
  const [calls, months, org, sub] = await Promise.all([
    DB.prepare(
      `SELECT COUNT(*) AS n FROM comfort_session s
         JOIN child c ON c.id = s.child_id JOIN family f ON f.id = c.family_id
       WHERE c.family_id = ? AND f.kind <> 'daycare_demo' AND s.org_id = ? AND s.kind = 'child' AND s.status <> 'failed'
         AND s.duration_s >= ?
         AND s.caregiver_user_id NOT IN (SELECT user_id FROM family_member WHERE family_id = c.family_id AND role = 'parent')`,
    )
      .bind(familyId, ref.org_id, settings.daycare_real_call_min_seconds)
      .first<{ n: number }>(),
    DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN type IN ('INITIAL_PURCHASE', 'RENEWAL') AND period_type = 'NORMAL' THEN 1 ELSE 0 END), 0) AS paid,
         COALESCE(SUM(CASE WHEN ${refundSql()} THEN 1 ELSE 0 END), 0) AS refunds,
         MIN(CASE WHEN type IN ('INITIAL_PURCHASE', 'RENEWAL') AND period_type = 'NORMAL' THEN event_at END) AS first_paid
       FROM revenuecat_event WHERE family_id = ? AND outcome = 'applied'`,
    )
      .bind(familyId)
      .first<{ paid: number; refunds: number; first_paid: number | null }>(),
    DB.prepare('SELECT commission_cents FROM org WHERE id = ?').bind(ref.org_id).first<{ commission_cents: number | null }>(),
    DB.prepare('SELECT status, period_end FROM family_subscription WHERE family_id = ?').bind(familyId).first<{ status: string; period_end: number }>(),
  ]);
  const realCalls = calls?.n ?? 0;
  const paidMonths = Math.max(0, (months?.paid ?? 0) - (months?.refunds ?? 0));
  const firstPaidAt = months?.first_paid ?? ref.first_paid_at;
  const planEnded = !!sub && (sub.status === 'expired' || sub.status === 'cancelled') && sub.period_end <= now;

  const stmts: D1PreparedStatement[] = [];
  const update = (status: string, amount: number | null) =>
    DB.prepare(
      `UPDATE daycare_referral SET real_calls = ?, paid_months = ?, first_paid_at = ?, status = ?, amount_cents = ?, last_evaluated_at = ?
       WHERE family_id = ? AND status = ?`,
    ).bind(realCalls, paidMonths, firstPaidAt, status, amount, now, familyId, ref.status);

  if (ref.status === 'waiting') {
    if (realCalls >= settings.daycare_real_calls_required && paidMonths >= settings.daycare_paid_months_required) {
      const amount = org?.commission_cents ?? settings.daycare_commission_default_cents;
      // Guarded on the referral still waiting, so two evaluations racing append one line.
      stmts.push(
        DB.prepare(
          `INSERT INTO daycare_ledger (id, org_id, family_id, kind, amount_cents, created_at, statement_id)
           SELECT ?, ?, ?, 'commission', ?, ?, NULL WHERE EXISTS (SELECT 1 FROM daycare_referral WHERE family_id = ? AND status = 'waiting')`,
        ).bind(newId(), ref.org_id, familyId, amount, now, familyId),
        update('payable', amount),
      );
    } else if (planEnded) {
      stmts.push(update('void', null));
    } else {
      stmts.push(update('waiting', null));
    }
  } else {
    // payable or paid: look for a refund that came after the latest commission line and hasn't been answered yet.
    const line = await DB.prepare(
      `SELECT l.id, l.amount_cents, l.created_at, l.statement_id, st.status AS st_status,
              EXISTS (SELECT 1 FROM daycare_ledger k WHERE k.family_id = l.family_id AND k.kind = 'clawback' AND k.rowid > l.rowid) AS has_clawback
       FROM daycare_ledger l LEFT JOIN daycare_statement st ON st.id = l.statement_id
       WHERE l.family_id = ? AND l.kind = 'commission' ORDER BY l.rowid DESC LIMIT 1`,
    )
      .bind(familyId)
      .first<Line>();
    const refund =
      line && !line.has_clawback
        ? await DB.prepare(`SELECT 1 FROM revenuecat_event WHERE family_id = ? AND outcome = 'applied' AND ${refundSql()} AND received_at > ?`)
            .bind(familyId, line.created_at)
            .first()
        : null;
    if (!line || !refund) {
      stmts.push(update(ref.status, ref.amount_cents));
    } else {
      // The statement may be paid (or the line's statement closed) between the read above and this batch, so the batch
      // re-checks: the clawback joins the statement only while it is still open, and the status follows what is true then.
      const clawId = newId();
      const lineOnPaid = `EXISTS (SELECT 1 FROM daycare_ledger l JOIN daycare_statement s ON s.id = l.statement_id WHERE l.id = ? AND s.status = 'paid')`;
      stmts.push(
        DB.prepare(
          `INSERT INTO daycare_ledger (id, org_id, family_id, kind, amount_cents, created_at, statement_id)
           SELECT ?, ?, ?, 'clawback', ?, ?,
             CASE WHEN ? IS NOT NULL AND EXISTS (SELECT 1 FROM daycare_statement WHERE id = ? AND status = 'open') THEN ? ELSE NULL END
           WHERE NOT EXISTS (SELECT 1 FROM daycare_ledger k WHERE k.family_id = ? AND k.kind = 'clawback' AND k.rowid > (SELECT rowid FROM daycare_ledger WHERE id = ?))`,
        ).bind(clawId, ref.org_id, familyId, -line.amount_cents, now, line.statement_id, line.statement_id, line.statement_id, familyId, line.id),
        DB.prepare(
          `UPDATE daycare_statement SET total_cents = total_cents + ?
           WHERE id = ? AND status = 'open' AND EXISTS (SELECT 1 FROM daycare_ledger WHERE id = ? AND statement_id = ?)`,
        ).bind(-line.amount_cents, line.statement_id, clawId, line.statement_id),
        DB.prepare(
          `UPDATE daycare_referral SET real_calls = ?, paid_months = ?, first_paid_at = ?, last_evaluated_at = ?,
             status = CASE WHEN ${lineOnPaid} THEN 'clawed_back' ELSE ? END,
             amount_cents = CASE WHEN ${lineOnPaid} THEN amount_cents ELSE NULL END
           WHERE family_id = ? AND status IN ('payable', 'paid')
             AND EXISTS (SELECT 1 FROM daycare_ledger WHERE id = ?)`,
        ).bind(realCalls, paidMonths, firstPaidAt, now, line.id, planEnded ? 'void' : 'waiting', line.id, familyId, clawId),
      );
    }
  }
  await DB.batch(stmts);
}

/**
 * The daily pass: waiting and payable referrals, plus paid ones with a refund received after their latest commission
 * line. At most 200 a run, least recently evaluated first (never evaluated first), so every referral comes round.
 * Each is isolated: one failing is recorded and the rest still run.
 */
export async function evaluateOpenReferrals(env: Pick<Env, 'DB'>, now: number): Promise<number> {
  const { results } = await env.DB
    .prepare(
      `SELECT r.family_id FROM daycare_referral r
       WHERE r.eligible = 1 AND (
         r.status IN ('waiting', 'payable')
         OR (r.status = 'paid' AND EXISTS (
           SELECT 1 FROM revenuecat_event e
           WHERE e.family_id = r.family_id AND e.outcome = 'applied' AND ${refundSql('e.')}
             AND e.received_at > (SELECT MAX(created_at) FROM daycare_ledger WHERE family_id = r.family_id AND kind = 'commission'))))
       ORDER BY r.last_evaluated_at IS NOT NULL, r.last_evaluated_at, r.joined_at, r.family_id LIMIT ${MAX_OPEN}`,
    )
    .all<{ family_id: string }>();
  for (const r of results) {
    try {
      await evaluateReferral(env, r.family_id, now);
    } catch (e) {
      console.error('referrals: evaluate failed', r.family_id, e instanceof Error ? e.message : 'error');
      await recordOps(env, { source: 'cron', kind: 'referral_eval_failed', detail: e instanceof Error ? e.name : 'error' }, now);
    }
  }
  return results.length;
}

/** For the hooks: evaluates and never throws (a failure is logged and recorded, never breaking the webhook or call). */
export async function evaluateReferralSafe(env: Pick<Env, 'DB'>, familyId: string, now: number): Promise<void> {
  try {
    await evaluateReferral(env, familyId, now);
  } catch (e) {
    console.error('referrals: evaluate failed', e instanceof Error ? e.message : 'error');
    await recordOps(env, { source: 'api', kind: 'referral_evaluate_failed' }, now);
  }
}
