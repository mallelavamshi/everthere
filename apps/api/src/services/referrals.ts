import type { Env } from '../env';
import { newId } from '../lib/ids';
import { recordOps } from './ops';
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
/** The same rule as billing's isRefund (a CANCELLATION with reason CUSTOMER_SUPPORT), as SQL over revenuecat_event. */
const REFUND_SQL = `type = 'CANCELLATION' AND cancel_reason = 'CUSTOMER_SUPPORT'`;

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
         COALESCE(SUM(CASE WHEN ${REFUND_SQL} THEN 1 ELSE 0 END), 0) AS refunds,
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
      `UPDATE daycare_referral SET real_calls = ?, paid_months = ?, first_paid_at = ?, status = ?, amount_cents = ?
       WHERE family_id = ? AND status = ?`,
    ).bind(realCalls, paidMonths, firstPaidAt, status, amount, familyId, ref.status);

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
        ? await DB.prepare(`SELECT 1 FROM revenuecat_event WHERE family_id = ? AND outcome = 'applied' AND ${REFUND_SQL} AND event_at > ?`)
            .bind(familyId, line.created_at)
            .first()
        : null;
    if (!line || !refund) {
      stmts.push(update(ref.status, ref.amount_cents));
    } else {
      const paidOut = line.st_status === 'paid';
      // Not yet paid out and on an open statement: the clawback joins it, so that statement nets the pair to 0.
      const onOpen = line.st_status === 'open';
      const clawId = newId();
      stmts.push(
        DB.prepare(
          `INSERT INTO daycare_ledger (id, org_id, family_id, kind, amount_cents, created_at, statement_id)
           SELECT ?, ?, ?, 'clawback', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM daycare_ledger k WHERE k.family_id = ? AND k.kind = 'clawback' AND k.rowid > (SELECT rowid FROM daycare_ledger WHERE id = ?))`,
        ).bind(clawId, ref.org_id, familyId, -line.amount_cents, now, onOpen ? line.statement_id : null, familyId, line.id),
      );
      if (onOpen) {
        stmts.push(
          DB.prepare(
            `UPDATE daycare_statement SET total_cents = total_cents + ?
             WHERE id = ? AND status = 'open' AND EXISTS (SELECT 1 FROM daycare_ledger WHERE id = ? AND statement_id = ?)`,
          ).bind(-line.amount_cents, line.statement_id, clawId, line.statement_id),
        );
      }
      stmts.push(update(paidOut ? 'clawed_back' : planEnded ? 'void' : 'waiting', paidOut ? ref.amount_cents : null));
    }
  }
  await DB.batch(stmts);
}

/** The daily pass: every waiting or payable referral, at most 200 a run (oldest first, so none starve). Each is isolated. */
export async function evaluateOpenReferrals(env: Pick<Env, 'DB'>, now: number): Promise<number> {
  const { results } = await env.DB
    .prepare(`SELECT family_id FROM daycare_referral WHERE status IN ('waiting', 'payable') AND eligible = 1 ORDER BY joined_at, family_id LIMIT ${MAX_OPEN}`)
    .all<{ family_id: string }>();
  for (const r of results) {
    try {
      await evaluateReferral(env, r.family_id, now);
    } catch (e) {
      console.error('referrals: evaluate failed', r.family_id, e instanceof Error ? e.message : 'error');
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
