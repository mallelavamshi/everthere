import { describe, it, expect } from 'vitest';
import { env } from 'cloudflare:workers';
import type { Env } from '../src/env';
import { createApp } from '../src/index';
import { testVerify, testFetchProfile, authAs, seedRows } from './helpers';
import {
  allowance,
  assertCanCall,
  hasActivePlan,
  isRefund,
  usageView,
  windowStart,
  PACK_SECONDS,
  PLAN_SECONDS,
  TRIAL_SECONDS,
} from '../src/services/billing';
import { compStmt } from '../src/services/grants';
import { finalizeSession } from '../src/services/finalize';
import { capOverdue } from '../src/cron';
import { NOW, MIN, all, fakeMeta, fakeNapster, world } from './finalizeWorld';

const DAY = 86_400_000;
const ON = { ...(env as Env), BILLING_ENABLED: '1' } as Env;
const utc = (y: number, m: number, d: number, h = 0, mi = 0) => Date.UTC(y, m - 1, d, h, mi);

/** The error code an apiError carries, or null when the promise resolves. */
async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    const res = (e as { res?: Response }).res;
    if (!res) throw e;
    return ((await res.json()) as { error: { code: string } }).error.code;
  }
}

/** Family `${p}F` with parents `${p}P` and `${p}P2`. */
async function family(p: string, opts: { demo?: boolean } = {}): Promise<string> {
  await seedRows(env, {
    user: [
      { id: `${p}P`, name: 'Pat Doe', email: `${p}P@x`, created_at: 1, is_demo: opts.demo ? 1 : 0 },
      { id: `${p}P2`, name: 'Sam Doe', email: `${p}P2@x`, created_at: 1, is_demo: opts.demo ? 1 : 0 },
    ],
    family: [{ id: `${p}F`, created_at: 1 }],
    family_member: [
      { family_id: `${p}F`, user_id: `${p}P`, role: 'parent' },
      { family_id: `${p}F`, user_id: `${p}P2`, role: 'parent' },
    ],
  });
  return `${p}F`;
}

const sub = (familyId: string, over: Record<string, unknown>) =>
  seedRows(env, {
    family_subscription: [
      { family_id: familyId, status: 'active', is_trial: 0, product_id: 'everthere_family:monthly', updated_at: 1, ...over },
    ],
  });

let n = 0;
const usage = (familyId: string, seconds: number, ws: number, includedS = PLAN_SECONDS) =>
  seedRows(env, {
    usage_entry: [{ session_id: `use${++n}_${familyId}`, family_id: familyId, seconds, window_start: ws, included_s: includedS, created_at: ws }],
  });

const pack = (familyId: string, txn: string, at = 1, minutes = 60) =>
  seedRows(env, { minute_pack: [{ id: `mp_${txn}`, family_id: familyId, minutes, purchased_at: at, store_txn_id: txn }] });

describe('windowStart', () => {
  it('started Jan 31, now Mar 1 -> Feb 28/29', () => {
    expect(windowStart(utc(2026, 1, 31, 10), utc(2026, 3, 1, 9))).toBe(utc(2026, 2, 28, 10));
    expect(windowStart(utc(2028, 1, 31, 10), utc(2028, 3, 1, 9))).toBe(utc(2028, 2, 29, 10)); // leap year
  });

  it('is the latest anniversary at or before now, keeps the time of day, and never chains a clamped day', () => {
    const a = utc(2026, 1, 31, 10);
    expect(windowStart(a, utc(2026, 3, 31, 10))).toBe(utc(2026, 3, 31, 10)); // exactly at it
    expect(windowStart(a, utc(2026, 3, 31, 10) - 1)).toBe(utc(2026, 2, 28, 10));
    expect(windowStart(a, utc(2026, 4, 30, 12))).toBe(utc(2026, 4, 30, 10));
    expect(windowStart(utc(2026, 12, 15), utc(2027, 1, 20))).toBe(utc(2027, 1, 15)); // year rollover
    expect(windowStart(a, a)).toBe(a);
    expect(windowStart(a, a - DAY)).toBe(a); // before the start: the start
  });
});

describe('allowance and assertCanCall', () => {
  it('200 min per window on a yearly plan resets each month', async () => {
    const f = await family('by1');
    const a = utc(2026, 1, 10, 8);
    await sub(f, { sub_started_at: a, period_end: utc(2027, 1, 10, 8), product_id: 'everthere_family:yearly' });
    await usage(f, PLAN_SECONDS, utc(2026, 2, 10, 8)); // February's window is full
    const now = utc(2026, 3, 20);
    expect(await allowance(env, f, now)).toEqual({
      status: 'active', includedSeconds: 12000, packSeconds: 0, usedSeconds: 0,
      windowStart: utc(2026, 3, 10, 8), windowEnd: utc(2026, 4, 10, 8),
    });
    expect(await codeOf(assertCanCall(ON, f, now))).toBeNull();
    await usage(f, 11999, utc(2026, 3, 10, 8));
    expect(await codeOf(assertCanCall(ON, f, now))).toBeNull();
    await usage(f, 1, utc(2026, 3, 10, 8));
    expect((await allowance(env, f, now)).usedSeconds).toBe(12000);
    expect(await codeOf(assertCanCall(ON, f, now))).toBe('OUT_OF_MINUTES');
    // April: fresh 200.
    expect(await codeOf(assertCanCall(ON, f, utc(2026, 4, 10, 8)))).toBeNull();
  });

  it('trial allows 30 minutes total', async () => {
    const f = await family('by2');
    const t0 = utc(2026, 5, 1, 12);
    await sub(f, { status: 'trial', is_trial: 1, sub_started_at: t0, period_end: t0 + 7 * DAY });
    await usage(f, 1500, t0, TRIAL_SECONDS);
    const now = t0 + 6 * DAY;
    expect(await allowance(env, f, now)).toEqual({
      status: 'trial', includedSeconds: 1800, packSeconds: 0, usedSeconds: 1500, windowStart: t0, windowEnd: t0 + 7 * DAY,
    });
    expect(await codeOf(assertCanCall(ON, f, now))).toBeNull();
    await usage(f, 300, t0, TRIAL_SECONDS);
    expect(await codeOf(assertCanCall(ON, f, now))).toBe('OUT_OF_MINUTES');
  });

  it('NO_SUBSCRIPTION without a usable plan; cancelled is paid through period end; a lapsed active plan expires after 3 days', async () => {
    const now = utc(2026, 6, 15);
    const none = await family('by3a');
    expect((await allowance(env, none, now)).status).toBe('none');
    expect(await codeOf(assertCanCall(ON, none, now))).toBe('NO_SUBSCRIPTION');

    const expired = await family('by3b');
    await sub(expired, { status: 'expired', sub_started_at: now - 40 * DAY, period_end: now - 10 * DAY });
    expect(await codeOf(assertCanCall(ON, expired, now))).toBe('NO_SUBSCRIPTION');

    const cancelled = await family('by3c');
    await sub(cancelled, { status: 'cancelled', sub_started_at: now - 20 * DAY, period_end: now + 10 * DAY });
    const ca = await allowance(env, cancelled, now);
    expect(ca).toMatchObject({ status: 'cancelled', includedSeconds: 12000 });
    expect(await codeOf(assertCanCall(ON, cancelled, now))).toBeNull();
    expect(await hasActivePlan(env, cancelled, now)).toBe(true);
    expect((await allowance(env, cancelled, now + 10 * DAY)).status).toBe('expired');
    expect(await codeOf(assertCanCall(ON, cancelled, now + 10 * DAY))).toBe('NO_SUBSCRIPTION');
    expect(await hasActivePlan(env, cancelled, now + 10 * DAY)).toBe(false);

    const cancelledTrial = await family('by3d');
    await sub(cancelledTrial, { status: 'cancelled', is_trial: 1, sub_started_at: now - 2 * DAY, period_end: now + 5 * DAY });
    expect(await allowance(env, cancelledTrial, now)).toMatchObject({ status: 'cancelled', includedSeconds: 1800, windowStart: now - 2 * DAY });

    const lapsed = await family('by3e');
    await sub(lapsed, { status: 'active', sub_started_at: now - 40 * DAY, period_end: now - 2 * DAY });
    expect((await allowance(env, lapsed, now)).status).toBe('active');
    expect(await codeOf(assertCanCall(ON, lapsed, now))).toBeNull();
    expect((await allowance(env, lapsed, now + 2 * DAY)).status).toBe('expired');
    expect(await codeOf(assertCanCall(ON, lapsed, now + 2 * DAY))).toBe('NO_SUBSCRIPTION');
    expect(await hasActivePlan(env, lapsed, now + 2 * DAY)).toBe(false);

    const grace = await family('by3f');
    await sub(grace, { status: 'grace', sub_started_at: now - 20 * DAY, period_end: now + 3 * DAY });
    expect(await allowance(env, grace, now)).toMatchObject({ status: 'grace', includedSeconds: 12000 });
  });

  it('OUT_OF_MINUTES when used >= included; a pack adds 3600 seconds used only after included', async () => {
    const f = await family('by4');
    const a = utc(2026, 7, 1);
    const now = utc(2026, 7, 9);
    await sub(f, { sub_started_at: a, period_end: utc(2026, 8, 1) });
    await usage(f, 5000, a);
    await pack(f, 'by4-t1', a + DAY);
    // Included minutes are used first: the pack is untouched.
    expect(await allowance(env, f, now)).toMatchObject({ usedSeconds: 5000, includedSeconds: 12000, packSeconds: PACK_SECONDS });
    await usage(f, 7000, a);
    expect(await codeOf(assertCanCall(ON, f, now))).toBeNull(); // 12000 used, the pack still has 3600
    await usage(f, 3599, a);
    expect((await allowance(env, f, now)).packSeconds).toBe(1);
    expect(await codeOf(assertCanCall(ON, f, now))).toBeNull();
    await usage(f, 1, a);
    expect((await allowance(env, f, now)).packSeconds).toBe(0);
    expect(await codeOf(assertCanCall(ON, f, now))).toBe('OUT_OF_MINUTES');
  });

  it("an earlier window's overflow used pack seconds; a window counted without a plan used none", async () => {
    const f = await family('by5');
    const a = utc(2026, 1, 5);
    await sub(f, { sub_started_at: a, period_end: utc(2027, 1, 5) });
    await pack(f, 'by5-t1', a);
    await usage(f, 12000, utc(2026, 2, 5));
    await usage(f, 600, utc(2026, 2, 5)); // 10 minutes past the 200 in February
    await usage(f, 20_000, utc(2025, 12, 1), 0); // before the plan: no allowance, no packs used
    const now = utc(2026, 3, 6);
    expect(await allowance(env, f, now)).toMatchObject({ usedSeconds: 0, packSeconds: 3000 });
  });

  it('overage is forgiven: 6 months of overflow with no pack, then a pack bought -> the full 3600 s', async () => {
    const f = await family('by8');
    const a = utc(2026, 1, 3);
    await sub(f, { sub_started_at: a, period_end: utc(2027, 1, 3) });
    for (let m = 0; m < 6; m++) await usage(f, PLAN_SECONDS + 600, utc(2026, 1 + m, 3));
    const now = utc(2026, 7, 10);
    expect((await allowance(env, f, now)).packSeconds).toBe(0);
    await pack(f, 'by8-t1', now - DAY);
    expect(await allowance(env, f, now)).toMatchObject({ usedSeconds: 0, packSeconds: PACK_SECONDS });
  });

  it('overflow in a window after a pack was bought consumes it; overflow before the purchase does not', async () => {
    const f = await family('by9');
    const a = utc(2026, 1, 3);
    await sub(f, { sub_started_at: a, period_end: utc(2027, 1, 3) });
    await usage(f, PLAN_SECONDS + 900, utc(2026, 1, 3)); // January: before the pack, forgiven
    await pack(f, 'by9-t1', utc(2026, 1, 20) + 30 * DAY); // bought in February's window
    await usage(f, PLAN_SECONDS + 600, utc(2026, 2, 3)); // February: 10 minutes from the pack
    expect((await allowance(env, f, utc(2026, 3, 10))).packSeconds).toBe(3000);
  });

  it('overflow larger than the balance consumes only the balance', async () => {
    const f = await family('by10');
    const a = utc(2026, 1, 3);
    await sub(f, { sub_started_at: a, period_end: utc(2027, 1, 3) });
    await pack(f, 'by10-t1', a);
    await usage(f, PLAN_SECONDS + 5000, utc(2026, 1, 3)); // 5000 s over, only 3600 s of pack
    const now = utc(2026, 2, 10);
    expect((await allowance(env, f, now)).packSeconds).toBe(0);
    await pack(f, 'by10-t2', now - DAY);
    expect((await allowance(env, f, now)).packSeconds).toBe(PACK_SECONDS); // the 1400 s past the balance were free
    // The same cap in the current window: 5000 s over uses the 3600 s, and the call is refused, not owed.
    await usage(f, PLAN_SECONDS + 5000, utc(2026, 2, 3));
    expect((await allowance(env, f, now)).packSeconds).toBe(0);
    expect(await codeOf(assertCanCall(ON, f, now))).toBe('OUT_OF_MINUTES');
    // A pack bought later in the same window counts for that window (bought before its end), so it covers the
    // window's remaining 1400 s of overflow first.
    await pack(f, 'by10-t3', now);
    expect((await allowance(env, f, now)).packSeconds).toBe(PACK_SECONDS - 1400);
    expect(await codeOf(assertCanCall(ON, f, now))).toBeNull();
  });

  it('pack seconds the trial used stay used after the trial converts (windows re-anchor)', async () => {
    const f = await family('by6');
    const t0 = utc(2026, 4, 1);
    const t1 = t0 + 7 * DAY; // first paid period
    await sub(f, { status: 'active', is_trial: 0, sub_started_at: t1, period_end: t1 + 30 * DAY });
    await pack(f, 'by6-t1', t0 + DAY);
    await usage(f, 1800, t0, TRIAL_SECONDS);
    await usage(f, 1200, t0, TRIAL_SECONDS); // 20 minutes of the pack during the trial
    const now = t1 + DAY;
    expect(await allowance(env, f, now)).toMatchObject({
      status: 'active', includedSeconds: 12000, usedSeconds: 0, packSeconds: 2400, windowStart: t1,
    });
  });

  it('assertCanCall does nothing unless BILLING_ENABLED is 1, and never bills a demo family', async () => {
    const f = await family('by7');
    expect(await codeOf(assertCanCall(env as Env, f, NOW))).toBeNull();
    expect(await codeOf(assertCanCall({ ...(env as Env), BILLING_ENABLED: '0' }, f, NOW))).toBeNull();
    expect(await codeOf(assertCanCall(ON, f, NOW))).toBe('NO_SUBSCRIPTION');
    const demo = await family('by7d', { demo: true });
    expect(await codeOf(assertCanCall(ON, demo, NOW))).toBeNull();
  });
});

describe('usage ledger from finalize', () => {
  const deps = () => ({ napster: fakeNapster(), meta: fakeMeta() });
  const entries = (familyId: string) => all('SELECT * FROM usage_entry WHERE family_id = ?', familyId);

  it('usage_entry is written once per finalized call, daycare teacher calls included', async () => {
    const home = await world('ub1', { s: { org_id: null, caregiver_user_id: 'ub1P2', ended_at: NOW - MIN } });
    await finalizeSession(env as Env, home.id('s'), deps());
    await finalizeSession(env as Env, home.id('s'), deps());
    await finalizeSession(env as Env, home.id('st'), deps()); // a test call: never counted
    const rows = await entries(home.id('F'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ session_id: home.id('s'), seconds: 240 });

    // A teacher's call (org_id set) uses the family's minutes too: a daycare has no minutes of its own.
    const daycare = await world('ub2', { s: { ended_at: NOW - MIN } });
    await finalizeSession(env as Env, daycare.id('s'), deps());
    expect(await entries(daycare.id('F'))).toHaveLength(1);
  });

  it('a parent of the child calling through a daycare path is still a family call: counted (final review I8)', async () => {
    const w = await world('ub2p', { s: { caregiver_user_id: 'ub2pP', ended_at: NOW - MIN } }); // org_id set, caller a parent
    await finalizeSession(env as Env, w.id('s'), deps());
    expect(await entries(w.id('F'))).toHaveLength(1);
  });

  it('records the window and its allowance from the subscription at the call start', async () => {
    const w = await world('ub3', { s: { org_id: null, caregiver_user_id: 'ub3P', ended_at: NOW - MIN } });
    const a = NOW - 40 * DAY;
    await sub(w.id('F'), { sub_started_at: a, period_end: NOW + 20 * DAY });
    await finalizeSession(env as Env, w.id('s'), deps());
    const [row] = await entries(w.id('F'));
    expect(row).toMatchObject({ window_start: windowStart(a, NOW - 5 * MIN), included_s: PLAN_SECONDS });
  });

  it('a call under a comp with no subscription is counted in the comp window with the plan minutes', async () => {
    const w = await world('ub3c', { s: { org_id: null, caregiver_user_id: 'ub3cP', ended_at: NOW - MIN } });
    const a = NOW - 40 * DAY;
    await env.DB.batch([compStmt(env, { id: 'ub3c-g', familyId: w.id('F'), startsAt: a, endsAt: NOW + 50 * DAY, reason: 't', createdBy: 'o', now: a })]);
    await finalizeSession(env as Env, w.id('s'), deps());
    const [row] = await entries(w.id('F'));
    expect(row).toMatchObject({ window_start: windowStart(a, NOW - 5 * MIN), included_s: PLAN_SECONDS });
  });

  it('80% alert fires once per window', async () => {
    const w = await world('ub4', { s: { org_id: null, caregiver_user_id: 'ub4P', ended_at: NOW - MIN } });
    const f = w.id('F');
    const a = NOW - 10 * DAY;
    await sub(f, { sub_started_at: a, period_end: NOW + 20 * DAY });
    await usage(f, 9400, a);
    await seedRows(env, {
      comfort_session: [{
        id: w.id('s2'), napster_session_id: w.id('conn2'), child_id: w.id('C'), avatar_id: w.id('av'), caregiver_user_id: w.id('P'),
        org_id: null, reason: 'missing_parent', started_at: NOW - 4 * MIN, ended_at: NOW - 2 * MIN, status: 'closed', kind: 'child',
      }],
    });
    await finalizeSession(env as Env, w.id('s'), deps()); // 9400 + 240 = 9640 >= 9600
    const usageAlerts = () => all("SELECT * FROM alert WHERE kind = 'usage' AND user_id IN (?, ?) ORDER BY user_id", w.id('P'), w.id('P2'));
    const first = await usageAlerts();
    expect(first).toHaveLength(2);
    expect(first[0]).toMatchObject({ body: '160 of 200 minutes used this month.' });
    expect(first[0]!.title).toBeTruthy();
    await finalizeSession(env as Env, w.id('s2'), deps()); // still over 80%: no second alert
    expect(await usageAlerts()).toHaveLength(2);
  });

  it('no alert below 80%', async () => {
    const w = await world('ub5', { s: { org_id: null, caregiver_user_id: 'ub5P', ended_at: NOW - MIN } });
    await sub(w.id('F'), { sub_started_at: NOW - 10 * DAY, period_end: NOW + 20 * DAY });
    await finalizeSession(env as Env, w.id('s'), deps());
    expect(await all("SELECT * FROM alert WHERE kind = 'usage' AND user_id = ?", w.id('P'))).toHaveLength(0);
  });

  it('a running call is not ended when minutes run out (capOverdue ignores minutes)', async () => {
    const w = await world('ub6', { s: { org_id: null, caregiver_user_id: 'ub6P', max_call_ms: 600_000 } });
    await sub(w.id('F'), { sub_started_at: NOW - 10 * DAY, period_end: NOW + 20 * DAY });
    await usage(w.id('F'), 20_000, windowStart(NOW - 10 * DAY, NOW)); // far past the 200
    const n = fakeNapster();
    await capOverdue(env as Env, n as never, NOW);
    const row = await env.DB.prepare('SELECT ended_at, status FROM comfort_session WHERE id = ?').bind(w.id('s')).first();
    expect(row).toMatchObject({ ended_at: null, status: 'started' });
    expect(n.deleteConnection).not.toHaveBeenCalledWith(w.id('conn'));
  });
});

describe('GET /api/families/:id/usage', () => {
  const app = createApp({ verify: testVerify, fetchProfile: testFetchProfile });
  const get = (user: string, familyId: string) => app.request(`/api/families/${familyId}/usage`, { headers: authAs(user) }, env as Env);

  it('returns the allowance plus renewsAt to parents only', async () => {
    const f = await family('gu1');
    await seedRows(env, { user: [{ id: 'gu1X', name: 'X', email: 'gu1X@x', created_at: 1 }] });
    const a = Date.now() - 3 * DAY;
    const end = a + 30 * DAY;
    await sub(f, { sub_started_at: a, period_end: end });
    await usage(f, 600, a);
    const res = await get('gu1P', f);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, number>;
    expect(body).toMatchObject({ status: 'active', includedSeconds: 12000, packSeconds: 0, usedSeconds: 600, windowStart: a, renewsAt: end });
    expect(body.windowEnd).toBeGreaterThan(Date.now());
    expect((await get('gu1X', f)).status).toBe(404);
  });

  it('a cancelled plan does not renew', async () => {
    const f = await family('gu2');
    await sub(f, { status: 'cancelled', sub_started_at: Date.now() - DAY, period_end: Date.now() + 9 * DAY });
    const body = (await (await get('gu2P', f)).json()) as { status: string; renewsAt: number | null };
    expect(body).toMatchObject({ status: 'cancelled', renewsAt: null });
  });
});

// ---- RevenueCat webhook -------------------------------------------------------------------------------------------

const SECRET = 'rc-test-secret-not-real';
const RC = { ...(env as Env), REVENUECAT_WEBHOOK_AUTH: SECRET } as Env;
const rcApp = createApp({ verify: testVerify, fetchProfile: testFetchProfile });
const post = (body: unknown, auth: string | null = `Bearer ${SECRET}`, e: Env = RC) =>
  rcApp.request(
    '/api/webhooks/revenuecat',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth == null ? {} : { Authorization: auth }) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
    e,
  );

let evN = 0;
function ev(familyId: string, over: Record<string, unknown>) {
  const purchased = (over.purchased_at_ms as number | undefined) ?? utc(2026, 9, 1);
  return {
    api_version: '1.0',
    event: {
      id: `evt-${++evN}-${familyId}`,
      type: 'INITIAL_PURCHASE',
      app_user_id: familyId,
      product_id: 'everthere_family:monthly',
      period_type: 'NORMAL',
      purchased_at_ms: purchased,
      expiration_at_ms: purchased + 30 * DAY,
      event_timestamp_ms: purchased,
      transaction_id: `GPA.${evN}`,
      environment: 'PRODUCTION',
      ...over,
    },
  };
}
const subRow = (familyId: string) => env.DB.prepare('SELECT * FROM family_subscription WHERE family_id = ?').bind(familyId).first<Record<string, any>>();

describe('POST /api/webhooks/revenuecat', () => {
  it('webhook without the right Authorization is 401', async () => {
    const f = await family('rw1');
    const body = ev(f, {});
    expect((await post(body, null)).status).toBe(401);
    expect((await post(body, 'Bearer wrong')).status).toBe(401);
    expect((await post(body, SECRET)).status).toBe(401); // no "Bearer "
    expect((await post(body, `Bearer ${SECRET}x`)).status).toBe(401);
    // Fail closed: with no secret configured, every request is refused.
    expect((await post(body, 'Bearer ', env as Env)).status).toBe(401);
    expect((await post(body, 'Bearer undefined', env as Env)).status).toBe(401);
    expect(await subRow(f)).toBeNull();
    expect((await post(body)).status).toBe(200);
    expect(await subRow(f)).not.toBeNull();
  });

  it('INITIAL_PURCHASE with a trial starts the trial', async () => {
    const f = await family('rw2');
    const t0 = utc(2026, 9, 1, 15);
    expect((await post(ev(f, { period_type: 'TRIAL', purchased_at_ms: t0, expiration_at_ms: t0 + 7 * DAY }))).status).toBe(200);
    expect(await subRow(f)).toMatchObject({ status: 'trial', is_trial: 1, sub_started_at: t0, period_end: t0 + 7 * DAY, product_id: 'everthere_family:monthly' });
    expect(await allowance(env, f, t0 + DAY)).toMatchObject({ status: 'trial', includedSeconds: 1800, windowStart: t0, windowEnd: t0 + 7 * DAY });
  });

  it('duplicate webhook event id is ignored', async () => {
    const f = await family('rw3');
    const first = ev(f, { period_type: 'TRIAL' });
    expect((await post(first)).status).toBe(200);
    const again = { ...first, event: { ...first.event, type: 'EXPIRATION', event_timestamp_ms: utc(2027, 1, 1) } };
    expect((await post(again)).status).toBe(200);
    expect((await subRow(f))!.status).toBe('trial');
    expect(await all('SELECT * FROM revenuecat_event WHERE event_id = ?', first.event.id)).toHaveLength(1);
  });

  it('RENEWAL before INITIAL_PURCHASE still ends active with the right period_end', async () => {
    const f = await family('rw4');
    const p0 = utc(2026, 9, 1);
    const p1 = p0 + 30 * DAY;
    await post(ev(f, { type: 'RENEWAL', purchased_at_ms: p1, expiration_at_ms: p1 + 30 * DAY }));
    await post(ev(f, { type: 'INITIAL_PURCHASE', purchased_at_ms: p0, expiration_at_ms: p1 }));
    expect(await subRow(f)).toMatchObject({ status: 'active', is_trial: 0, period_end: p1 + 30 * DAY, sub_started_at: p0 });
  });

  it('a trial that converts re-anchors the windows once, at the first paid period', async () => {
    const f = await family('rw5');
    const t0 = utc(2026, 9, 3, 9);
    const p1 = t0 + 7 * DAY;
    const p2 = p1 + 31 * DAY;
    await post(ev(f, { period_type: 'TRIAL', purchased_at_ms: t0, expiration_at_ms: p1 }));
    expect((await subRow(f))!.sub_started_at).toBe(t0);
    await post(ev(f, { type: 'RENEWAL', purchased_at_ms: p1, expiration_at_ms: p2 }));
    expect(await subRow(f)).toMatchObject({ status: 'active', is_trial: 0, sub_started_at: p1, period_end: p2 });
    await post(ev(f, { type: 'RENEWAL', purchased_at_ms: p2, expiration_at_ms: p2 + 30 * DAY }));
    expect(await subRow(f)).toMatchObject({ sub_started_at: p1, period_end: p2 + 30 * DAY });
    expect(await allowance(env, f, p1 + DAY)).toMatchObject({ status: 'active', includedSeconds: 12000, windowStart: p1 });
  });

  it('a late trial INITIAL_PURCHASE after the conversion keeps the paid anchor', async () => {
    const f = await family('rw6');
    const t0 = utc(2026, 9, 3);
    const p1 = t0 + 7 * DAY;
    await post(ev(f, { type: 'RENEWAL', purchased_at_ms: p1, expiration_at_ms: p1 + 30 * DAY }));
    await post(ev(f, { period_type: 'TRIAL', purchased_at_ms: t0, expiration_at_ms: p1 }));
    expect(await subRow(f)).toMatchObject({ status: 'active', is_trial: 0, sub_started_at: p1, period_end: p1 + 30 * DAY });
  });

  it('CANCELLATION, UNCANCELLATION, BILLING_ISSUE, EXPIRATION and PRODUCT_CHANGE set the state; a stale event changes nothing', async () => {
    const f = await family('rw7');
    const p0 = utc(2026, 9, 1);
    const end = p0 + 30 * DAY;
    await post(ev(f, { purchased_at_ms: p0, expiration_at_ms: end }));
    await post(ev(f, { type: 'CANCELLATION', purchased_at_ms: p0, expiration_at_ms: end, event_timestamp_ms: p0 + 2 * DAY }));
    expect(await subRow(f)).toMatchObject({ status: 'cancelled', period_end: end });
    expect((await allowance(env, f, p0 + 3 * DAY)).status).toBe('cancelled');
    await post(ev(f, { type: 'UNCANCELLATION', purchased_at_ms: p0, expiration_at_ms: end, event_timestamp_ms: p0 + 3 * DAY }));
    expect((await subRow(f))!.status).toBe('active');
    // A cancellation sent before the uncancellation but delivered after it is stale.
    await post(ev(f, { type: 'CANCELLATION', purchased_at_ms: p0, expiration_at_ms: end, event_timestamp_ms: p0 + 2 * DAY + 1 }));
    expect((await subRow(f))!.status).toBe('active');
    await post(ev(f, { type: 'PRODUCT_CHANGE', new_product_id: 'everthere_family:yearly', purchased_at_ms: p0, expiration_at_ms: end, event_timestamp_ms: p0 + 4 * DAY }));
    expect(await subRow(f)).toMatchObject({ status: 'active', product_id: 'everthere_family:yearly' });
    await post(ev(f, {
      type: 'BILLING_ISSUE', purchased_at_ms: p0, expiration_at_ms: end, grace_period_expiration_at_ms: end + 7 * DAY, event_timestamp_ms: end,
    }));
    expect(await subRow(f)).toMatchObject({ status: 'grace', period_end: end + 7 * DAY });
    expect((await allowance(env, f, end + DAY)).status).toBe('grace');
    await post(ev(f, { type: 'EXPIRATION', purchased_at_ms: p0, expiration_at_ms: end + 7 * DAY, event_timestamp_ms: end + 7 * DAY }));
    expect((await subRow(f))!.status).toBe('expired');
    expect(await codeOf(assertCanCall(ON, f, end + 7 * DAY + 1))).toBe('NO_SUBSCRIPTION');
  });

  it('a new INITIAL_PURCHASE after the plan expired starts fresh windows', async () => {
    const f = await family('rw8');
    const p0 = utc(2026, 1, 1);
    await post(ev(f, { purchased_at_ms: p0, expiration_at_ms: p0 + 30 * DAY }));
    await post(ev(f, { type: 'EXPIRATION', purchased_at_ms: p0, expiration_at_ms: p0 + 30 * DAY, event_timestamp_ms: p0 + 30 * DAY }));
    const q0 = utc(2026, 5, 17);
    await post(ev(f, { purchased_at_ms: q0, expiration_at_ms: q0 + 30 * DAY }));
    expect(await subRow(f)).toMatchObject({ status: 'active', sub_started_at: q0, period_end: q0 + 30 * DAY });
  });

  it('a BILLING_ISSUE with period_type NORMAL after a trial does not spend the re-anchor; the RENEWAL does', async () => {
    const f = await family('rw11');
    const t0 = utc(2026, 10, 1);
    const p1 = t0 + 7 * DAY;
    await post(ev(f, { period_type: 'TRIAL', purchased_at_ms: t0, expiration_at_ms: p1 }));
    await post(ev(f, {
      type: 'BILLING_ISSUE', period_type: 'NORMAL', purchased_at_ms: p1, expiration_at_ms: p1, grace_period_expiration_at_ms: p1 + 3 * DAY, event_timestamp_ms: p1,
    }));
    expect(await subRow(f)).toMatchObject({ status: 'grace', is_trial: 1, sub_started_at: t0, period_end: p1 + 3 * DAY });
    for (const type of ['PRODUCT_CHANGE', 'UNCANCELLATION']) {
      await post(ev(f, { type, period_type: 'NORMAL', purchased_at_ms: p1, expiration_at_ms: p1 + 3 * DAY, event_timestamp_ms: p1 + DAY }));
      expect(await subRow(f)).toMatchObject({ is_trial: 1, sub_started_at: t0 });
    }
    const paid = p1 + 2 * DAY;
    await post(ev(f, { type: 'RENEWAL', period_type: 'NORMAL', purchased_at_ms: paid, expiration_at_ms: paid + 30 * DAY, event_timestamp_ms: paid }));
    expect(await subRow(f)).toMatchObject({ status: 'active', is_trial: 0, sub_started_at: paid, period_end: paid + 30 * DAY });
  });

  it('an event without a numeric event_timestamp_ms is malformed (200, nothing changes)', async () => {
    const f = await family('rw12');
    expect((await post(ev(f, { event_timestamp_ms: undefined }))).status).toBe(200);
    expect((await post(ev(f, { event_timestamp_ms: '2026-10-01' }))).status).toBe(200);
    expect(await subRow(f)).toBeNull();
    // Kept as history, with the reason, so RevenueCat's retry stays a duplicate.
    const rows = await all('SELECT outcome FROM revenuecat_event WHERE event_id LIKE ?', `%-${f}`);
    expect(rows.map((r: any) => r.outcome)).toEqual(['ignored:malformed', 'ignored:malformed']);
  });

  it('RENEWAL stores type, period_type, price and family', async () => {
    const f = await family('rh1');
    const p0 = utc(2026, 9, 1);
    const e = ev(f, { type: 'RENEWAL', purchased_at_ms: p0, expiration_at_ms: p0 + 30 * DAY, event_timestamp_ms: p0 + 5, price: 39 });
    expect((await post(e)).status).toBe(200);
    const [row] = await all('SELECT * FROM revenuecat_event WHERE event_id = ?', e.event.id);
    expect(row).toMatchObject({
      family_id: f, type: 'RENEWAL', product_id: 'everthere_family:monthly', period_type: 'NORMAL', price_usd: 39,
      cancel_reason: null, event_at: p0 + 5, outcome: 'applied',
    });
    const noPrice = ev(f, { type: 'RENEWAL', purchased_at_ms: p0, expiration_at_ms: p0 + 60 * DAY, price: 'free' });
    await post(noPrice);
    expect(((await all('SELECT price_usd FROM revenuecat_event WHERE event_id = ?', noPrice.event.id))[0] as any).price_usd).toBeNull();
  });

  it('ignored unknown-family event is stored with outcome ignored:family and a re-delivery is duplicate', async () => {
    const e = ev('no-such-family', {});
    const first = await post(e);
    expect(await first.json()).toMatchObject({ result: 'ignored', reason: 'family' });
    expect(await all('SELECT family_id, type, outcome FROM revenuecat_event WHERE event_id = ?', e.event.id)).toEqual([
      { family_id: 'no-such-family', type: 'INITIAL_PURCHASE', outcome: 'ignored:family' },
    ]);
    expect(await (await post(e)).json()).toMatchObject({ result: 'duplicate' });
    // An event with no id can't be keyed, so it isn't stored.
    const before = (await all('SELECT * FROM revenuecat_event')).length;
    await post({ event: { type: 'RENEWAL', app_user_id: 'x' } });
    expect((await all('SELECT * FROM revenuecat_event')).length).toBe(before);
  });

  it('refund is CANCELLATION with CUSTOMER_SUPPORT', () => {
    expect(isRefund({ type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT' })).toBe(true);
    expect(isRefund({ type: 'CANCELLATION', cancel_reason: 'UNSUBSCRIBE' })).toBe(false);
    expect(isRefund({ type: 'EXPIRATION', cancel_reason: 'CUSTOMER_SUPPORT' })).toBe(false);
  });

  it('subscription events for the minutes_60 product never touch the plan row', async () => {
    const f = await family('rw13');
    const p0 = utc(2026, 10, 1);
    await post(ev(f, { purchased_at_ms: p0, expiration_at_ms: p0 + 30 * DAY }));
    const before = await subRow(f);
    for (const type of ['CANCELLATION', 'EXPIRATION', 'INITIAL_PURCHASE', 'RENEWAL']) {
      const res = await post(ev(f, { type, product_id: 'minutes_60', purchased_at_ms: p0 + DAY, expiration_at_ms: p0 + DAY, event_timestamp_ms: p0 + 2 * DAY }));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ result: 'ignored', reason: 'product' });
    }
    expect(await subRow(f)).toEqual(before);
  });

  it('the same minutes_60 transaction_id twice credits once', async () => {
    const f = await family('rw9');
    const buy = (txn: string) =>
      post(ev(f, { type: 'NON_RENEWING_PURCHASE', product_id: 'minutes_60', period_type: 'NORMAL', transaction_id: txn, expiration_at_ms: null }));
    expect((await buy('GPA.pack-1')).status).toBe(200);
    expect((await buy('GPA.pack-1')).status).toBe(200);
    expect(await all('SELECT minutes FROM minute_pack WHERE family_id = ?', f)).toEqual([{ minutes: 60 }]);
    await buy('GPA.pack-2');
    expect(await all('SELECT minutes FROM minute_pack WHERE family_id = ?', f)).toHaveLength(2);
    // Another one-time product is not a pack.
    await post(ev(f, { type: 'NON_RENEWING_PURCHASE', product_id: 'something_else', transaction_id: 'GPA.other', expiration_at_ms: null }));
    expect(await all('SELECT minutes FROM minute_pack WHERE family_id = ?', f)).toHaveLength(2);
  });

  it('unknown families, unhandled types and malformed payloads get 200 and change nothing', async () => {
    const f = await family('rw10');
    expect((await post(ev('no-such-family', {}))).status).toBe(200);
    expect(await subRow('no-such-family')).toBeNull();
    for (const type of ['TEST', 'TRANSFER', 'SUBSCRIBER_ALIAS', 'SUBSCRIPTION_PAUSED']) {
      expect((await post(ev(f, { type }))).status).toBe(200);
    }
    expect((await post('{not json')).status).toBe(200);
    expect((await post({ api_version: '1.0' })).status).toBe(200);
    expect((await post(ev(f, { id: undefined }))).status).toBe(200);
    expect((await post(ev(f, { expiration_at_ms: 'soon' }))).status).toBe(200);
    expect((await post(ev(f, { purchased_at_ms: null, event_timestamp_ms: null }))).status).toBe(200);
    expect(await subRow(f)).toBeNull();
  });
});
