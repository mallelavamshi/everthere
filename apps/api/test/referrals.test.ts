import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { createOwnerApp } from '../src/owner/app';
import { applyRevenueCatEvent, recordUsage } from '../src/services/billing';
import { evaluateOpenReferrals, evaluateReferral } from '../src/services/referrals';
import { runCron, CRON_DAILY } from '../src/cron';
import type { Env } from '../src/env';
import { seedRows } from './helpers';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const BOSS = 'boss@x.com';
const SAM = 'sam@x.com';
const e: Env = { ...env, OWNER_EMAILS: BOSS };
const ownerApp = createOwnerApp({ verify: async (t) => ({ email: t }) });
type Json = Record<string, any>;
const call = (method: string, path: string, who: string, body?: unknown) =>
  ownerApp.request(
    path,
    { method, headers: { 'Cf-Access-Jwt-Assertion': who, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) },
    e,
  );
const q = <T = Json>(sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b).all<T>().then((r) => r.results);
const REASON = 'Monthly commission run';

await seedRows(env, { owner_staff: [{ email: SAM, role: 'support', added_by: BOSS, added_at: 1 }] });

/** Org `${p}o` (teacher `${p}t`), family `${p}f` (parent `${p}p`, child `${p}c`) with a referral. */
async function world(p: string, o: { org?: Record<string, unknown>; ref?: Record<string, unknown> } = {}) {
  await seedRows(env, {
    user: [p + 't', p + 'p'].map((id) => ({ id, name: id, email: `${id}@x`, created_at: 1 })),
    org: [{ id: p + 'o', name: 'Daycare', status: 'approved', ...o.org }],
    family: [{ id: p + 'f', created_at: 1 }],
    family_member: [{ family_id: p + 'f', user_id: p + 'p', role: 'parent' }],
    child: [{ id: p + 'c', family_id: p + 'f', name: 'Kit' }],
    avatar: [{ id: p + 'a', user_id: p + 'p', status: 'approved', created_at: 1 }],
    daycare_referral: [{ family_id: p + 'f', org_id: p + 'o', invite_id: null, joined_at: 1, eligible: 1, status: 'waiting', ...o.ref }],
  });
}
let n = 0;
const call_ = (p: string, o: { secs?: number; by?: string; org?: string | null; kind?: string; child?: string; status?: string } = {}) =>
  seedRows(env, {
    comfort_session: [
      {
        id: `${p}s${n++}`, child_id: o.child ?? p + 'c', avatar_id: p + 'a', caregiver_user_id: o.by ?? p + 't', org_id: o.org === undefined ? p + 'o' : o.org,
        started_at: NOW - 5 * DAY, duration_s: o.secs ?? 120, status: o.status ?? 'closed', kind: o.kind ?? 'child',
      },
    ],
  });
const rc = (p: string, type: string, at: number, extra: Record<string, unknown> = {}) =>
  seedRows(env, {
    revenuecat_event: [{ event_id: `${p}e${n++}`, received_at: at, family_id: p + 'f', type, period_type: 'NORMAL', event_at: at, outcome: 'applied', ...extra }],
  });
const refund = (p: string, at: number) => rc(p, 'CANCELLATION', at, { cancel_reason: 'CUSTOMER_SUPPORT' });
/** Three real calls and two paid months. */
async function qualify(p: string) {
  for (let i = 0; i < 3; i++) await call_(p);
  await rc(p, 'INITIAL_PURCHASE', NOW - 4 * DAY);
  await rc(p, 'RENEWAL', NOW - 2 * DAY);
}
const referral = async (p: string) => (await q('SELECT * FROM daycare_referral WHERE family_id = ?', p + 'f'))[0]!;
const lines = (p: string) => q('SELECT kind, amount_cents, statement_id FROM daycare_ledger WHERE org_id = ? ORDER BY rowid', p + 'o');

describe('commission evaluation', () => {
  it('3 real calls and 2 paid months make it payable with the org\'s amount', async () => {
    await world('a', { org: { commission_cents: 2500 } });
    await qualify('a');
    await evaluateReferral(env, 'af', NOW);
    expect(await referral('a')).toMatchObject({ status: 'payable', real_calls: 3, paid_months: 2, amount_cents: 2500, first_paid_at: NOW - 4 * DAY });
    expect(await lines('a')).toEqual([{ kind: 'commission', amount_cents: 2500, statement_id: null }]);
    // Evaluating again changes nothing.
    await evaluateReferral(env, 'af', NOW + 1000);
    expect(await lines('a')).toHaveLength(1);
  });

  it('uses the platform default when the org has no amount', async () => {
    await world('d');
    await qualify('d');
    await evaluateReferral(env, 'df', NOW);
    expect((await referral('d')).amount_cents).toBe(1500);
  });

  it('stays waiting until both are met, and counts only applied NORMAL paid periods', async () => {
    await world('w');
    for (let i = 0; i < 3; i++) await call_('w');
    await rc('w', 'INITIAL_PURCHASE', NOW - 4 * DAY, { period_type: 'TRIAL' });
    await rc('w', 'RENEWAL', NOW - 3 * DAY, { outcome: 'ignored:type' });
    await rc('w', 'RENEWAL', NOW - 2 * DAY);
    await evaluateReferral(env, 'wf', NOW);
    expect(await referral('w')).toMatchObject({ status: 'waiting', real_calls: 3, paid_months: 1 });
    expect(await lines('w')).toEqual([]);
  });

  it('a 50-second call does not count', async () => {
    await world('s');
    await call_('s');
    await call_('s');
    await call_('s', { secs: 50 });
    await call_('s', { status: 'failed' });
    await evaluateReferral(env, 'sf', NOW);
    expect((await referral('s')).real_calls).toBe(2);
  });

  it("a parent's own call does not count", async () => {
    await world('pc');
    await call_('pc');
    await call_('pc');
    await call_('pc', { by: 'pcp' });
    await evaluateReferral(env, 'pcf', NOW);
    expect((await referral('pc')).real_calls).toBe(2);
  });

  it('demo calls do not count', async () => {
    await world('dm');
    // The daycare's demo family has its own child; calls there never reach the real family.
    await seedRows(env, {
      family: [{ id: 'dmdf', created_at: 1, kind: 'daycare_demo', org_id: 'dmo' }],
      child: [{ id: 'dmdc', family_id: 'dmdf', name: 'Demo child' }],
    });
    await call_('dm');
    await call_('dm', { child: 'dmdc' });
    await call_('dm', { child: 'dmdc' });
    await call_('dm', { org: null });
    await call_('dm', { kind: 'test' });
    await evaluateReferral(env, 'dmf', NOW);
    expect((await referral('dm')).real_calls).toBe(1);
    // A demo family never has a referral, so nothing is evaluated or accrued for it.
    await evaluateReferral(env, 'dmdf', NOW);
    expect(await q('SELECT 1 FROM daycare_referral WHERE family_id = ?', 'dmdf')).toEqual([]);
    expect(await lines('dm')).toEqual([]);
  });

  it('ineligible family never becomes payable', async () => {
    await world('in', { ref: { eligible: 0, status: 'ineligible', ineligible_reason: 'already a customer' } });
    await qualify('in');
    await evaluateReferral(env, 'inf', NOW);
    expect(await referral('in')).toMatchObject({ status: 'ineligible', real_calls: 0, paid_months: 0 });
    expect(await lines('in')).toEqual([]);
  });

  it('a waiting family whose plan ended becomes void', async () => {
    await world('vo');
    await seedRows(env, { family_subscription: [{ family_id: 'vof', status: 'expired', is_trial: 0, sub_started_at: 1, period_end: NOW - DAY, updated_at: 1 }] });
    await evaluateReferral(env, 'vof', NOW);
    expect((await referral('vo')).status).toBe('void');
  });

  it('refund before payout adds a clawback line and nets to 0 on the statement', async () => {
    await world('rb');
    await qualify('rb');
    await evaluateReferral(env, 'rbf', NOW);
    await refund('rb', NOW + 1000);
    await evaluateReferral(env, 'rbf', NOW + 2000);
    expect(await referral('rb')).toMatchObject({ status: 'waiting', paid_months: 1, amount_cents: null });
    expect(await lines('rb')).toEqual([
      { kind: 'commission', amount_cents: 1500, statement_id: null },
      { kind: 'clawback', amount_cents: -1500, statement_id: null },
    ]);
    // Evaluating again does not claw back twice.
    await evaluateReferral(env, 'rbf', NOW + 3000);
    expect(await lines('rb')).toHaveLength(2);
    const res = await call('POST', '/owner/daycares/rbo/statements', BOSS, { reason: REASON });
    expect(await res.json()).toMatchObject({ lines: 2, totalCents: 0 });
    // It can re-qualify with one more paid month: a fresh commission line.
    await rc('rb', 'RENEWAL', NOW + 4000);
    await evaluateReferral(env, 'rbf', NOW + 5000);
    expect((await lines('rb')).map((l) => l.kind)).toEqual(['commission', 'clawback', 'commission']);
    expect((await referral('rb')).status).toBe('payable');
  });

  it('a refund after the line is on an open statement keeps that statement at 0', async () => {
    await world('ro');
    await qualify('ro');
    await evaluateReferral(env, 'rof', NOW);
    const st = (await (await call('POST', '/owner/daycares/roo/statements', BOSS, { reason: REASON })).json()) as Json;
    await refund('ro', NOW + 1000);
    await evaluateReferral(env, 'rof', NOW + 2000);
    expect((await q('SELECT total_cents FROM daycare_statement WHERE id = ?', st.id))[0]!.total_cents).toBe(0);
    expect(await q('SELECT statement_id FROM daycare_ledger WHERE org_id = ? AND kind = ?', 'roo', 'clawback')).toEqual([{ statement_id: st.id }]);
  });

  it('refund after payout adds a clawback line and never re-qualifies', async () => {
    await world('ra');
    await qualify('ra');
    await evaluateReferral(env, 'raf', NOW);
    const st = (await (await call('POST', '/owner/daycares/rao/statements', BOSS, { reason: REASON })).json()) as Json;
    expect((await call('POST', `/owner/statements/${st.id}/paid`, BOSS, { reason: REASON, reference: 'PayPal 2026-01-05', confirm: '15.00' })).status).toBe(200);
    expect((await referral('ra')).status).toBe('paid');
    await refund('ra', NOW + 1000);
    await evaluateReferral(env, 'raf', NOW + 2000);
    expect((await referral('ra')).status).toBe('clawed_back');
    expect(await lines('ra')).toEqual([
      { kind: 'commission', amount_cents: 1500, statement_id: st.id },
      { kind: 'clawback', amount_cents: -1500, statement_id: null },
    ]);
    // The clawback waits for new commission to outweigh it: a statement of just the credit is refused.
    await rc('ra', 'RENEWAL', NOW + 3000);
    await rc('ra', 'RENEWAL', NOW + 3500);
    await evaluateReferral(env, 'raf', NOW + 4000);
    expect((await referral('ra')).status).toBe('clawed_back');
    const next = await call('POST', '/owner/daycares/rao/statements', BOSS, { reason: REASON });
    expect(next.status).toBe(400);
    expect(((await next.json()) as Json).error.message).toMatch(/add up to a credit/);
    expect((await lines('ra')).at(-1)).toEqual({ kind: 'clawback', amount_cents: -1500, statement_id: null });
  });

  it('the open-referral pass evaluates waiting and payable ones, and the daily cron runs it', async () => {
    await world('oc');
    await qualify('oc');
    expect(await evaluateOpenReferrals(env, NOW)).toBeGreaterThanOrEqual(1);
    expect((await referral('oc')).status).toBe('payable');
    await world('cr');
    await qualify('cr');
    await runCron(CRON_DAILY, { ...e, DEMO_ENABLED: '0' });
    expect((await referral('cr')).status).toBe('payable');
    expect((await q('SELECT ok FROM cron_run WHERE name = ?', 'evaluateOpenReferrals')).at(-1)).toEqual({ ok: 1 });
  });
});

describe('commission fixes', () => {
  /** An env whose DB runs `before` once, just ahead of the first batch. */
  const racing = (before: () => Promise<unknown>): Env => {
    let done = false;
    const DB = new Proxy(env.DB, {
      get(t, k) {
        if (k === 'batch')
          return async (stmts: D1PreparedStatement[]) => {
            if (!done) {
              done = true;
              await before();
            }
            return t.batch(stmts);
          };
        const v = Reflect.get(t, k);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    return { ...e, DB } as Env;
  };

  it('marking a statement paid leaves a re-qualified referral payable', async () => {
    await world('m1');
    await qualify('m1');
    await evaluateReferral(env, 'm1f', NOW);
    const s1 = (await (await call('POST', '/owner/daycares/m1o/statements', BOSS, { reason: REASON })).json()) as Json;
    await refund('m1', NOW + 1000);
    await evaluateReferral(env, 'm1f', NOW + 2000);
    await rc('m1', 'RENEWAL', NOW + 3000);
    await evaluateReferral(env, 'm1f', NOW + 4000);
    expect((await referral('m1')).status).toBe('payable');
    expect((await lines('m1')).at(-1)).toEqual({ kind: 'commission', amount_cents: 1500, statement_id: null });
    expect((await call('POST', `/owner/statements/${s1.id}/paid`, BOSS, { reason: REASON, reference: 'PayPal', confirm: '0.00' })).status).toBe(200);
    expect((await referral('m1')).status).toBe('payable');
  });

  it('a statement paid while the clawback is being written gets the clawback on the next one', async () => {
    await world('m2');
    await qualify('m2');
    await evaluateReferral(env, 'm2f', NOW);
    const s = (await (await call('POST', '/owner/daycares/m2o/statements', BOSS, { reason: REASON })).json()) as Json;
    await refund('m2', NOW + 1000);
    await evaluateReferral(racing(() => env.DB.prepare("UPDATE daycare_statement SET status = 'paid', paid_at = 1 WHERE id = ?").bind(s.id).run()), 'm2f', NOW + 2000);
    expect(await lines('m2')).toEqual([
      { kind: 'commission', amount_cents: 1500, statement_id: s.id },
      { kind: 'clawback', amount_cents: -1500, statement_id: null },
    ]);
    expect((await q('SELECT total_cents FROM daycare_statement WHERE id = ?', s.id))[0]!.total_cents).toBe(1500);
    expect((await referral('m2')).status).toBe('clawed_back');
  });

  it('a line added while marking paid is refused with a changed-total message', async () => {
    await world('m3');
    await qualify('m3');
    await evaluateReferral(env, 'm3f', NOW);
    const s = (await (await call('POST', '/owner/daycares/m3o/statements', BOSS, { reason: REASON })).json()) as Json;
    const raceApp = createOwnerApp({ verify: async (t) => ({ email: t }) });
    const res = await raceApp.request(
      `/owner/statements/${s.id}/paid`,
      { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': BOSS, 'content-type': 'application/json' }, body: JSON.stringify({ reason: REASON, reference: 'PayPal', confirm: '15.00' }) },
      racing(() => env.DB.prepare('UPDATE daycare_statement SET total_cents = 2000 WHERE id = ?').bind(s.id).run()),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as Json).error.message).toBe('The total changed. Reload and confirm the new total.');
    expect((await q('SELECT status FROM daycare_statement WHERE id = ?', s.id))[0]!.status).toBe('open');
    expect(await q('SELECT 1 FROM audit_log WHERE action = ? AND target_id = ?', 'statement.paid', s.id)).toEqual([]);
    expect((await referral('m3')).status).toBe('payable');
  });

  it('a refund counts by when it was received, not its own timestamp', async () => {
    await world('m4');
    await qualify('m4');
    await evaluateReferral(env, 'm4f', NOW);
    await rc('m4', 'CANCELLATION', NOW - 10 * DAY, { cancel_reason: 'CUSTOMER_SUPPORT', received_at: NOW + 1000 });
    await evaluateReferral(env, 'm4f', NOW + 2000);
    expect((await lines('m4')).map((l) => l.kind)).toEqual(['commission', 'clawback']);
  });

  it('the daily pass rotates through more than 200 referrals and revisits a paid one that was refunded', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => ({ family_id: `st${String(i).padStart(3, '0')}`, org_id: 'sto', invite_id: null, joined_at: 0, eligible: 1, status: 'waiting' }));
    await seedRows(env, { daycare_referral: rows });
    const done = () => q<{ n: number }>("SELECT COUNT(*) AS n FROM daycare_referral WHERE family_id LIKE 'st%' AND last_evaluated_at IS NOT NULL").then((r) => r[0]!.n);
    expect(await evaluateOpenReferrals(env, NOW)).toBe(200);
    expect(await done()).toBe(200);
    await evaluateOpenReferrals(env, NOW + 1);
    expect(await done()).toBe(250);
    await world('pr');
    await qualify('pr');
    await evaluateReferral(env, 'prf', NOW);
    const s = (await (await call('POST', '/owner/daycares/pro/statements', BOSS, { reason: REASON })).json()) as Json;
    await call('POST', `/owner/statements/${s.id}/paid`, BOSS, { reason: REASON, reference: 'PayPal', confirm: '15.00' });
    await env.DB.prepare('UPDATE daycare_referral SET last_evaluated_at = 0 WHERE family_id = ?').bind('prf').run();
    await refund('pr', NOW + 5000);
    await evaluateOpenReferrals(env, NOW + 6000);
    expect((await referral('pr')).status).toBe('clawed_back');
  }, 60_000); // evaluates 250 referrals one by one: slow under a full-suite run

  it('one referral failing is recorded and the rest still run', async () => {
    await world('ef');
    await qualify('ef');
    const real = env.DB;
    const DB = new Proxy(real, {
      get(t, k) {
        if (k === 'prepare') return (sql: string) => { if (sql.includes('SELECT commission_cents')) throw new Error('boom'); return t.prepare(sql); };
        const v = Reflect.get(t, k);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    await evaluateOpenReferrals({ ...env, DB } as Env, NOW);
    expect((await q("SELECT detail FROM ops_event WHERE kind = 'referral_eval_failed'")).length).toBeGreaterThan(0);
  });
});

describe('hooks', () => {
  const ev = (id: string, type: string, p: string, at: number, extra: Record<string, unknown> = {}) => ({
    event: { id, type, app_user_id: p + 'f', product_id: 'plan', period_type: 'NORMAL', purchased_at_ms: at, expiration_at_ms: at + 30 * DAY, event_timestamp_ms: at, ...extra },
  });

  it('a billing event and a finished call re-evaluate that family, and a refund claws back', async () => {
    await world('hk');
    await call_('hk');
    await call_('hk');
    await rc('hk', 'INITIAL_PURCHASE', NOW - 4 * DAY);
    // The third call finishing completes the real-call count; the second paid month then makes it payable.
    await seedRows(env, { comfort_session: [{ id: 'hks', child_id: 'hkc', avatar_id: 'hka', caregiver_user_id: 'hkt', org_id: 'hko', started_at: NOW - DAY, duration_s: 90, status: 'closed', kind: 'child' }] });
    await recordUsage(env, 'hks', NOW);
    expect((await referral('hk')).real_calls).toBe(3);
    expect((await referral('hk')).status).toBe('waiting');
    expect(await applyRevenueCatEvent(env, ev('hke1', 'RENEWAL', 'hk', NOW - DAY), NOW)).toEqual({ result: 'applied' });
    expect(await referral('hk')).toMatchObject({ status: 'payable', paid_months: 2 });
    await applyRevenueCatEvent(env, ev('hke2', 'CANCELLATION', 'hk', NOW + 1000, { cancel_reason: 'CUSTOMER_SUPPORT' }), NOW + 1000);
    expect((await referral('hk')).status).toBe('waiting');
    expect((await lines('hk')).map((l) => l.kind)).toEqual(['commission', 'clawback']);
  });

  it('a failing evaluation never breaks the webhook', async () => {
    await world('hf');
    const real = env.DB;
    const DB = new Proxy(real, {
      get(t, k) {
        if (k === 'prepare') return (sql: string) => { if (sql.includes('FROM daycare_referral WHERE family_id')) throw new Error('boom'); return t.prepare(sql); };
        const v = Reflect.get(t, k);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    const out = await applyRevenueCatEvent({ ...env, DB } as Env, ev('hfe1', 'INITIAL_PURCHASE', 'hf', NOW), NOW);
    expect(out).toEqual({ result: 'applied' });
    expect(await q('SELECT kind FROM ops_event WHERE kind = ?', 'referral_evaluate_failed')).toHaveLength(1);
  });
});

describe('money routes', () => {
  it('lists referrals, unassigned lines and statements for owner and support', async () => {
    await world('mn');
    await qualify('mn');
    await evaluateReferral(env, 'mnf', NOW);
    for (const who of [BOSS, SAM]) {
      const body = (await (await call('GET', '/owner/daycares/mno/money', who)).json()) as Json;
      expect(body.referrals).toEqual([{ familyId: 'mnf', familyLabel: "Kit's family", status: 'payable', realCalls: 3, paidMonths: 2, amountCents: 1500 }]);
      expect(body.unassigned).toMatchObject([{ familyId: 'mnf', familyLabel: "Kit's family", kind: 'commission', amountCents: 1500 }]);
      expect(body.statements).toEqual([]);
      expect(body.settings).toEqual({ commissionDefaultCents: 1500, realCallsRequired: 3, paidMonthsRequired: 2, demoMinutesDefault: 200 });
    }
    expect((await call('GET', '/owner/daycares/nope/money', BOSS)).status).toBe(404);
    // Support can't create or pay.
    expect((await call('POST', '/owner/daycares/mno/statements', SAM, { reason: REASON })).status).toBe(403);
  });

  it('a statement lists its lines, and a credit is never turned into a statement or marked paid', async () => {
    await world('cq');
    await seedRows(env, { daycare_ledger: [{ id: 'cq1', org_id: 'cqo', family_id: 'cqf', kind: 'clawback', amount_cents: -500, created_at: 1 }] });
    const refused = await call('POST', '/owner/daycares/cqo/statements', BOSS, { reason: REASON });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as Json).error).toMatchObject({ code: 'INVALID', message: 'These lines add up to a credit. It stays until new commission outweighs it.' });
    expect(await q('SELECT 1 FROM daycare_statement WHERE org_id = ?', 'cqo')).toEqual([]);
    expect(await q('SELECT statement_id FROM daycare_ledger WHERE id = ?', 'cq1')).toEqual([{ statement_id: null }]);
    // Exactly zero is allowed.
    await seedRows(env, { daycare_ledger: [{ id: 'cq2', org_id: 'cqo', family_id: 'cqf', kind: 'commission', amount_cents: 500, created_at: 2 }] });
    const made = (await (await call('POST', '/owner/daycares/cqo/statements', BOSS, { reason: REASON })).json()) as Json;
    expect(made).toMatchObject({ lines: 2, totalCents: 0 });
    const money = (await (await call('GET', '/owner/daycares/cqo/money', SAM)).json()) as Json;
    expect(money.unassigned).toEqual([]);
    expect(money.statements[0].lines.map((l: Json) => [l.kind, l.amountCents, l.familyLabel])).toEqual([['clawback', -500, "Kit's family"], ['commission', 500, "Kit's family"]]);
    // A statement already stored with a negative total can't be marked paid.
    await seedRows(env, { daycare_statement: [{ id: 'cqneg', org_id: 'cqo', period_month: '2026-02', total_cents: -500, status: 'open' }] });
    const paid = await call('POST', '/owner/statements/cqneg/paid', BOSS, { reason: REASON, reference: 'PayPal', confirm: '-5.00' });
    expect(paid.status).toBe(400);
    expect(((await paid.json()) as Json).error).toMatchObject({ code: 'INVALID', message: "This statement is a credit, so there's nothing to pay." });
    expect(await q('SELECT status FROM daycare_statement WHERE id = ?', 'cqneg')).toEqual([{ status: 'open' }]);
  });

  it('statement with no lines is refused', async () => {
    await world('ns');
    const res = await call('POST', '/owner/daycares/nso/statements', BOSS, { reason: REASON });
    expect(res.status).toBe(400);
    expect(((await res.json()) as Json).error.code).toBe('INVALID');
    expect(await q('SELECT 1 FROM daycare_statement WHERE org_id = ?', 'nso')).toEqual([]);
  });

  it('marking a paid statement paid again is refused', async () => {
    await world('pp');
    await qualify('pp');
    await evaluateReferral(env, 'ppf', NOW);
    const created = await call('POST', '/owner/daycares/ppo/statements', BOSS, { reason: REASON });
    const st = (await created.json()) as Json;
    expect(st).toMatchObject({ lines: 1, totalCents: 1500 });
    expect(await q('SELECT details_json FROM audit_log WHERE action = ? AND target_id = ?', 'statement.create', st.id)).toEqual([{ details_json: '{"lines":1,"totalCents":1500}' }]);
    // A second statement has nothing left to take.
    expect((await call('POST', '/owner/daycares/ppo/statements', BOSS, { reason: REASON })).status).toBe(400);
    const wrong = await call('POST', `/owner/statements/${st.id}/paid`, BOSS, { reason: REASON, reference: 'PayPal', confirm: '14.99' });
    expect(((await wrong.json()) as Json).error.code).toBe('CONFIRM_REQUIRED');
    expect((await call('POST', `/owner/statements/${st.id}/paid`, SAM, { reason: REASON, reference: 'PayPal', confirm: '15.00' })).status).toBe(403);
    const ok = await call('POST', `/owner/statements/${st.id}/paid`, BOSS, { reason: REASON, reference: 'PayPal 2026-01-05', confirm: '15.00' });
    expect(ok.status).toBe(200);
    expect(await q('SELECT status, paid_reference, paid_by, paid_at FROM daycare_statement WHERE id = ?', st.id)).toMatchObject([{ status: 'paid', paid_reference: 'PayPal 2026-01-05', paid_by: BOSS }]);
    expect((await referral('pp')).status).toBe('paid');
    expect(await q('SELECT details_json FROM audit_log WHERE action = ? AND target_id = ?', 'statement.paid', st.id)).toEqual([{ details_json: '{"totalCents":1500}' }]);
    const again = await call('POST', `/owner/statements/${st.id}/paid`, BOSS, { reason: REASON, reference: 'PayPal', confirm: '15.00' });
    expect(again.status).toBe(400);
    expect(((await again.json()) as Json).error.code).toBe('INVALID');
    expect(await q('SELECT 1 FROM audit_log WHERE action = ? AND target_id = ?', 'statement.paid', st.id)).toHaveLength(1);
  });

  it('the overview lists what each daycare is owed and its unpaid statements, without demo daycares', async () => {
    await world('ov');
    await qualify('ov');
    await evaluateReferral(env, 'ovf', NOW);
    const made = (await (await call('POST', '/owner/daycares/ovo/statements', BOSS, { reason: REASON })).json()) as Json;
    await world('ow');
    await qualify('ow');
    await evaluateReferral(env, 'owf', NOW);
    // A daycare whose only people are demo users is left out.
    await world('od', { org: { name: 'Demo place' } });
    await qualify('od');
    await evaluateReferral(env, 'odf', NOW);
    await seedRows(env, { org_member: [{ org_id: 'odo', user_id: 'odt', role: 'admin' }] });
    await env.DB.prepare('UPDATE user SET is_demo = 1 WHERE id = ?').bind('odt').run();
    for (const who of [BOSS, SAM]) {
      const body = (await (await call('GET', '/owner/money', who)).json()) as Json;
      const rows = body.daycares as Json[];
      expect(rows.find((r) => r.orgId === 'odo')).toBeUndefined();
      expect(rows.find((r) => r.orgId === 'owo')).toMatchObject({ owedCents: 1500, unpaidStatements: [] });
      expect(rows.find((r) => r.orgId === 'ovo')).toMatchObject({ name: 'Daycare', owedCents: 1500, unpaidStatements: [{ id: made.id, totalCents: 1500 }] });
    }
    await call('POST', `/owner/statements/${made.id}/paid`, BOSS, { reason: REASON, reference: 'PayPal', confirm: '15.00' });
    const after = (await (await call('GET', '/owner/money', BOSS)).json()) as Json;
    expect((after.daycares as Json[]).find((r) => r.orgId === 'ovo')).toBeUndefined();
  });
});
