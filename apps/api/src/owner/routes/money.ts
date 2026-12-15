import { Hono } from 'hono';
import { z } from 'zod';
import { ReasonBody, type OwnerDaycareMoney, type OwnerLedgerLine, type OwnerMoneyRow } from '@everthere/shared';
import { apiError, readJson } from '../../http';
import { newId } from '../../lib/ids';
import { monthKey } from '../../services/creditGuard';
import { REAL_ORG_SQL } from '../../services/metrics';
import { auditStmtIf } from '../audit';
import { requireConfirm } from '../confirm';
import { getSettings } from '../../services/platform';
import { requireRole, type OwnerAppEnv } from '../roles';

const PaidBody = ReasonBody.extend({
  reference: z.string().trim().min(1).max(100),
  confirm: z.string().max(40).optional(),
});

/** Cents as a signed dollar string with two decimals ("15.00", "-15.00"): what the owner types to confirm. */
const dollars = (cents: number): string => (cents / 100).toFixed(2);

const CREDIT_STATEMENT = 'These lines add up to a credit. It stays until new commission outweighs it.';
const CREDIT_PAID = "This statement is a credit, so there's nothing to pay.";

/** "Mia's family" (the first child's first name), else "Family": the same names the family search uses, never an email. */
async function familyLabels(DB: D1Database, ids: (string | null)[]): Promise<(id: string | null) => string> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (want.length > 0) {
    const { results } = await DB.prepare('SELECT family_id, name FROM child WHERE family_id IN (SELECT value FROM json_each(?)) ORDER BY name, id')
      .bind(JSON.stringify(want))
      .all<{ family_id: string; name: string }>();
    for (const k of results) {
      const first = k.name.trim().split(/\s+/)[0];
      if (first && !names.has(k.family_id)) names.set(k.family_id, `${first}'s family`);
    }
  }
  return (id) => (id ? (names.get(id) ?? 'Family') : 'Family');
}

type LineRow = { id: string; family_id: string | null; kind: string; amount_cents: number; created_at: number; statement_id: string | null };

export function moneyRoutes() {
  const r = new Hono<OwnerAppEnv>();
  const ownerOnly = requireRole('owner');
  const readers = requireRole('owner', 'support');

  // What each daycare is owed and which statements are still unpaid (demo daycares left out, as on the Overview).
  r.get('/owner/money', readers, async (c) => {
    const DB = c.env.DB;
    const [orgs, owed, open] = await Promise.all([
      DB.prepare(
        `SELECT o.id, o.name FROM org o WHERE ${REAL_ORG_SQL} ORDER BY o.name, o.id`,
      ).all<{ id: string; name: string }>(),
      DB.prepare(
        `SELECT org_id, SUM(amount_cents) AS cents FROM daycare_ledger
         WHERE statement_id IS NULL OR statement_id NOT IN (SELECT id FROM daycare_statement WHERE status = 'paid') GROUP BY org_id`,
      ).all<{ org_id: string; cents: number }>(),
      DB.prepare(`SELECT id, org_id, period_month, total_cents FROM daycare_statement WHERE status = 'open' ORDER BY rowid`).all<{ id: string; org_id: string; period_month: string; total_cents: number }>(),
    ]);
    const owedBy = new Map(owed.results.map((x) => [x.org_id, x.cents]));
    const daycares: OwnerMoneyRow[] = orgs.results
      .map((o) => ({
        orgId: o.id,
        name: o.name,
        owedCents: owedBy.get(o.id) ?? 0,
        unpaidStatements: open.results.filter((s) => s.org_id === o.id).map((s) => ({ id: s.id, periodMonth: s.period_month, totalCents: s.total_cents })),
      }))
      .filter((d) => d.owedCents !== 0 || d.unpaidStatements.length > 0);
    return c.json({ daycares });
  });

  r.get('/owner/daycares/:id/money', readers, async (c) => {
    const id = c.req.param('id');
    const DB = c.env.DB;
    if (!(await DB.prepare('SELECT 1 FROM org WHERE id = ?').bind(id).first())) throw apiError('NOT_FOUND', 'Not found');
    const [referrals, lines, statements, settings] = await Promise.all([
      DB.prepare('SELECT family_id, status, real_calls, paid_months, amount_cents FROM daycare_referral WHERE org_id = ? ORDER BY joined_at, family_id LIMIT 500')
        .bind(id)
        .all<{ family_id: string; status: string; real_calls: number; paid_months: number; amount_cents: number | null }>(),
      DB.prepare('SELECT id, family_id, kind, amount_cents, created_at, statement_id FROM daycare_ledger WHERE org_id = ? ORDER BY rowid')
        .bind(id)
        .all<LineRow>(),
      DB.prepare(
        `SELECT id, period_month, total_cents, status, paid_at, paid_reference, paid_by FROM daycare_statement
         WHERE org_id = ? ORDER BY rowid DESC LIMIT 100`,
      )
        .bind(id)
        .all<{ id: string; period_month: string; total_cents: number; status: string; paid_at: number | null; paid_reference: string | null; paid_by: string | null }>(),
      getSettings(c.env),
    ]);
    const label = await familyLabels(DB, [...referrals.results.map((x) => x.family_id), ...lines.results.map((l) => l.family_id)]);
    const line = (l: LineRow): OwnerLedgerLine => ({ id: l.id, familyId: l.family_id, familyLabel: label(l.family_id), kind: l.kind, amountCents: l.amount_cents, createdAt: l.created_at });
    const view: OwnerDaycareMoney = {
      // What the progress text and the "use the default" amount are measured against.
      settings: {
        commissionDefaultCents: settings.daycare_commission_default_cents,
        realCallsRequired: settings.daycare_real_calls_required,
        paidMonthsRequired: settings.daycare_paid_months_required,
        demoMinutesDefault: settings.daycare_demo_minutes_monthly,
      },
      referrals: referrals.results.map((x) => ({ familyId: x.family_id, familyLabel: label(x.family_id), status: x.status, realCalls: x.real_calls, paidMonths: x.paid_months, amountCents: x.amount_cents })),
      unassigned: lines.results.filter((l) => l.statement_id === null).map(line),
      statements: statements.results.map((s) => ({
        id: s.id,
        periodMonth: s.period_month,
        totalCents: s.total_cents,
        status: s.status,
        paidAt: s.paid_at,
        paidReference: s.paid_reference,
        paidBy: s.paid_by,
        lines: lines.results.filter((l) => l.statement_id === s.id).map(line),
      })),
    };
    return c.json(view);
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
    // A clawback after payout waits for the next statement; a credit is never written off.
    if (sum.total < 0) throw apiError('INVALID', CREDIT_STATEMENT);
    const now = Date.now();
    const id = newId();
    const staff = c.get('staff');
    await DB.batch([
      // The total is summed by the same statement that claims the lines, so a line added meanwhile can't split them.
      DB.prepare(
        `INSERT INTO daycare_statement (id, org_id, period_month, total_cents, status)
         SELECT ?, ?, ?, SUM(amount_cents), 'open' FROM daycare_ledger WHERE org_id = ? AND statement_id IS NULL HAVING COUNT(*) > 0 AND SUM(amount_cents) >= 0`,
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
    if (!made) {
      // Lines changed between the check and the insert: say which of the two it is now.
      const again = await DB.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM daycare_ledger WHERE org_id = ? AND statement_id IS NULL').bind(orgId).first<{ total: number }>();
      throw apiError('INVALID', (again?.total ?? 0) < 0 ? CREDIT_STATEMENT : 'There is nothing to put on a statement yet.');
    }
    return c.json({ id, lines: made.n, totalCents: made.total_cents }, 201);
  });

  r.post('/owner/statements/:id/paid', ownerOnly, async (c) => {
    const body = PaidBody.parse(await readJson(c));
    const id = c.req.param('id');
    const DB = c.env.DB;
    const st = await DB.prepare('SELECT id, total_cents, status FROM daycare_statement WHERE id = ?').bind(id).first<{ id: string; total_cents: number; status: string }>();
    if (!st) throw apiError('NOT_FOUND', 'Not found');
    if (st.status === 'paid') throw apiError('INVALID', 'This statement is already marked paid.');
    if (st.total_cents < 0) throw apiError('INVALID', CREDIT_PAID);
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
