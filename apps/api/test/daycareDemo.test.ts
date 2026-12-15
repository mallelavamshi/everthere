import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { createOwnerApp } from '../src/owner/app';
import { assertCanCall, allowance, usageView } from '../src/services/billing';
import { createDaycareDemo, demoWindow } from '../src/services/daycareDemo';
import { buildFamilyExport } from '../src/services/exports';
import { finalizeSession } from '../src/services/finalize';
import { linkChildToDaycare } from '../src/routes/invites';
import { eraseAccount } from '../src/services/erase';
import { familyStates } from '../src/services/metrics';
import { evaluateReferral } from '../src/services/referrals';
import type { Env } from '../src/env';
import { seedRows } from './helpers';
import { fakeMeta, fakeNapster, spent } from './finalizeWorld';

const NOW = Date.UTC(2026, 5, 10, 12);
const DAY = 86_400_000;
const BOSS = 'boss@x.com';
const SAM = 'sam@x.com';
const prod: Env = { ...env, DEMO_ENABLED: '0', OWNER_EMAILS: BOSS };
type Json = Record<string, any>;

const ownerApp = createOwnerApp({ verify: async (t) => ({ email: t }), email: { send: async () => {} }, push: (async () => {}) as never });
const call = (method: string, path: string, who: string, body?: unknown) =>
  ownerApp.request(
    path,
    { method, headers: { 'Cf-Access-Jwt-Assertion': who, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) },
    prod,
  );
const json = async (res: Response) => (await res.json()) as Json;
const code = async (res: Response) => (await json(res)).error?.code;
const q = <T = Json>(sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b).all<T>().then((r) => r.results);
const REASON = 'Demo set up for the daycare';

await seedRows(env, { owner_staff: [{ email: SAM, role: 'support', added_by: BOSS, added_at: 1 }] });

let n = 0;
/** An approved daycare (approved_at set) with one classroom. */
async function org(p: string, o: Record<string, unknown> = {}) {
  await seedRows(env, {
    org: [{ id: `${p}_o`, name: `Daycare ${p}`, timezone: 'America/Chicago', status: 'approved', approved_at: NOW - 40 * DAY, ...o }],
    classroom: [{ id: `${p}_cl`, org_id: `${p}_o`, name: 'Sunflowers' }],
  });
  return `${p}_o`;
}
/** A library entry (a live demo_avatar) for a fake Napster agent. */
async function library(agent: string, o: Record<string, unknown> = {}) {
  await seedRows(env, {
    demo_avatar: [{ id: `lib_${agent}`, napster_agent_id: agent, napster_companion_id: `${agent}_comp`, photo_key: `photo/${agent}`, parent_title: 'Mommy', added_at: 1000 + n++, ...o }],
  });
  return `lib_${agent}`;
}
const clearLibrary = () => env.DB.prepare('UPDATE demo_avatar SET removed_at = 1 WHERE removed_at IS NULL').run();
const demoFamilyOf = (orgId: string) => q<{ id: string }>(`SELECT id FROM family WHERE kind = 'daycare_demo' AND org_id = ?`, orgId).then((r) => r[0]?.id);
/** A finished child call of `secs` seconds by the demo family's child, started `at`. */
const demoCall = async (orgId: string, secs: number, at: number, extra: Record<string, unknown> = {}) => {
  const id = `dc${n++}`;
  await seedRows(env, {
    comfort_session: [{ id, child_id: `demo-child-${orgId}`, avatar_id: `demo-avatar-${orgId}`, caregiver_user_id: 'x', org_id: orgId, started_at: at, duration_s: secs, status: 'closed', kind: 'child', ...extra }],
  });
  return id;
};
const errCode = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p;
  } catch (e) {
    return (await ((e as { getResponse(): Response }).getResponse().json() as Promise<Json>)).error?.code;
  }
  return undefined;
};

describe('daycare demo', () => {
  it('approval creates one demo family with a library avatar', async () => {
    await clearLibrary();
    await library('ag_a1');
    await seedRows(env, {
      user: [{ id: 'ap1_adm', name: 'Ada', email: 'ap1@x', created_at: 1 }],
      org: [{ id: 'ap1_o', name: 'Little Oaks', timezone: 'America/Chicago', status: 'pending' }],
      org_member: [{ org_id: 'ap1_o', user_id: 'ap1_adm', role: 'admin' }],
      classroom: [{ id: 'ap1_cl', org_id: 'ap1_o', name: 'Sunflowers' }],
    });
    const res = await call('POST', '/owner/daycares/ap1_o/approve', BOSS, { reason: 'Licence checked' });
    expect(res.status).toBe(200);

    const fam = (await demoFamilyOf('ap1_o'))!;
    expect(fam).toBeTruthy();
    expect(await q('SELECT id, name, email, is_demo FROM user WHERE id = ?', 'demo-parent-ap1_o')).toEqual([
      { id: 'demo-parent-ap1_o', name: 'Demo parent', email: 'demo-parent+ap1_o@everthere.invalid', is_demo: 0 },
    ]);
    expect(await q('SELECT user_id, role FROM family_member WHERE family_id = ?', fam)).toEqual([{ user_id: 'demo-parent-ap1_o', role: 'parent' }]);
    expect(await q('SELECT id, name, timezone FROM child WHERE family_id = ?', fam)).toEqual([{ id: 'demo-child-ap1_o', name: 'Demo child', timezone: 'America/Chicago' }]);
    expect(await q('SELECT kind, org_id FROM connection WHERE child_id = ?', 'demo-child-ap1_o')).toEqual([{ kind: 'daycare', org_id: 'ap1_o' }]);
    expect(await q('SELECT classroom_id FROM classroom_child WHERE child_id = ?', 'demo-child-ap1_o')).toEqual([{ classroom_id: 'ap1_cl' }]);
    expect(await q('SELECT user_id, status, napster_agent_id, napster_companion_id, photo_key, parent_title, is_synthetic FROM avatar WHERE user_id = ?', 'demo-parent-ap1_o')).toEqual([
      { user_id: 'demo-parent-ap1_o', status: 'approved', napster_agent_id: 'ag_a1', napster_companion_id: 'ag_a1_comp', photo_key: 'photo/ag_a1', parent_title: 'Mommy', is_synthetic: 1 },
    ]);
    expect(await q('SELECT child_id, avatar_id, parent_title FROM comfort_plan WHERE child_id = ?', 'demo-child-ap1_o')).toEqual([
      { child_id: 'demo-child-ap1_o', avatar_id: 'demo-avatar-ap1_o', parent_title: 'Mommy' },
    ]);

    const detail = await json(await call('GET', '/owner/daycares/ap1_o', SAM));
    expect(detail.demo).toMatchObject({ familyId: fam, hasAvatar: true, enabled: true, minutesUsed: 0, minutesIncluded: 200 });
  });

  it('a daycare the owner creates gets its demo on creation', async () => {
    await clearLibrary();
    await library('ag_oc1');
    const res = await call('POST', '/owner/daycares', BOSS, {
      name: 'Owner Made', address: '1 Oak St', timezone: 'America/Denver', licenceNumber: 'L-9', state: 'CO', phone: '555-0101',
      directorName: 'Dee Director', directorEmail: 'dee@school.test', reason: REASON,
    });
    expect([200, 201]).toContain(res.status); // 200: the invite email isn't set up in tests
    const { id } = await json(res);
    expect(await demoFamilyOf(id)).toBeTruthy();
    expect(await q('SELECT timezone FROM child WHERE id = ?', `demo-child-${id}`)).toEqual([{ timezone: 'America/Denver' }]);
    expect(await q('SELECT status FROM avatar WHERE id = ?', `demo-avatar-${id}`)).toEqual([{ status: 'approved' }]);
  });

  it('picks the library avatar the fewest daycares use, oldest first on a tie', async () => {
    await clearLibrary();
    await library('ag_b1', { added_at: 10 });
    await library('ag_b2', { added_at: 20 });
    const a = await org('lu1');
    const b = await org('lu2');
    const c = await org('lu3');
    const agentOf = async (o: string) => (await q<{ a: string }>('SELECT napster_agent_id AS a FROM avatar WHERE id = ?', `demo-avatar-${o}`))[0]!.a;
    expect((await createDaycareDemo(prod, a, NOW))!.avatarId).toBe('demo-avatar-lu1_o');
    expect(await agentOf(a)).toBe('ag_b1'); // tie: the oldest
    await createDaycareDemo(prod, b, NOW);
    expect(await agentOf(b)).toBe('ag_b2'); // ag_b1 is already used once
    await createDaycareDemo(prod, c, NOW);
    expect(await agentOf(c)).toBe('ag_b1');
  });

  it('approving twice does not duplicate', async () => {
    await clearLibrary();
    await library('ag_c1');
    const o = await org('tw1');
    const first = await createDaycareDemo(prod, o, NOW);
    const second = await createDaycareDemo(prod, o, NOW + 1000);
    expect(second).toEqual(first);
    expect(await q('SELECT COUNT(*) AS n FROM family WHERE org_id = ?', o)).toEqual([{ n: 1 }]);
    expect(await q('SELECT COUNT(*) AS n FROM avatar WHERE user_id = ?', `demo-parent-${o}`)).toEqual([{ n: 1 }]);
    expect(await q('SELECT COUNT(*) AS n FROM connection WHERE child_id = ?', `demo-child-${o}`)).toEqual([{ n: 1 }]);
    expect(await q('SELECT COUNT(*) AS n FROM classroom_child WHERE child_id = ?', `demo-child-${o}`)).toEqual([{ n: 1 }]);
    // Racing calls leave one set as well.
    const o2 = await org('tw2');
    await Promise.all([createDaycareDemo(prod, o2, NOW), createDaycareDemo(prod, o2, NOW)]);
    expect(await q('SELECT COUNT(*) AS n FROM family WHERE org_id = ?', o2)).toEqual([{ n: 1 }]);
  });

  it('no demo on the hackathon stack, and none when the daycare switched it off', async () => {
    await clearLibrary();
    await library('ag_d1');
    const o = await org('hk1');
    expect(await createDaycareDemo({ ...env, DEMO_ENABLED: '1' } as Env, o, NOW)).toBeNull();
    expect(await createDaycareDemo({ ...env, DEMO_ENABLED: undefined } as Env, o, NOW)).toBeNull();
    const off = await org('hk2', { demo_enabled: 0 });
    expect(await createDaycareDemo(prod, off, NOW)).toBeNull();
    expect(await q('SELECT COUNT(*) AS n FROM family WHERE org_id IN (?, ?)', o, off)).toEqual([{ n: 0 }]);
  });

  it('empty library creates a demo with no avatar, which the console flags and a later library fills', async () => {
    await clearLibrary();
    const o = await org('em1');
    const made = await createDaycareDemo(prod, o, NOW);
    expect(made).toMatchObject({ avatarId: null });
    expect(await q('SELECT COUNT(*) AS n FROM avatar WHERE user_id = ?', `demo-parent-${o}`)).toEqual([{ n: 0 }]);
    expect((await json(await call('GET', `/owner/daycares/${o}`, SAM))).demo).toMatchObject({ hasAvatar: false, enabled: true });
    await library('ag_e1');
    expect(await createDaycareDemo(prod, o, NOW)).toMatchObject({ avatarId: `demo-avatar-${o}` });
    expect((await json(await call('GET', `/owner/daycares/${o}`, SAM))).demo.hasAvatar).toBe(true);
  });

  it('demo calls stop at 200 minutes and a top-up adds minutes for this window only', async () => {
    await clearLibrary();
    await library('ag_f1');
    const T = Date.now(); // the top-up route reads the real clock
    const approvedAt = T - 40 * DAY;
    const o = await org('mn1', { approved_at: approvedAt });
    const made = (await createDaycareDemo(prod, o, T))!;
    const w = demoWindow(approvedAt, T);

    // Billing is off here: the demo allowance still applies.
    await assertCanCall(prod, made.familyId, T);
    await demoCall(o, 199 * 60, w.start + 1000);
    await assertCanCall(prod, made.familyId, T);
    await demoCall(o, 60, w.start + 2000);
    expect(await errCode(assertCanCall(prod, made.familyId, T))).toBe('DEMO_MINUTES_USED');
    const err = await assertCanCall(prod, made.familyId, T).catch((e) => e.getResponse().json());
    expect((await err).error.message).toBe('Demo minutes are used up for this month.');
    expect(await allowance(prod, made.familyId, T)).toMatchObject({ includedSeconds: 12000, usedSeconds: 12000, windowStart: w.start, windowEnd: w.end });
    expect(await usageView(prod, made.familyId, T)).toMatchObject({ includedSeconds: 12000, usedSeconds: 12000 });

    // Failed starts never count; neither does a call in the previous window.
    await demoCall(o, 999, w.start + 3000, { status: 'failed' });
    await demoCall(o, 999, w.start - DAY);
    expect((await allowance(prod, made.familyId, T)).usedSeconds).toBe(12000);

    // Top-up: owner only, 1..1000 minutes, adds in the same window.
    const url = `/owner/daycares/${o}/demo-topup`;
    expect((await call('POST', url, SAM, { minutes: 10, reason: REASON })).status).toBe(403);
    expect(await code(await call('POST', url, BOSS, { minutes: 0, reason: REASON }))).toBe('INVALID');
    expect(await code(await call('POST', url, BOSS, { minutes: 1001, reason: REASON }))).toBe('INVALID');
    expect(await code(await call('POST', url, BOSS, { minutes: 10, reason: 'no' }))).toBe('INVALID');
    expect((await call('POST', url, BOSS, { minutes: 10, reason: REASON })).status).toBe(200);
    expect((await call('POST', url, BOSS, { minutes: 5, reason: REASON })).status).toBe(200);
    expect(await q('SELECT demo_topup_seconds, demo_topup_window_start FROM org WHERE id = ?', o)).toEqual([{ demo_topup_seconds: 900, demo_topup_window_start: w.start }]);
    expect(await q('SELECT action, target_id, details_json FROM audit_log WHERE action = ? AND target_id = ? ORDER BY at, rowid', 'daycare.demo_topup', o)).toEqual([
      { action: 'daycare.demo_topup', target_id: o, details_json: JSON.stringify({ minutes: 10, windowStart: w.start }) },
      { action: 'daycare.demo_topup', target_id: o, details_json: JSON.stringify({ minutes: 5, windowStart: w.start }) },
    ]);
    expect((await allowance(prod, made.familyId, T)).includedSeconds).toBe(12900);
    await assertCanCall(prod, made.familyId, T);

    // The next window: minutes refill and the old top-up is gone.
    const later = w.end + 1000;
    expect(await allowance(prod, made.familyId, later)).toMatchObject({ includedSeconds: 12000, usedSeconds: 0 });
    await assertCanCall(prod, made.familyId, later);

    // A top-up made in a new window replaces a leftover one from an earlier window.
    const o2 = await org('mn2', { approved_at: approvedAt, demo_topup_seconds: 900, demo_topup_window_start: demoWindow(approvedAt, w.start - DAY).start });
    await call('POST', `/owner/daycares/${o2}/demo-topup`, BOSS, { minutes: 20, reason: REASON });
    expect(await q('SELECT demo_topup_seconds, demo_topup_window_start FROM org WHERE id = ?', o2)).toEqual([{ demo_topup_seconds: 1200, demo_topup_window_start: w.start }]);
  });

  it('a monthly override and a switched-off demo', async () => {
    await clearLibrary();
    await library('ag_g1');
    const o = await org('ov1', { demo_minutes_monthly: 50 });
    const made = (await createDaycareDemo(prod, o, NOW))!;
    expect((await allowance(prod, made.familyId, NOW)).includedSeconds).toBe(3000);
    await env.DB.prepare('UPDATE org SET demo_enabled = 0 WHERE id = ?').bind(o).run();
    const res = await assertCanCall(prod, made.familyId, NOW).catch((e) => e.getResponse().json());
    expect((await res).error).toEqual({ code: 'DEMO_MINUTES_USED', message: 'The demo is switched off.' });
    expect((await allowance(prod, made.familyId, NOW)).includedSeconds).toBe(0);
  });

  it('demo window anchored on the 31st', async () => {
    const jan31 = Date.UTC(2026, 0, 31, 10);
    expect(demoWindow(jan31, Date.UTC(2026, 1, 28, 11))).toEqual({ start: Date.UTC(2026, 1, 28, 10), end: Date.UTC(2026, 2, 31, 10) });
    expect(demoWindow(jan31, Date.UTC(2026, 2, 5))).toEqual({ start: Date.UTC(2026, 1, 28, 10), end: Date.UTC(2026, 2, 31, 10) });
    expect(demoWindow(jan31, Date.UTC(2026, 3, 1))).toEqual({ start: Date.UTC(2026, 2, 31, 10), end: Date.UTC(2026, 3, 30, 10) });
    expect(demoWindow(jan31, Date.UTC(2026, 0, 31, 10))).toEqual({ start: jan31, end: Date.UTC(2026, 1, 28, 10) });
  });

  it('demo spend counts toward the credit guard, and demo calls never count as family minutes or commission', async () => {
    await clearLibrary();
    await library('ag_h1');
    const o = await org('cg1');
    const made = (await createDaycareDemo(prod, o, NOW))!;
    const sid = await demoCall(o, 0, Date.now() - 5 * 60_000, { status: 'started', duration_s: null, napster_session_id: 'cg1_conn', ended_at: null });
    const before = await spent();
    await finalizeSession(prod, sid, { napster: fakeNapster({ cost: 1.25 }), meta: fakeMeta() });
    expect(await spent()).toBeCloseTo(before + 1.25, 6);
    await env.DB.prepare('UPDATE credit_guard SET spent_usd = ? WHERE id = 1').bind(before).run();
    // ... its minutes came from the call itself, not from a usage ledger entry.
    expect(await q('SELECT COUNT(*) AS n FROM usage_entry WHERE family_id = ?', made.familyId)).toEqual([{ n: 0 }]);
    expect((await allowance(prod, made.familyId, Date.now())).usedSeconds).toBeGreaterThan(0);
    // Business numbers and referrals leave the demo family out.
    expect((await familyStates(prod, Date.now())).map((f) => f.id)).not.toContain(made.familyId);
    await seedRows(env, { daycare_referral: [{ family_id: made.familyId, org_id: o, invite_id: null, joined_at: 1, eligible: 1, status: 'waiting' }] });
    await evaluateReferral(prod, made.familyId, Date.now());
    expect(await q('SELECT status FROM daycare_referral WHERE family_id = ?', made.familyId)).toEqual([{ status: 'waiting' }]);
  });

  it('demo child cannot be exported, invited or linked', async () => {
    await clearLibrary();
    await library('ag_i1');
    const o = await org('ex1');
    const made = (await createDaycareDemo(prod, o, NOW))!;
    expect(await errCode(buildFamilyExport(prod, made.familyId, NOW))).toBe('INVALID');
    await seedRows(env, { user: [{ id: 'ex1_p', name: 'P', email: 'ex1p@x', created_at: 1 }] });
    // linkChildToDaycare with the demo child (or a parent who is somehow its parent).
    await seedRows(env, { family_member: [{ family_id: made.familyId, user_id: 'ex1_p', role: 'parent' }] });
    expect(
      await errCode(linkChildToDaycare(prod, { userId: 'ex1_p', orgId: o, classroomId: 'ex1_cl', childName: 'Demo child', existingChildId: made.childId, timezone: 'UTC', now: NOW })),
    ).toBe('INVALID');
    // The owner export route refuses it too.
    const o2 = await org('ex2');
    const made2 = (await createDaycareDemo(prod, o2, NOW))!;
    const res = await call('POST', `/owner/families/${made2.familyId}/export`, BOSS, { reason: REASON, confirm: `demo-parent+${o2}@everthere.invalid` });
    expect(await code(res)).toBe('INVALID');
  });

  it('erasing a demo parent never deletes the shared Napster agent', async () => {
    await clearLibrary();
    await library('ag_j1');
    const o = await org('er1');
    const o2 = await org('er2');
    await createDaycareDemo(prod, o, NOW);
    await createDaycareDemo(prod, o2, NOW);
    await clearLibrary(); // the entry is removed: the other daycare still uses the agent
    const deleted: string[] = [];
    await eraseAccount(prod, `demo-parent-${o}`, {
      deleteRemoteSession: async () => {},
      avatarNapster: { deleteAgent: async (id: string) => void deleted.push(id), deleteCompanion: async (id: string) => void deleted.push(id) },
      deleteAuthUser: async () => {},
      clerkAdmin: { revokeSessions: async () => {}, deleteUser: async () => {} },
    });
    expect(deleted).toEqual([]);
  });
});

describe('owner demo-avatar library', () => {
  const avatar = (id: string, o: Record<string, unknown> = {}) =>
    seedRows(env, {
      user: [{ id: `${id}_u`, name: 'Pat', email: `${id}@x`, created_at: 1 }],
      avatar: [{ id, user_id: `${id}_u`, status: 'approved', napster_agent_id: `${id}_ag`, napster_companion_id: `${id}_co`, photo_key: `photo/${id}`, parent_title: 'Grandma', created_at: 1, ...o }],
    });

  it('adds an approved avatar once, lists it with its use count, and removes it', async () => {
    await clearLibrary();
    await avatar('lb1');
    await avatar('lb2', { status: 'creating' });
    const post = (b: unknown, who = BOSS) => call('POST', '/owner/demo-avatars', who, b);
    expect((await post({ avatarId: 'lb1', reason: REASON }, SAM)).status).toBe(403);
    expect(await code(await post({ avatarId: 'lb2', reason: REASON }))).toBe('INVALID');
    expect(await code(await post({ avatarId: 'nope', reason: REASON }))).toBe('NOT_FOUND');
    const ok = await post({ avatarId: 'lb1', reason: REASON });
    expect(ok.status).toBe(201);
    const { id } = await json(ok);
    expect(await q('SELECT source_avatar_id, napster_agent_id, napster_companion_id, photo_key, parent_title, removed_at FROM demo_avatar WHERE id = ?', id)).toEqual([
      { source_avatar_id: 'lb1', napster_agent_id: 'lb1_ag', napster_companion_id: 'lb1_co', photo_key: 'photo/lb1', parent_title: 'Grandma', removed_at: null },
    ]);
    const dup = await post({ avatarId: 'lb1', reason: REASON });
    expect(dup.status).toBe(400);
    expect((await json(dup)).error.message).toBe('That avatar is already in the demo library.');
    expect(await q('SELECT COUNT(*) AS n FROM audit_log WHERE action = ? AND target_id = ?', 'demo_avatar.add', id)).toEqual([{ n: 1 }]);

    // A daycare picks it up; the list counts daycares.
    const o = await org('lb_o');
    await createDaycareDemo(prod, o, NOW);
    for (const who of [BOSS, SAM]) {
      const list = await json(await call('GET', '/owner/demo-avatars', who));
      expect(list.avatars).toEqual([{ id, parentTitle: 'Grandma', photoUrl: expect.stringContaining('http'), addedAt: expect.any(Number), usedBy: 1 }]);
    }

    // The source avatar can't be retired while it is in the library.
    const retire = await call('POST', '/owner/avatars/lb1/retire', BOSS, { reason: REASON, confirm: 'RETIRE' });
    expect(retire.status).toBe(400);
    expect((await json(retire)).error.message).toBe('This avatar is used as a demo avatar. Remove it from the demo library first.');

    expect((await call('DELETE', `/owner/demo-avatars/${id}`, SAM, { reason: REASON })).status).toBe(403);
    expect((await call('DELETE', `/owner/demo-avatars/${id}`, BOSS, { reason: REASON })).status).toBe(200);
    expect(await q('SELECT removed_at FROM demo_avatar WHERE id = ?', id)).toEqual([{ removed_at: expect.any(Number) }]);
    expect((await json(await call('GET', '/owner/demo-avatars', BOSS))).avatars).toEqual([]);
    // The daycare keeps its copy; a second delete is refused.
    expect(await q('SELECT napster_agent_id FROM avatar WHERE id = ?', `demo-avatar-${o}`)).toEqual([{ napster_agent_id: 'lb1_ag' }]);
    expect(await code(await call('DELETE', `/owner/demo-avatars/${id}`, BOSS, { reason: REASON }))).toBe('NOT_FOUND');
  });
});
