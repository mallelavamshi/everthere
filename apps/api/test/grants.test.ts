import { describe, it, expect } from 'vitest';
import { env } from 'cloudflare:workers';
import type { Env } from '../src/env';
import { seedRows } from './helpers';
import { hasActivePlan, allowance, assertCanCall, usageView, PLAN_SECONDS, windowStart } from '../src/services/billing';
import { activeGrant, compStmt, goodwillUsedRecently, grantMinutesStmts, revokeGrantStmt } from '../src/services/grants';

const DAY = 86_400_000;
const ON = { ...(env as Env), BILLING_ENABLED: '1' } as Env;
const T0 = Date.UTC(2026, 9, 1);

async function family(f: string) {
  await seedRows(env, { family: [{ id: f, created_at: 1 }] });
  return f;
}
const comp = (f: string, id: string, startsAt: number, endsAt: number) =>
  env.DB.batch([compStmt(env, { id, familyId: f, startsAt, endsAt, reason: 'test', createdBy: 'owner', now: startsAt })]);

describe('comps and minute grants', () => {
  it('comp gives a family with no plan 200 minutes and status active', async () => {
    const f = await family('gF1');
    await comp(f, 'g1', T0, T0 + 90 * DAY);
    const at = T0 + 40 * DAY;
    expect(await activeGrant(env, f, at)).toEqual({ id: 'g1', startsAt: T0, endsAt: T0 + 90 * DAY });
    expect(await allowance(env, f, at)).toMatchObject({
      status: 'active', includedSeconds: PLAN_SECONDS, windowStart: windowStart(T0, at), comp: true,
    });
    expect(await usageView(env, f, at)).toMatchObject({ status: 'active', comp: true, renewsAt: null });
    await expect(assertCanCall(ON, f, at)).resolves.toBeUndefined();
    // Outside the comp: nothing.
    expect(await activeGrant(env, f, T0 + 91 * DAY)).toBeNull();
    expect((await allowance(env, f, T0 + 91 * DAY)).status).toBe('none');
  });

  it('store plan wins over a comp', async () => {
    const f = await family('gF2');
    await comp(f, 'g2', T0, T0 + 90 * DAY);
    await seedRows(env, {
      family_subscription: [{ family_id: f, status: 'active', is_trial: 0, sub_started_at: T0 + 3 * DAY, period_end: T0 + 33 * DAY, product_id: 'p', updated_at: 1 }],
    });
    const a = await allowance(env, f, T0 + 10 * DAY);
    expect(a.windowStart).toBe(T0 + 3 * DAY);
    expect(a.comp).toBeUndefined();
    expect((await usageView(env, f, T0 + 10 * DAY)).renewsAt).toBe(T0 + 33 * DAY);
  });

  it('revoked comp no longer counts', async () => {
    const f = await family('gF3');
    await comp(f, 'g3', T0, T0 + 90 * DAY);
    await env.DB.batch([revokeGrantStmt(env, 'g3', T0 + DAY)]);
    expect(await activeGrant(env, f, T0 + 2 * DAY)).toBeNull();
    expect((await allowance(env, f, T0 + 2 * DAY)).status).toBe('none');
  });

  it('the comp that ends last is the current one', async () => {
    const f = await family('gF4');
    await comp(f, 'g4a', T0, T0 + 30 * DAY);
    await comp(f, 'g4b', T0, T0 + 60 * DAY);
    expect((await activeGrant(env, f, T0 + DAY))!.id).toBe('g4b');
  });

  it('granted minutes appear as a pack in usageView', async () => {
    const f = await family('gF5');
    await seedRows(env, {
      family_subscription: [{ family_id: f, status: 'active', is_trial: 0, sub_started_at: T0, period_end: T0 + 30 * DAY, product_id: 'p', updated_at: 1 }],
    });
    await env.DB.batch(grantMinutesStmts(env, f, 25, 'goodwill:abc', T0 + DAY));
    await env.DB.batch(grantMinutesStmts(env, f, 25, 'goodwill:abc', T0 + DAY)); // repeated: credits once
    expect((await usageView(env, f, T0 + 2 * DAY)).packSeconds).toBe(25 * 60);
    const pack = await env.DB.prepare('SELECT store_txn_id FROM minute_pack WHERE family_id = ?').bind(f).all<{ store_txn_id: string }>();
    expect(pack.results).toEqual([{ store_txn_id: 'grant:goodwill:abc' }]);
  });

  it('goodwill is limited to one in 30 days', async () => {
    const f = await family('gF6');
    expect(await goodwillUsedRecently(env, f, T0)).toBe(false);
    await env.DB.batch(grantMinutesStmts(env, f, 10, 'plain1', T0)); // not goodwill
    expect(await goodwillUsedRecently(env, f, T0 + DAY)).toBe(false);
    await env.DB.batch(grantMinutesStmts(env, f, 10, 'goodwill:g1', T0));
    expect(await goodwillUsedRecently(env, f, T0 + 29 * DAY)).toBe(true);
    expect(await goodwillUsedRecently(env, f, T0 + 31 * DAY)).toBe(false);
  });

  it('hasActivePlan is true under a comp, false once revoked or expired', async () => {
    const f = await family('gF7');
    expect(await hasActivePlan(env, f, T0 + DAY)).toBe(false);
    await comp(f, 'g7', T0, T0 + 10 * DAY);
    expect(await hasActivePlan(env, f, T0 + DAY)).toBe(true);
    expect(await hasActivePlan(env, f, T0 + 11 * DAY)).toBe(false); // expired
    await env.DB.batch([revokeGrantStmt(env, 'g7', T0 + 2 * DAY)]);
    expect(await hasActivePlan(env, f, T0 + 3 * DAY)).toBe(false); // revoked
  });

  it('a comp ending mid-window ends that window at endsAt', async () => {
    const f = await family('gF8');
    await comp(f, 'g8', T0, T0 + 45 * DAY);
    const a = await allowance(env, f, T0 + 40 * DAY);
    expect(a.windowStart).toBe(windowStart(T0, T0 + 40 * DAY));
    expect(a.windowEnd).toBe(T0 + 45 * DAY);
  });
});
