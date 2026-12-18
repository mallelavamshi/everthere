import { describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { createOwnerApp } from '../src/owner/app';
import { finishDeferredRetirements } from '../src/services/avatars';
import { applyRevenueCatEvent } from '../src/services/billing';
import { eventLabel } from '../src/owner/routes/billing';
import type { Env } from '../src/env';
import { seedRows } from './helpers';

const NOW = Date.now();
const napster = {
  createCompanion: vi.fn(async (_b: unknown) => ({ id: 'newcomp' })),
  createDigitalTwin: vi.fn(async (_b: unknown) => ({ id: 'newtwin' })),
  deleteAgent: vi.fn(async (_id: string) => undefined),
  deleteCompanion: vi.fn(async (_id: string) => undefined),
};
const ownerApp = createOwnerApp({ verify: async (t) => ({ email: t }), napster: napster as never });
const e: Env = { ...env, OWNER_EMAILS: 'boss@x.com' };

type Json = Record<string, any>;
const call = (method: string, path: string, who: string, body?: unknown) =>
  ownerApp.request(
    path,
    {
      method,
      headers: { 'Cf-Access-Jwt-Assertion': who, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    e,
  );
const BOSS = 'boss@x.com';
const SAM = 'sam@x.com';
const q = <T>(sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .all<T>()
    .then((r) => r.results);
const code = async (res: Response) => ((await res.json()) as Json).error?.code;
const audits = (action: string) => q<Json>('SELECT * FROM audit_log WHERE action = ? ORDER BY at', action);
const REASON = 'Parent called about it';

await seedRows(env, { owner_staff: [{ email: SAM, role: 'support', added_by: BOSS, added_at: 1 }] });

async function seedFamily(p: string) {
  await seedRows(env, {
    user: [{ id: `${p}_u`, name: 'Pat Doe', email: `${p}@x`, created_at: 1 }],
    family: [{ id: `${p}_f`, created_at: 1 }],
    family_member: [{ family_id: `${p}_f`, user_id: `${p}_u`, role: 'parent' }],
  });
  return { u: `${p}_u`, f: `${p}_f` };
}

describe('billing actions', () => {
  it('goodwill pack twice in 30 days is refused for support, allowed for owner', async () => {
    const w = await seedFamily('gw');
    const first = await call('POST', `/owner/families/${w.f}/goodwill-pack`, SAM, { reason: REASON });
    expect(first.status).toBe(200);
    const packs = await q<Json>('SELECT * FROM minute_pack WHERE family_id = ?', w.f);
    expect(packs).toHaveLength(1);
    expect(packs[0]).toMatchObject({ minutes: 60 });
    expect(packs[0]!.store_txn_id).toMatch(/^grant:goodwill:/);

    const again = await call('POST', `/owner/families/${w.f}/goodwill-pack`, SAM, { reason: REASON });
    expect(again.status).toBe(400);
    expect(((await again.json()) as Json).error).toEqual({ code: 'INVALID', message: 'This family had a goodwill pack in the last 30 days' });

    const owner = await call('POST', `/owner/families/${w.f}/goodwill-pack`, BOSS, { reason: REASON });
    expect(owner.status).toBe(200);
    expect(await q('SELECT 1 FROM minute_pack WHERE family_id = ?', w.f)).toHaveLength(2);
    const rows = await audits('grant.goodwill');
    expect(rows.filter((r) => r.target_id === w.f)).toHaveLength(2);
    expect(JSON.parse(rows.at(-1)!.details_json)).toEqual({ minutes: 60 });
  });

  it('grant minutes is owner only, within 1 to 1000, and audited with the amount', async () => {
    const w = await seedFamily('gm');
    expect((await call('POST', `/owner/families/${w.f}/grant-minutes`, SAM, { minutes: 30, reason: REASON })).status).toBe(403);
    expect((await call('POST', `/owner/families/${w.f}/grant-minutes`, BOSS, { minutes: 1001, reason: REASON })).status).toBe(400);
    expect((await call('POST', `/owner/families/${w.f}/grant-minutes`, BOSS, { minutes: 30, reason: 'no' })).status).toBe(400);
    expect((await call('POST', `/owner/families/nope/grant-minutes`, BOSS, { minutes: 30, reason: REASON })).status).toBe(404);
    expect((await call('POST', `/owner/families/${w.f}/grant-minutes`, BOSS, { minutes: 30, reason: REASON })).status).toBe(200);
    const packs = await q<Json>('SELECT * FROM minute_pack WHERE family_id = ?', w.f);
    expect(packs).toHaveLength(1);
    expect(packs[0]).toMatchObject({ minutes: 30 });
    expect(packs[0]!.store_txn_id).toMatch(/^grant:/);
    const a = (await audits('grant.minutes')).find((r) => r.target_id === w.f)!;
    expect(JSON.parse(a.details_json)).toEqual({ minutes: 30 });
  });

  it('comp needs the days typed', async () => {
    const w = await seedFamily('cp');
    const path = `/owner/families/${w.f}/comp`;
    expect(await code(await call('POST', path, BOSS, { days: 30, reason: REASON }))).toBe('CONFIRM_REQUIRED');
    expect(await code(await call('POST', path, BOSS, { days: 30, reason: REASON, confirm: 31 }))).toBe('CONFIRM_REQUIRED');
    expect(await code(await call('POST', path, BOSS, { days: 30, reason: REASON, confirm: 'thirty' }))).toBe('CONFIRM_REQUIRED');
    expect(await q('SELECT 1 FROM plan_grant WHERE family_id = ?', w.f)).toHaveLength(0);
    expect((await call('POST', path, SAM, { days: 30, reason: REASON, confirm: 30 })).status).toBe(403);
    expect((await call('POST', path, BOSS, { days: 366, reason: REASON, confirm: 366 })).status).toBe(400);

    const ok = await call('POST', path, BOSS, { days: 30, reason: REASON, confirm: ' 30 ' });
    expect(ok.status).toBe(200);
    const [g] = await q<Json>('SELECT * FROM plan_grant WHERE family_id = ?', w.f);
    expect(g!.ends_at - g!.starts_at).toBe(30 * 86_400_000);
    expect(g).toMatchObject({ created_by: BOSS, reason: REASON, revoked_at: null });
    expect(JSON.parse((await audits('grant.comp')).find((r) => r.target_id === w.f)!.details_json)).toEqual({ days: 30 });
    expect((await call('POST', path, BOSS, { days: 7, reason: REASON, confirm: 7 })).status).toBe(200);
  });

  it('revoke ends a comp and is audited', async () => {
    const w = await seedFamily('rv');
    const made = (await (await call('POST', `/owner/families/${w.f}/comp`, BOSS, { days: 10, reason: REASON, confirm: 10 })).json()) as Json;
    expect((await call('POST', `/owner/grants/${made.id}/revoke`, SAM, { reason: REASON })).status).toBe(403);
    expect((await call('POST', `/owner/grants/nope/revoke`, BOSS, { reason: REASON })).status).toBe(404);
    expect((await call('POST', `/owner/grants/${made.id}/revoke`, BOSS, { reason: REASON })).status).toBe(200);
    const [g] = await q<Json>('SELECT revoked_at FROM plan_grant WHERE id = ?', made.id);
    expect(g!.revoked_at).toBeGreaterThan(0);
    expect((await audits('grant.revoke')).filter((r) => r.target_id === made.id)).toMatchObject([{ details_json: '{}' }]);
    const twice = await call('POST', `/owner/grants/${made.id}/revoke`, BOSS, { reason: REASON });
    expect(((await twice.json()) as Json).error).toEqual({ code: 'INVALID', message: 'This grant has already ended.' });
    expect((await audits('grant.revoke')).filter((r) => r.target_id === made.id)).toHaveLength(1);
  });
});

describe('billing reads', () => {
  it('billing events read in plain words', async () => {
    const w = await seedFamily('ev');
    const ev = (event_id: string, o: Record<string, unknown>) => ({ event_id, received_at: NOW, family_id: w.f, outcome: 'applied', ...o });
    await seedRows(env, {
      family_subscription: [{ family_id: w.f, status: 'active', is_trial: 0, sub_started_at: NOW - 5 * 86_400_000, period_end: NOW + 20 * 86_400_000, product_id: 'plan_monthly', updated_at: NOW }],
      revenuecat_event: [
        ev('ev1', { type: 'INITIAL_PURCHASE', period_type: 'TRIAL', event_at: NOW - 6000 }),
        ev('ev2', { type: 'INITIAL_PURCHASE', period_type: 'NORMAL', price_usd: 39, event_at: NOW - 5000 }),
        ev('ev3', { type: 'RENEWAL', period_type: 'NORMAL', price_usd: 39, event_at: NOW - 4000, store_order_id: 'GPA.1234-5678' }),
        ev('ev4', { type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT', event_at: NOW - 3000 }),
        ev('ev5', { type: 'BILLING_ISSUE', event_at: NOW - 2000 }),
        ev('ev6', { type: 'EXPIRATION', event_at: NOW - 1000 }),
        ev('ev7', { type: 'NON_RENEWING_PURCHASE', product_id: 'minutes_60', price_usd: 7.99, event_at: NOW }),
        ev('ev8', { type: 'CANCELLATION', cancel_reason: 'UNSUBSCRIBE', event_at: NOW - 500 }),
      ],
      minute_pack: [{ id: 'mpb', family_id: w.f, minutes: 60, purchased_at: NOW - 10, store_txn_id: 'GPA.1234' }],
    });
    await call('POST', `/owner/families/${w.f}/grant-minutes`, BOSS, { minutes: 15, reason: REASON });
    const res = await call('GET', `/owner/families/${w.f}/billing`, SAM);
    expect(res.status).toBe(200);
    const v = (await res.json()) as Json;
    expect(v.events.map((x: Json) => x.label)).toEqual([
      'Minute pack bought', 'Cancelled', 'Plan ended', 'Payment problem', 'Refunded by Google', 'Renewed', 'Started paying', 'Free trial started',
    ]);
    expect(v.events[5]).toEqual({ at: NOW - 4000, label: 'Renewed', priceUsd: 39, outcome: 'applied', storeOrderId: 'GPA.1234-5678' });
    expect(v.events[4]).not.toHaveProperty('storeOrderId');
    expect(v.plan).toMatchObject({ effectiveStatus: 'active', productId: 'plan_monthly', isTrial: false });
    expect(v.plan.usage.includedSeconds).toBe(12000);
    expect(v.packs.map((p: Json) => p.source).sort()).toEqual(['bought', 'grant']);
    expect(v.packs.find((p: Json) => p.source === 'bought')).toMatchObject({ minutes: 60, storeOrderId: 'GPA.1234' });
    expect(v.grants).toEqual([]);
    expect((await call('GET', '/owner/families/nope/billing', BOSS)).status).toBe(404);
  });

  it('a webhook renewal keeps its store order id', async () => {
    const w = await seedFamily('so');
    const ev = (id: string, extra: Record<string, unknown>) => ({
      event: { id, type: 'RENEWAL', app_user_id: w.f, product_id: 'plan_monthly', period_type: 'NORMAL', price: 39, event_timestamp_ms: NOW, purchased_at_ms: NOW, expiration_at_ms: NOW + 30 * 86_400_000, ...extra },
    });
    expect(await applyRevenueCatEvent(e, ev('so1', { transaction_id: 'GPA.1234-5678' }), NOW)).toEqual({ result: 'applied' });
    await applyRevenueCatEvent(e, ev('so2', { transaction_id: 42 }), NOW - 1);
    const v = (await (await call('GET', `/owner/families/${w.f}/billing`, BOSS)).json()) as Json;
    expect(v.events[0]).toMatchObject({ label: 'Renewed', storeOrderId: 'GPA.1234-5678' });
    expect(v.events[1]).not.toHaveProperty('storeOrderId');
  });

  it('labels the rest in plain words', () => {
    expect(eventLabel('RENEWAL', null, 'TRIAL')).toBe('Free trial started');
        expect(eventLabel(null, null, null)).toBe('Unreadable event');
    expect([eventLabel('PRODUCT_CHANGE', null, null), eventLabel('UNCANCELLATION', null, null), eventLabel('SUBSCRIPTION_PAUSED', null, null), eventLabel('TRANSFER', null, null)]).toEqual([
      'Plan changed', 'Turned back on', 'Paused', 'Moved to another account',
    ]);
    expect(eventLabel('SOMETHING_NEW', null, null)).toBe('Other plan change');
  });

  it('billing errors lists only ignored events, newest first', async () => {
    await seedRows(env, {
      revenuecat_event: [
        { event_id: 'er1', received_at: NOW - 10, family_id: null, type: 'TEST', outcome: 'ignored:type', event_at: NOW - 10 },
        { event_id: 'er2', received_at: NOW, family_id: 'nofam', type: 'RENEWAL', outcome: 'ignored:family', event_at: NOW },
        { event_id: 'er3', received_at: NOW, family_id: 'f', type: 'RENEWAL', outcome: 'applied', event_at: NOW },
      ],
    });
    const items = ((await (await call('GET', '/owner/billing/errors', SAM)).json()) as Json).items as Json[];
    const mine = items.filter((i) => ['er1', 'er2', 'er3'].includes(i.eventId));
    expect(mine.map((i) => i.eventId)).toEqual(['er2', 'er1']);
    expect(mine[0]).toMatchObject({ reason: 'family', familyId: 'nofam', label: 'Renewed' });
  });
});

/** An avatar row of a parent, with the build state Retry reads. */
const avatar = (id: string, userId: string, o: Record<string, unknown> = {}) => ({
  id, user_id: userId, status: 'failed', kind: 'video', parent_title: 'Mommy', created_at: NOW - 3_600_000, napster_companion_id: `comp_${id}`,
  voice_id: 'custom:old', source_video_key: `avatar/${userId}/video.mp4`, photo_key: null, gender: 'female', ethnicity: 'white', consent_name: 'Pat Doe', ...o,
});

describe('avatar queue, retry and retire', () => {
  it('queue lists creating avatars and last 7 days of failed ones with whether Retry works', async () => {
    const w = await seedFamily('qu');
    await seedRows(env, {
      avatar: [
        avatar('qu_fail', w.u),
        avatar('qu_gone', w.u, { source_video_key: null }),
        avatar('qu_new', w.u, { status: 'creating', created_at: NOW - 5000, source_video_key: 'k' }),
        avatar('qu_old', w.u, { created_at: NOW - 8 * 86_400_000 }),
        avatar('qu_ready', w.u, { status: 'ready' }),
      ],
    });
    expect((await call('GET', '/owner/avatars/queue', SAM)).status).toBe(200);
    const items = ((await (await call('GET', '/owner/avatars/queue', BOSS)).json()) as Json).items as Json[];
    const mine = items.filter((i) => i.id.startsWith('qu_'));
    expect(mine.map((i) => i.id).sort()).toEqual(['qu_fail', 'qu_gone', 'qu_new']);
    const byId = Object.fromEntries(mine.map((i) => [i.id, i]));
    expect(byId.qu_fail).toMatchObject({ familyId: w.f, kind: 'video', napsterCompanionId: 'comp_qu_fail', napsterAgentId: null, canRetry: true });
    expect(byId.qu_fail.ageMs).toBeGreaterThanOrEqual(3_600_000);
    expect(byId.qu_gone.canRetry).toBe(false);
    expect(byId.qu_new.canRetry).toBe(false);
  });

  it('retry refuses when recordings are gone', async () => {
    const w = await seedFamily('rg');
    await seedRows(env, { avatar: [avatar('rg_a', w.u, { source_video_key: null })] });
    const res = await call('POST', '/owner/avatars/rg_a/retry', BOSS, { reason: REASON });
    expect(res.status).toBe(400);
    expect(((await res.json()) as Json).error).toEqual({ code: 'INVALID', message: 'The recordings are gone. The parent needs to make a new avatar.' });
    expect(await q('SELECT 1 FROM avatar WHERE retry_of = ?', 'rg_a')).toHaveLength(0);
  });

  it('retry creates a new creating row linked by retry_of and does not use a redo', async () => {
    const w = await seedFamily('rt');
    await seedRows(env, { avatar: [avatar('rt_a', w.u)] });
    const windowEnd = Date.UTC(new Date(NOW).getUTCFullYear(), new Date(NOW).getUTCMonth() + 1, 1);
    await seedRows(env, { rate_limit: [{ key: `avatar-create:${w.u}`, window_start: windowEnd, count: 2 }] });
    napster.createDigitalTwin.mockClear();

    expect((await call('POST', '/owner/avatars/rt_a/retry', SAM, { reason: REASON })).status).toBe(403);
    expect((await call('POST', '/owner/avatars/rt_a/retry', BOSS, { reason: 'no' })).status).toBe(400);
    const res = await call('POST', '/owner/avatars/rt_a/retry', BOSS, { reason: REASON });
    expect(res.status).toBe(200);
    const { newAvatarId } = (await res.json()) as Json;

    expect(napster.createDigitalTwin).toHaveBeenCalledTimes(1);
    expect(napster.createDigitalTwin.mock.calls[0]![0]).toMatchObject({ version: 'v2', firstName: 'Pat', gender: 'female', ethnicity: 'white' });
    const [fresh] = await q<Json>('SELECT * FROM avatar WHERE id = ?', newAvatarId);
    expect(fresh).toMatchObject({ status: 'creating', retry_of: 'rt_a', kind: 'video', user_id: w.u, source_video_key: 'avatar/rt_u/video.mp4', napster_companion_id: 'newtwin', voice_id: 'custom:newtwin' });
    expect((await q<Json>('SELECT status FROM avatar WHERE id = ?', 'rt_a'))[0]!.status).toBe('failed');
    expect((await q<Json>('SELECT count FROM rate_limit WHERE key = ?', `avatar-create:${w.u}`))[0]!.count).toBe(2);
    const a = (await audits('avatar.retry')).find((r) => r.target_id === 'rt_a')!;
    expect(JSON.parse(a.details_json)).toEqual({ newAvatarId });

    const twice = await call('POST', '/owner/avatars/rt_a/retry', BOSS, { reason: REASON });
    expect(await code(twice)).toBe('INVALID');
    expect(napster.createDigitalTwin).toHaveBeenCalledTimes(1);
  });

  it('retry of a photo avatar rebuilds the companion with its stock voice', async () => {
    const w = await seedFamily('rp');
    await seedRows(env, { avatar: [avatar('rp_a', w.u, { kind: 'photo_stock', source_video_key: null, photo_key: 'avatar/rp_u/p.jpg', voice_id: 'Ember', gender: null, ethnicity: null })] });
    napster.createCompanion.mockClear();
    const res = await call('POST', '/owner/avatars/rp_a/retry', BOSS, { reason: REASON });
    expect(res.status).toBe(200);
    expect(napster.createCompanion).toHaveBeenCalledTimes(1);
    const { newAvatarId } = (await res.json()) as Json;
    expect((await q<Json>('SELECT * FROM avatar WHERE id = ?', newAvatarId))[0]).toMatchObject({ kind: 'photo_stock', voice_id: 'Ember', photo_key: 'avatar/rp_u/p.jpg', retry_of: 'rp_a' });
  });

  it('retire deletes the Napster agent and keeps sessions', async () => {
    const w = await seedFamily('re');
    await seedRows(env, {
      avatar: [avatar('re_a', w.u, { status: 'approved', napster_agent_id: 'agent_re', napster_companion_id: 'comp_re' }), avatar('re_b', w.u, { status: 'approved' })],
      comfort_session: [{ id: 're_s', avatar_id: 're_a', caregiver_user_id: w.u, started_at: NOW - 9000, ended_at: NOW - 8000, status: 'ended', kind: 'test' }],
    });
    napster.deleteAgent.mockClear();
    napster.deleteCompanion.mockClear();
    expect((await call('POST', '/owner/avatars/re_a/retire', SAM, { reason: REASON, confirm: 'RETIRE' })).status).toBe(403);
    expect(await code(await call('POST', '/owner/avatars/re_a/retire', BOSS, { reason: REASON }))).toBe('CONFIRM_REQUIRED');
    expect(napster.deleteAgent).not.toHaveBeenCalled();

    // A failing delete is tolerated and recorded; the avatar is still retired.
    napster.deleteCompanion.mockRejectedValueOnce(new Error('boom'));
    const ok = await call('POST', '/owner/avatars/re_a/retire', BOSS, { reason: REASON, confirm: ' retire ' });
    expect(ok.status).toBe(200);
    expect(napster.deleteAgent).toHaveBeenCalledWith('agent_re');
    expect(napster.deleteCompanion).toHaveBeenCalledWith('comp_re');
    expect((await q<Json>('SELECT status FROM avatar WHERE id = ?', 're_a'))[0]!.status).toBe('retired');
    expect((await q<Json>('SELECT avatar_id FROM comfort_session WHERE id = ?', 're_s'))[0]!.avatar_id).toBe('re_a');
    expect((await q<Json>(`SELECT detail FROM ops_event WHERE kind = 'deleteCompanion_failed'`)).some((o) => o.detail.includes('re_a'))).toBe(true);
    expect((await audits('avatar.retire')).find((r) => r.target_id === 're_a')).toMatchObject({ details_json: '{}' });

    // The cron cleanup of replaced avatars must leave an owner-retired one (and its history) alone.
    await finishDeferredRetirements(e, napster as never);
    expect(await q('SELECT 1 FROM avatar WHERE id = ?', 're_a')).toHaveLength(1);
    expect((await q<Json>('SELECT avatar_id FROM comfort_session WHERE id = ?', 're_s'))[0]!.avatar_id).toBe('re_a');
    expect(await code(await call('POST', '/owner/avatars/re_a/retire', BOSS, { reason: REASON, confirm: 'RETIRE' }))).toBe('INVALID');
    expect((await audits('avatar.retire')).filter((r) => r.target_id === 're_a')).toHaveLength(1);

    // The on/off switch cannot touch a retired avatar, so nothing can clear what keeps it from the cleanup.
    for (const [path, body] of [['enable', { reason: REASON }], ['disable', { reason: REASON, confirm: 'OFF' }]] as const) {
      const res = await call('POST', `/owner/avatars/re_a/${path}`, BOSS, body);
      expect(((await res.json()) as Json).error).toEqual({ code: 'INVALID', message: 'This avatar has been retired.' });
    }
    expect((await q<Json>('SELECT retired_by_owner_at FROM avatar WHERE id = ?', 're_a'))[0]!.retired_by_owner_at).toBeGreaterThan(0);
    await finishDeferredRetirements(e, napster as never);
    expect(await q('SELECT 1 FROM avatar WHERE id = ?', 're_a')).toHaveLength(1);
    expect((await q<Json>('SELECT avatar_id FROM comfort_session WHERE id = ?', 're_s'))[0]!.avatar_id).toBe('re_a');
  });

  it('retire refuses while a call is live on the avatar', async () => {
    const w = await seedFamily('rn');
    await seedRows(env, {
      avatar: [avatar('rn_a', w.u, { status: 'approved', napster_agent_id: 'agent_rn' })],
      comfort_session: [{ id: 'rn_s', avatar_id: 'rn_a', caregiver_user_id: w.u, started_at: NOW, status: 'active', kind: 'test' }],
    });
    napster.deleteAgent.mockClear();
    const res = await call('POST', '/owner/avatars/rn_a/retire', BOSS, { reason: REASON, confirm: 'RETIRE' });
    expect(((await res.json()) as Json).error).toEqual({ code: 'INVALID', message: 'End the live call first.' });
    expect(napster.deleteAgent).not.toHaveBeenCalled();
    expect((await q<Json>('SELECT status FROM avatar WHERE id = ?', 'rn_a'))[0]!.status).toBe('approved');
  });

  it('retire refuses a demo-library avatar', async () => {
    const w = await seedFamily('rl');
    await seedRows(env, {
      avatar: [
        avatar('rl_a', w.u, { status: 'approved', napster_agent_id: 'agent_rl' }),
        avatar('rl_b', w.u, { status: 'approved', napster_agent_id: 'agent_copy' }),
      ],
      demo_avatar: [
        { id: 'rl_d1', source_avatar_id: 'rl_a', napster_agent_id: null, parent_title: 'Mommy', added_at: 1, removed_at: null },
        { id: 'rl_d2', source_avatar_id: null, napster_agent_id: 'agent_copy', parent_title: 'Mommy', added_at: 1, removed_at: null },
      ],
    });
    napster.deleteAgent.mockClear();
    for (const id of ['rl_a', 'rl_b']) {
      const res = await call('POST', `/owner/avatars/${id}/retire`, BOSS, { reason: REASON, confirm: 'RETIRE' });
      expect(res.status).toBe(400);
      expect(await code(res)).toBe('INVALID');
      expect((await q<Json>('SELECT status FROM avatar WHERE id = ?', id))[0]!.status).toBe('approved');
    }
    expect(napster.deleteAgent).not.toHaveBeenCalled();
    // Once the library entry is removed, the avatar can be retired.
    await env.DB.prepare('UPDATE demo_avatar SET removed_at = 5 WHERE id = ?').bind('rl_d1').run();
    expect((await call('POST', '/owner/avatars/rl_a/retire', BOSS, { reason: REASON, confirm: 'RETIRE' })).status).toBe(200);
  });
});
