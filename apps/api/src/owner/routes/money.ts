import { Hono } from 'hono';
import { z } from 'zod';
import { ReasonBody } from '@everthere/shared';
import { apiError, readJson } from '../../http';
import { newId } from '../../lib/ids';
import { monthKey } from '../../services/creditGuard';
import { auditStmtIf } from '../audit';
import { requireConfirm } from '../confirm';
import { requireRole, type OwnerAppEnv } from '../roles';

const PaidBody = ReasonBody.extend({
  reference: z.string().trim().min(1).max(100),
  confirm: z.string().max(40).optional(),
});

/** Cents as a signed dollar string with two decimals ("15.00", "-15.00"): what the owner types to confirm. */
const dollars = (cents: number): string => (cents / 100).toFixed(2);

type LineRow = { id: string; family_id: string | null; kind: string; amount_cents: number; created_at: number; statement_id: string | null };

export function moneyRoutes() {
  const r = new Hono<OwnerAppEnv>();
  const ownerOnly = requireRole('owner');
  const readers = requireRole('owner', 'support');

  r.get('/owner/daycares/:id/money', readers, async (c) => {
    const id = c.req.param('id');
    const DB = c.env.DB;
    if (!(await DB.prepare('SELECT 1 FROM org WHERE id = ?').bind(id).first())) throw apiError('NOT_FOUND', 'Not found');
    const [referrals, unassigned, statements] = await Promise.all([
      DB.prepare('SELECT family_id, status, real_calls, paid_months, amount_cents FROM daycare_referral WHERE org_id = ? ORDER BY joined_at, family_id LIMIT 500')
        .bind(id)
        .all<{ family_id: string; status: string; real_calls: number; paid_months: number; amount_cents: number | null }>(),
      DB.prepare('SELECT id, family_id, kind, amount_cents, created_at, statement_id FROM daycare_ledger WHERE org_id = ? AND statement_id IS NULL ORDER BY rowid')
        .bind(id)
        .all<LineRow>(),
      DB.prepare(
        `SELECT id, period_month, total_cents, status, paid_at, paid_reference, paid_by FROM daycare_statement
         WHERE org_id = ? ORDER BY rowid DESC LIMIT 100`,
      )
        .bind(id)
        .all<{ id: string; period_month: string; total_cents: number; status: string; paid_at: number | null; paid_reference: string | null; paid_by: string | null }>(),
    ]);
    return c.json({
      referrals: referrals.results.map((x) => ({ familyId: x.family_id, status: x.status, realCalls: x.real_calls, paidMonths: x.paid_months, amountCents: x.amount_cents })),
      unassigned: unassigned.results.map((l) => ({ id: l.id, familyId: l.family_id, kind: l.kind, amountCents: l.amount_cents, createdAt: l.created_at })),
      statements: statements.results.map((s) => ({
        id: s.id,
        periodMonth: s.period_month,
        totalCents: s.total_cents,
        status: s.status,
        paidAt: s.paid_at,
        paidReference: s.paid_reference,
        paidBy: s.paid_by,
      })),
    });
  });

  // A statement takes every line not yet on one (commissions and clawbacks).
  r.post('/owner/daycares/:id/statements', ownerOnly, async (c) => {
    const body = ReasonBody.parse(await readJson(c));
    const orgId = c.req.param('id');
    const DB = c.env.DB;
    if (!(await DB.prepare('SELECT 1 FROM org WHERE id = ?').bind(orgId).first())) throw apiError('NOT_FOUND', 'Not found');
    const sum = await DB
      .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS total FROM daycare_ledger WHERE org_id = ? AND statement_id IS NULL')
      .bind(orgId)
      .first<{ n: number; total: number }>();
    if (!sum || sum.n === 0) throw apiError('INVALID', 'There is nothing to put on a statement yet.');
    const now = Date.now();
    const id = newId();
    const staff = c.get('staff');
    await DB.batch([
      // The total is summed by the same statement that claims the lines, so a line added meanwhile can't split them.
      DB.prepare(
        `INSERT INTO daycare_statement (id, org_id, period_month, total_cents, status)
         SELECT ?, ?, ?, SUM(amount_cents), 'open' FROM daycare_ledger WHERE org_id = ? AND statement_id IS NULL HAVING COUNT(*) > 0`,
      ).bind(id, orgId, monthKey(now), orgId),
      DB.prepare('UPDATE daycare_ledger SET statement_id = ? WHERE org_id = ? AND statement_id IS NULL AND EXISTS (SELECT 1 FROM daycare_statement WHERE id = ?)').bind(id, orgId, id),
      auditStmtIf(
        c.env,
        staff,
        { action: 'statement.create', targetType: 'statement', targetId: id, reason: body.reason, details: { lines: sum.n, totalCents: sum.total } },
        now,
        'EXISTS (SELECT 1 FROM daycare_statement WHERE id = ?)',
        [id],
      ),
    ]);
    // What was stored, not what was read before: a line added in between is in (or out of) both.
    const made = await DB
      .prepare('SELECT s.total_cents, (SELECT COUNT(*) FROM daycare_ledger WHERE statement_id = s.id) AS n FROM daycare_statement s WHERE s.id = ?')
      .bind(id)
      .first<{ total_cents: number; n: number }>();
    if (!made) throw apiError('INVALID', 'There is nothing to put on a statement yet.');
    return c.json({ id, lines: made.n, totalCents: made.total_cents }, 201);
  });

  r.post('/owner/statements/:id/paid', ownerOnly, async (c) => {
    const body = PaidBody.parse(await readJson(c));
    const id = c.req.param('id');
    const DB = c.env.DB;
    const st = await DB.prepare('SELECT id, total_cents, status FROM daycare_statement WHERE id = ?').bind(id).first<{ id: string; total_cents: number; status: string }>();
    if (!st) throw apiError('NOT_FOUND', 'Not found');
    if (st.status === 'paid') throw apiError('INVALID', 'This statement is already marked paid.');
    requireConfirm(body.confirm, dollars(st.total_cents));
    const now = Date.now();
    const staff = c.get('staff');
    // Still open and still the total that was confirmed: a line added or removed meanwhile changes nothing here.
    const open = `EXISTS (SELECT 1 FROM daycare_statement WHERE id = ? AND status = 'open' AND total_cents = ?)`;
    const res = await DB.batch([
      auditStmtIf(c.env, staff, { action: 'statement.paid', targetType: 'statement', targetId: id, reason: body.reason, details: { totalCents: st.total_cents } }, now, open, [id, st.total_cents]),
      // The referrals this statement pays out become paid (it must run before the statement itself closes): those whose
      // latest ledger line is a commission on this statement (one a clawback has cancelled, or a newer line, doesn't count).
      DB.prepare(
        `UPDATE daycare_referral SET status = 'paid'
         WHERE status = 'payable' AND family_id IN (
           SELECT l.family_id FROM daycare_ledger l
           WHERE l.statement_id = ? AND l.kind = 'commission'
             AND NOT EXISTS (SELECT 1 FROM daycare_ledger x WHERE x.family_id = l.family_id AND x.rowid > l.rowid))
           AND ${open}`,
      ).bind(id, id, st.total_cents),
      DB.prepare(`UPDATE daycare_statement SET status = 'paid', paid_at = ?, paid_reference = ?, paid_by = ? WHERE id = ? AND status = 'open' AND total_cents = ?`).bind(
        now,
        body.reference,
        staff.email,
        id,
        st.total_cents,
      ),
    ]);
    if (!res[2]!.meta.changes) {
      const now2 = await DB.prepare('SELECT status FROM daycare_statement WHERE id = ?').bind(id).first<{ status: string }>();
      throw apiError('INVALID', now2?.status === 'open' ? 'The total changed. Reload and confirm the new total.' : 'This statement is already marked paid.');
    }
    return c.json({ ok: true });
  });

  return r;
}
