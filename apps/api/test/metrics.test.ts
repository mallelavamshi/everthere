import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { PRICES } from '@everthere/shared';
import type { Env } from '../src/env';
import { createOwnerApp } from '../src/owner/app';
import { effectiveStatus, loadSubscription } from '../src/services/billing';
import { familyStates, overview } from '../src/services/metrics';
import { seedRows } from './helpers';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const TABLES = [
  'user', 'family', 'family_member', 'child', 'avatar', 'comfort_session', 'nanny_login', 'family_subscription',
  'revenuecat_event', 'minute_pack', 'plan_grant', 'ops_event', 'org', 'org_member', 'daycare_referral', 'daycare_ledger',
  'daycare_statement', 'deletion_request', 'credit_guard_month',
];
const wipe = () => env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));

/** A family with one parent user and one child. */
const family = (id: string, o: { kind?: string; demoUser?: boolean } = {}) => ({
  family: [{ id, created_at: NOW - 100 * DAY, kind: o.kind ?? 'standard' }],
  user: [{ id: `${id}.u`, name: 'P', email: `${id}@x.test`, created_at: NOW - 100 * DAY, is_demo: o.demoUser ? 1 : 0 }],
  family_member: [{ family_id: id, user_id: `${id}.u`, role: 'parent' }],
  child: [{ id: `${id}.c`, family_id: id, name: 'Kid' }],
});

const merge = (...parts: Record<string, Record<string, unknown>[]>[]) => {
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const p of parts) for (const [k, v] of Object.entries(p)) (out[k] ??= []).push(...v);
  return out;
};

const sub = (familyId: string, o: { status: string; trial?: number; end: number | null; started?: number | null }) => ({
  family_subscription: [{ family_id: familyId, status: o.status, is_trial: o.trial ?? 0, sub_started_at: o.started ?? NOW - 60 * DAY, period_end: o.end, product_id: 'plan', updated_at: NOW - DAY }],
});

const call = (id: string, familyId: string, at: number, o: { seconds?: number; cost?: number; kind?: string; status?: string } = {}) => ({
  comfort_session: [{
    id, child_id: `${familyId}.c`, avatar_id: 'a', caregiver_user_id: `${familyId}.u`, started_at: at, ended_at: at + 1000,
    duration_s: o.seconds ?? 120, cost_usd: o.cost ?? 0.5, status: o.status ?? 'completed', kind: o.kind ?? 'child',
  }],
});

const event = (id: string, familyId: string, type: string, period: string, at: number, price: number | null = null) => ({
  revenuecat_event: [{ event_id: id, received_at: at, family_id: familyId, type, period_type: period, price_usd: price, event_at: at, outcome: 'applied' }],
});

/** 3 paying, 1 trial (and a converted trial), 1 comp, 1 demo family with calls, 1 nanny, 1 expired. */
async function seedWorld() {
  await seedRows(env, merge(
    family('p1'), family('p2'), family('p3'), family('t1'), family('c1'), family('d1', { demoUser: true }), family('x1'),
    sub('p1', { status: 'active', end: NOW + 10 * DAY }),
    sub('p2', { status: 'active', end: NOW + 10 * DAY }),
    sub('p3', { status: 'active', end: NOW + 10 * DAY, started: NOW - 10 * DAY }),
    sub('t1', { status: 'trial', trial: 1, end: NOW + 5 * DAY, started: NOW - 5 * DAY }),
    sub('d1', { status: 'active', end: NOW + 10 * DAY }),
    sub('x1', { status: 'expired', end: NOW - 5 * DAY }),
    { plan_grant: [{ id: 'g1', family_id: 'c1', starts_at: NOW - DAY, ends_at: NOW + 20 * DAY, reason: 'test comp', created_by: 'o@x.test', created_at: NOW - DAY }] },
    // the nanny: a user with a nanny login in p1; she signed up recently but is not a parent signup
    {
      user: [{ id: 'n1', name: 'Nan', email: 'n1@x.test', created_at: NOW - DAY, is_demo: 0 }],
      family_member: [{ family_id: 'p1', user_id: 'n1', role: 'nanny' }],
      nanny_login: [{ user_id: 'n1', family_id: 'p1', username: 'nan', username_lc: 'nan', password_hash: 'h', created_by: 'p1.u', created_at: NOW - DAY }],
    },
    call('s1', 'p1', NOW - 2 * 3_600_000, { seconds: 120, cost: 0.5 }),
    call('s2', 'p1', NOW - 3_600_000, { seconds: 60, cost: 0.25 }),
    call('s3', 'p2', NOW - 3 * DAY, { seconds: 180, cost: 0.75 }),
    call('s4', 'p2', NOW - 20 * DAY, { seconds: 600, cost: 2 }),
    call('sf', 'p2', NOW - 3_600_000, { seconds: 600, cost: 9, status: 'failed' }),
    call('st', 'p2', NOW - 3_600_000, { seconds: 600, cost: 9, kind: 'test' }),
    call('sd1', 'd1', NOW - 3_600_000, { seconds: 600, cost: 9 }),
    call('sd2', 'd1', NOW - 2 * DAY, { seconds: 600, cost: 9 }),
    // p3 started on a trial, then paid; t1 is still on its trial
    event('e1', 'p3', 'INITIAL_PURCHASE', 'TRIAL', NOW - 20 * DAY),
    event('e2', 'p3', 'RENEWAL', 'NORMAL', NOW - 10 * DAY, 39),
    event('e3', 't1', 'INITIAL_PURCHASE', 'TRIAL', NOW - 5 * DAY),
    { minute_pack: [{ id: 'mp1', family_id: 'p1', minutes: 60, purchased_at: NOW - 2 * DAY, store_txn_id: 'txn1' }, { id: 'mp2', family_id: 'p1', minutes: 60, purchased_at: NOW - 2 * DAY, store_txn_id: 'grant:g9' }] },
  ));
}

beforeEach(wipe);

describe('overview', () => {
  beforeEach(seedWorld);

  it('paying excludes trial, comp and demo', async () => {
    const v = await overview(env, { days: 30, now: NOW });
    expect(v.paying).toBe(3);
    expect(v.onTrial).toBe(1);
    expect(v.comped).toBe(1);
  });

  it('mrrNet = 3 × 39 × 0.85', async () => {
    const v = await overview(env, { days: 30, now: NOW });
    expect(v.mrrGross).toBeCloseTo(3 * PRICES.planUsd, 2);
    expect(v.mrrNet).toBeCloseTo(3 * 39 * 0.85, 2);
  });

  it('demo family calls are not in callsByDay', async () => {
    const v = await overview(env, { days: 30, now: NOW });
    expect(v.callsByDay).toHaveLength(30);
    expect(v.callsByDay.reduce((n, d) => n + d.calls, 0)).toBe(4);
    const today = v.callsByDay.find((d) => d.day === dayOf(NOW))!;
    expect(today).toMatchObject({ calls: 2, minutes: 3, costUsd: 0.75 });
    expect(v.callsByDay.find((d) => d.day === dayOf(NOW - 2 * DAY))!.calls).toBe(0);
    expect(v.callsByDay[0]!.day).toBe(dayOf(NOW - 29 * DAY));
    expect(v.activeFamilies7).toBe(2);
    expect(v.activeFamilies30).toBe(2);
    expect(v.costPerMinute).toBeCloseTo(3.5 / 16, 4);
    expect(v.pricePerIncludedMinute).toBeCloseTo(39 / 200, 4);
  });

  it('trialToPaid counts a trial with a later NORMAL period', async () => {
    const v = await overview(env, { days: 30, now: NOW });
    expect(v.trialsStarted).toBe(2);
    expect(v.trialToPaid).toBeCloseTo(0.5, 5);
    // only trials started in the window count
    const short = await overview(env, { days: 7, now: NOW });
    expect(short.trialsStarted).toBe(1);
    expect(short.trialToPaid).toBe(0);
  });

  it('churn = 1 expired ÷ paying at period start', async () => {
    const v = await overview(env, { days: 30, now: NOW });
    // at the start: p1, p2 (p3 began paying inside the window) and x1, which has since expired
    expect(v.churn).toBeCloseTo(1 / 3, 5);
  });

  it('churn and trialToPaid are null with nothing to divide by', async () => {
    await wipe();
    const v = await overview(env, { days: 30, now: NOW });
    expect(v.churn).toBeNull();
    expect(v.trialToPaid).toBeNull();
    expect(v.costPerMinute).toBeNull();
    expect(v.avatarBuilds.failureRate).toBeNull();
    expect(v.paying).toBe(0);
    expect(v.callsByDay).toHaveLength(30);
  });

  it('signups per day leave out nannies and demo users, and keep empty days', async () => {
    await seedRows(env, { user: [
      { id: 'sg1', name: 'A', email: 'a@x.test', created_at: NOW - DAY, is_demo: 0 },
      { id: 'sg2', name: 'B', email: 'b@x.test', created_at: NOW - DAY, is_demo: 0 },
      { id: 'sg3', name: 'C', email: 'c@x.test', created_at: NOW - DAY, is_demo: 1 },
    ] });
    const v = await overview(env, { days: 7, now: NOW });
    expect(v.signupsByDay).toHaveLength(7);
    // n1 (nanny, yesterday) and sg3 (demo) are out
    expect(v.signupsByDay.find((d) => d.day === dayOf(NOW - DAY))!.n).toBe(2);
    expect(v.signupsByDay.find((d) => d.day === dayOf(NOW))!.n).toBe(0);
  });

  it('pack sales count bought packs only, and revenue uses event prices where present', async () => {
    const v = await overview(env, { days: 30, now: NOW });
    expect(v.packSales).toEqual({ count: 1, usd: PRICES.packUsd });
    const packDay = v.callsByDay.find((d) => d.day === dayOf(NOW - 2 * DAY))!;
    expect(packDay.revenueUsd).toBeCloseTo((3 * 39) / 30 + 7.99, 2);
    // e2 recorded a $39 price on that day: the sum of prices replaces the estimate
    const priced = v.callsByDay.find((d) => d.day === dayOf(NOW - 10 * DAY))!;
    expect(priced.revenueUsd).toBeCloseTo(39, 2);
    const plain = v.callsByDay.find((d) => d.day === dayOf(NOW - 4 * DAY))!;
    expect(plain.revenueUsd).toBeCloseTo((3 * 39) / 30, 2);
  });

  it('avatar builds, push, daycares, deletions and the cap warning', async () => {
    await seedRows(env, merge(
      { avatar: [
        { id: 'av1', user_id: 'p1.u', status: 'ready', created_at: NOW - DAY },
        { id: 'av2', user_id: 'p1.u', status: 'approved', created_at: NOW - DAY },
        { id: 'av3', user_id: 'p2.u', status: 'failed', created_at: NOW - DAY },
        { id: 'av4', user_id: 'p2.u', status: 'creating', created_at: NOW - DAY },
        { id: 'av5', user_id: 'd1.u', status: 'failed', created_at: NOW - DAY },
        { id: 'av6', user_id: 'p1.u', status: 'failed', created_at: NOW - 60 * DAY },
      ] },
      { ops_event: [
        { id: 'push_sent:1', at: NOW - DAY, source: 'fcm', kind: 'push_sent', status_code: 7 },
        { id: 'push_failed:1', at: NOW - DAY, source: 'fcm', kind: 'push_failed', status_code: 2 },
        { id: 'push_sent:old', at: NOW - 60 * DAY, source: 'fcm', kind: 'push_sent', status_code: 99 },
      ] },
      { org: [
        { id: 'o1', name: 'A', status: 'pending' }, { id: 'o2', name: 'B', status: 'approved' }, { id: 'o3', name: 'C', status: 'approved' },
      ] },
      { user: [{ id: 'du1', name: 'D', email: 'du1@x.test', created_at: NOW - 100 * DAY, is_demo: 1 }, { id: 'ru1', name: 'R', email: 'ru1@x.test', created_at: NOW - 100 * DAY, is_demo: 0 }] },
      { org: [{ id: 'od', name: 'Demo', status: 'approved' }, { id: 'op', name: 'Pending demo', status: 'pending' }, { id: 'or', name: 'Real mixed', status: 'pending' }],
        org_member: [{ org_id: 'od', user_id: 'du1', role: 'admin' }, { org_id: 'op', user_id: 'du1', role: 'admin' }, { org_id: 'or', user_id: 'du1', role: 'admin' }, { org_id: 'or', user_id: 'ru1', role: 'admin' }] },
      { daycare_referral: [
        { family_id: 'd1', org_id: 'o2', joined_at: NOW - 30 * DAY, eligible: 1, first_paid_at: NOW - 20 * DAY, status: 'paid' },
        { family_id: 'p1', org_id: 'o2', joined_at: NOW - 30 * DAY, eligible: 1, first_paid_at: NOW - 20 * DAY, status: 'waiting' },
        { family_id: 'p2', org_id: 'o2', joined_at: NOW - 30 * DAY, eligible: 1, status: 'waiting' },
      ] },
      { daycare_statement: [{ id: 'st1', org_id: 'o2', period_month: '2026-11', total_cents: 1500, status: 'paid', paid_at: NOW }] },
      { daycare_ledger: [
        { id: 'l1', org_id: 'o2', family_id: 'p1', kind: 'commission', amount_cents: 1500, created_at: NOW - 40 * DAY, statement_id: 'st1' },
        { id: 'l2', org_id: 'o2', family_id: 'p1', kind: 'commission', amount_cents: 1500, created_at: NOW - DAY },
        { id: 'l3', org_id: 'o2', family_id: 'p1', kind: 'clawback', amount_cents: -500, created_at: NOW - DAY },
        // A demo-only daycare's lines are not money owed.
        { id: 'l4', org_id: 'od', family_id: 'p1', kind: 'commission', amount_cents: 700, created_at: NOW - DAY },
      ] },
      { deletion_request: [
        { id: 'r1', received_at: NOW - 40 * DAY, channel: 'email', status: 'open', due_at: NOW - 10 * DAY },
        { id: 'r2', received_at: NOW - DAY, channel: 'email', status: 'open', due_at: NOW + 29 * DAY },
        { id: 'r3', received_at: NOW - 40 * DAY, channel: 'email', status: 'done', due_at: NOW - 10 * DAY },
      ] },
    ));
    const v = await overview(env, { days: 30, now: NOW });
    expect(v.avatarBuilds).toEqual({ started: 4, ready: 2, failed: 1, failureRate: 1 / 3 });
    expect(v.push).toEqual({ sent: 7, failed: 2 });
    expect(v.daycares).toEqual({ pending: 2, approved: 2, familiesBrought: 1, commissionOwedCents: 1000 });
    expect(v.deletionOverdue).toBe(1);
    expect(v.capWarn).toBe(false);
  });
});

describe('SQL status matches effectiveStatus', () => {
  it('for every seeded family, including the edges', async () => {
    const edge = (id: string, status: string, end: number | null, trial = 0) => merge(family(id), sub(id, { status, end, trial }));
    await seedRows(env, merge(
      edge('a1', 'active', NOW + DAY), edge('a2', 'active', NOW - 2 * DAY), edge('a3', 'active', NOW - 4 * DAY), edge('a4', 'active', null),
      edge('g1', 'grace', NOW - 2 * DAY), edge('g2', 'grace', NOW - 4 * DAY),
      edge('c1', 'cancelled', NOW + DAY), edge('c2', 'cancelled', NOW - DAY), edge('c3', 'cancelled', null),
      edge('t1', 'trial', NOW + DAY, 1), edge('t2', 'trial', NOW - 5 * DAY, 1), edge('e1', 'expired', NOW + DAY), edge('u1', 'bogus', NOW + DAY),
      family('n0'),
    ));
    const rows = await familyStates(env, NOW);
    expect(rows).toHaveLength(14);
    for (const r of rows) {
      const expected = effectiveStatus(await loadSubscription(env, r.id), NOW);
      expect(r.status, r.id).toBe(expected);
    }
  });

  it('leaves out demo families, demo users and non-standard families', async () => {
    await seedRows(env, merge(family('k1'), family('k2', { kind: 'daycare_demo' }), family('k3', { demoUser: true })));
    expect((await familyStates(env, NOW)).map((r) => r.id)).toEqual(['k1']);
  });
});

describe('GET /owner/overview', () => {
  const app = () => createOwnerApp();
  const e = (extra: Partial<Env> = {}): Env => ({ ...env, OWNER_DEV_EMAIL: 'dev@x.test', ACCESS_TEAM_DOMAIN: '', ...extra });

  it('defaults to 30 days and accepts 7 and 90', async () => {
    const res = await app().request('/owner/overview', {}, e());
    expect(res.status).toBe(200);
    expect((await res.json() as { callsByDay: unknown[] }).callsByDay).toHaveLength(30);
    for (const d of [7, 90]) {
      const r = await app().request(`/owner/overview?days=${d}`, {}, e());
      expect((await r.json() as { signupsByDay: unknown[] }).signupsByDay).toHaveLength(d);
    }
  });

  it('refuses any other window', async () => {
    for (const d of ['5', 'abc', '30.5', '', '0x1E']) {
      const r = await app().request(`/owner/overview?days=${d}`, {}, e());
      expect(r.status, d).toBe(400);
      expect(((await r.json()) as { error: { code: string } }).error.code).toBe('INVALID');
    }
  });
});
