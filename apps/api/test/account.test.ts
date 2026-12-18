import { describe, it, expect, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { NapsterError } from '../src/napster/client';
import { testVerify, testFetchProfile, authAs, seedRows } from './helpers';

const NOW = Date.now();
const u = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `User ${id}`, email: `${id}@x`, created_at: NOW, ...extra });

function setup(
  over: { deleteSession?: (id: string) => Promise<void>; deleteAgent?: (id: string) => Promise<void>; clerkDeleteUser?: (id: string) => Promise<void> } = {},
) {
  const deleteSession = vi.fn(over.deleteSession ?? (async (_id: string) => {}));
  const deleteAuthUser = vi.fn(async (_id: string) => {});
  const napster = {
    deleteAgent: vi.fn(over.deleteAgent ?? (async (_id: string) => undefined)),
    deleteCompanion: vi.fn(async (_id: string) => undefined),
  };
  const clerk = {
    createUser: vi.fn(async () => ({ id: 'unused' })),
    revokeSessions: vi.fn(async (_id: string) => {}),
    deleteUser: vi.fn(over.clerkDeleteUser ?? (async (_id: string) => {})),
  };
  const app = createApp({
    verify: testVerify,
    fetchProfile: testFetchProfile,
    napsterDeleteSession: deleteSession,
    napster: napster as never,
    deleteAuthUser,
    clerkAdmin: clerk,
  });
  const e = env as Env;
  const del = (user: string, body: unknown = { confirm: 'DELETE' }) =>
    app.request('/api/me', { method: 'DELETE', headers: { ...authAs(user), 'content-type': 'application/json' }, body: JSON.stringify(body) }, e);
  const count = async (sql: string, ...b: unknown[]) => ((await e.DB.prepare(sql).bind(...b).first<{ n: number }>())?.n ?? 0);
  return { e, del, count, deleteSession, deleteAuthUser, napster, clerk, app };
}

/** A parent (alone or with a co-parent) with one child, an avatar, a plan, and one session with a flag and alerts. */
async function seedFamily(e: Env, p: string, opts: { coParent?: string } = {}) {
  await seedRows(e, {
    user: [u(p), ...(opts.coParent ? [u(opts.coParent)] : [])],
    family: [{ id: `${p}.fam`, created_at: NOW }],
    family_member: [
      { family_id: `${p}.fam`, user_id: p, role: 'parent' },
      ...(opts.coParent ? [{ family_id: `${p}.fam`, user_id: opts.coParent, role: 'parent' }] : []),
    ],
    child: [{ id: `${p}.kid`, family_id: `${p}.fam`, name: 'Mia', photo_key: `child/${p}.fam/kid.jpg`, timezone: 'UTC' }],
    avatar: [{ id: `${p}.av`, user_id: p, napster_companion_id: `${p}.comp`, napster_agent_id: `${p}.agent`, photo_key: `avatar/${p}/a.jpg`, status: 'approved' }],
    comfort_plan: [{ child_id: `${p}.kid`, avatar_id: `${p}.av`, parent_title: 'Mommy' }],
    comfort_session: [{ id: `${p}.s1`, napster_session_id: `${p}.ns1`, child_id: `${p}.kid`, avatar_id: `${p}.av`, caregiver_user_id: 't1', started_at: NOW }],
    session_flag: [{ id: `${p}.f1`, session_id: `${p}.s1`, source: 'model', category: 'hurt', severity: 'high', created_at: NOW }],
    alert: [
      { id: `${p}.a1`, user_id: p, kind: 'summary', ref_id: `${p}.s1`, title: 'Session', created_at: NOW },
      { id: `${p}.a2`, user_id: p, kind: 'flag', ref_id: `${p}.f1`, title: 'Flag', created_at: NOW },
    ],
  });
}

describe('DELETE /api/me (account deletion)', () => {
  it('a sole parent: erases the child, sessions, avatar (here and at Napster), family, user and sign-in account', async () => {
    const { e, del, count, deleteSession, deleteAuthUser, napster } = setup();
    await seedFamily(e, 'del1');
    const res = await del('del1');
    expect(res.status).toBe(200);

    expect(deleteSession).toHaveBeenCalledWith('del1.ns1');
    expect(napster.deleteAgent).toHaveBeenCalledWith('del1.agent');
    expect(napster.deleteCompanion).toHaveBeenCalledWith('del1.comp');
    expect(deleteAuthUser).toHaveBeenCalledWith('del1');
    for (const [table, col] of [
      ['child', 'id'], ['family', 'id'], ['avatar', 'id'], ['comfort_plan', 'child_id'], ['comfort_session', 'id'],
      ['session_flag', 'id'], ['alert', 'id'], ['user', 'id'], ['family_member', 'user_id'],
    ] as const) {
      expect(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} LIKE 'del1%'`), table).toBe(0);
    }
  });

  it("deleting the account deletes the avatar's raw video and voice files at once (Task 14)", async () => {
    const { e, del } = setup();
    await seedFamily(e, 'del9');
    const video = 'avatar-video/del9/AAAAAAAAAAAAAAAAAAAAA.mp4';
    const voice = 'avatar-voice/del9/BBBBBBBBBBBBBBBBBBBBB.m4a';
    await e.DB.prepare('UPDATE avatar SET source_video_key = ?, source_voice_key = ? WHERE id = ?').bind(video, voice, 'del9.av').run();
    for (const k of [video, voice, 'avatar/del9/a.jpg']) await e.MEDIA.put(k, new Uint8Array([1]));
    expect((await del('del9')).status).toBe(200);
    for (const k of [video, voice, 'avatar/del9/a.jpg']) expect(await e.MEDIA.get(k), k).toBeNull();
  });

  it('a shared family: the other parent keeps the child; the leaver goes, their sessions stay in the history', async () => {
    const { e, del, count, deleteSession } = setup();
    await seedFamily(e, 'del2', { coParent: 'del2b' });
    // The co-parent's own avatar and a session with it stay.
    await seedRows(e, {
      avatar: [{ id: 'del2b.av', user_id: 'del2b', status: 'approved' }],
      comfort_session: [{ id: 'del2b.s', child_id: 'del2.kid', avatar_id: 'del2b.av', caregiver_user_id: 't1', started_at: NOW }],
    });
    expect((await del('del2')).status).toBe(200);
    expect(await count(`SELECT COUNT(*) AS n FROM child WHERE id = 'del2.kid'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM family_member WHERE family_id = 'del2.fam'`)).toBe(1);
    // The family's call history keeps the leaver's calls (avatar tombstoned), with their flags; Napster keeps its copy.
    expect(await count(`SELECT COUNT(*) AS n FROM comfort_session WHERE id = 'del2.s1' AND avatar_id = 'deleted'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM session_flag WHERE id = 'del2.f1'`)).toBe(1);
    expect(deleteSession).not.toHaveBeenCalledWith('del2.ns1');
    expect(await count(`SELECT COUNT(*) AS n FROM comfort_session WHERE id = 'del2b.s' AND avatar_id = 'del2b.av'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM avatar WHERE id = 'del2b.av'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM user WHERE id = 'del2'`)).toBe(0);
  });

  it('the only admin of a daycare: the daycare goes, the families keep their children and sessions', async () => {
    const { e, del, count } = setup();
    await seedFamily(e, 'fam3');
    await seedRows(e, {
      user: [u('adm3'), u('tch3')],
      org: [{ id: 'org3', name: 'Acorns', timezone: 'UTC' }],
      org_member: [{ org_id: 'org3', user_id: 'adm3', role: 'admin' }, { org_id: 'org3', user_id: 'tch3', role: 'teacher' }],
      classroom: [{ id: 'room3', org_id: 'org3', name: 'Butterflies' }],
      classroom_child: [{ classroom_id: 'room3', child_id: 'fam3.kid' }],
      classroom_staff: [{ classroom_id: 'room3', user_id: 'tch3' }],
      connection: [{ id: 'con3', child_id: 'fam3.kid', kind: 'daycare', org_id: 'org3' }],
    });
    expect((await del('adm3')).status).toBe(200);
    expect(await count(`SELECT COUNT(*) AS n FROM org WHERE id = 'org3'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM org_member WHERE org_id = 'org3'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM classroom WHERE org_id = 'org3'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM connection WHERE id = 'con3'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM child WHERE id = 'fam3.kid'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM comfort_session WHERE id = 'fam3.s1'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM user WHERE id = 'tch3'`)).toBe(1);
  });

  it('a teacher: their sessions stay with the families, unattributed; their staff links go', async () => {
    const { e, del, count } = setup();
    await seedFamily(e, 'fam4');
    await seedRows(e, {
      user: [u('tch4')],
      org: [{ id: 'org4', name: 'Oaks', timezone: 'UTC' }],
      org_member: [{ org_id: 'org4', user_id: 'tch4', role: 'teacher' }],
      staff_pin: [{ user_id: 'tch4', org_id: 'org4', pin_hash: 'x' }],
      comfort_session: [{ id: 'fam4.s2', child_id: 'fam4.kid', avatar_id: 'fam4.av', caregiver_user_id: 'tch4', started_at: NOW }],
    });
    expect((await del('tch4')).status).toBe(200);
    expect(await count(`SELECT COUNT(*) AS n FROM org WHERE id = 'org4'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM org_member WHERE user_id = 'tch4'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM staff_pin WHERE user_id = 'tch4'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM comfort_session WHERE id = 'fam4.s2' AND caregiver_user_id = 'deleted'`)).toBe(1);
  });

  it('needs {"confirm":"DELETE"}', async () => {
    const { e, del, count, deleteAuthUser } = setup();
    await seedFamily(e, 'del5');
    expect((await del('del5', {})).status).toBe(400);
    expect(deleteAuthUser).not.toHaveBeenCalled();
    expect(await count(`SELECT COUNT(*) AS n FROM child WHERE id = 'del5.kid'`)).toBe(1);
  });

  it('the shared demo account cannot be deleted', async () => {
    const { e, del, deleteAuthUser } = setup();
    await seedRows(e, { user: [u('demo6', { is_demo: 1 })] });
    const res = await del('demo6');
    expect(res.status).toBe(403);
    expect(deleteAuthUser).not.toHaveBeenCalled();
  });

  it('a Napster failure deletes nothing locally and keeps the sign-in account, so it can be retried', async () => {
    const { e, del, count, deleteAuthUser } = setup({
      deleteSession: async () => {
        throw new NapsterError(500, 'Boom');
      },
    });
    await seedFamily(e, 'del7');
    expect((await del('del7')).status).toBeGreaterThanOrEqual(500);
    expect(deleteAuthUser).not.toHaveBeenCalled();
    expect(await count(`SELECT COUNT(*) AS n FROM child WHERE id = 'del7.kid'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM user WHERE id = 'del7'`)).toBe(1);
  });

  it('an avatar already gone at Napster (404) still lets the account be deleted', async () => {
    const { e, del, count } = setup({
      deleteAgent: async () => {
        throw new NapsterError(404, 'AgentNotFound');
      },
    });
    await seedFamily(e, 'del8');
    expect((await del('del8')).status).toBe(200);
    expect(await count(`SELECT COUNT(*) AS n FROM avatar WHERE id = 'del8.av'`)).toBe(0);
  });
});

/** What the family owns (spec: kids, About Mia, memories, stories, rules, nanny logins) plus billing and usage rows. */
async function seedFamilyOwned(e: Env, p: string) {
  const fam = `${p}.fam`;
  const kid = `${p}.kid`;
  await seedRows(e, {
    user: [u(`${p}.nanny`, { email: '' })],
    child_profile: [{ child_id: kid, loves: '["dinosaurs"]' }],
    child_memory: [{ id: `${p}.mem`, child_id: kid, text: 'Beach day', created_by: p, created_at: NOW }],
    child_story: [{ id: `${p}.story`, child_id: kid, title: 'Moon', body: 'Once upon a time', created_by: p, created_at: NOW }],
    child_rules: [{ child_id: kid, max_call_min: 10 }],
    nanny_login: [
      { user_id: `${p}.nanny`, family_id: fam, username: `${p}.nan`, username_lc: `${p}.nan`, password_hash: 'pbkdf2$x', created_by: p, created_at: NOW },
    ],
    connection: [{ id: `${p}.nconn`, child_id: kid, kind: 'home', caregiver_user_id: `${p}.nanny`, transcript_access: 0 }],
    push_token: [
      { token: `${p}.tok`, user_id: p, platform: 'android', updated_at: NOW },
      { token: `${p}.ntok`, user_id: `${p}.nanny`, platform: 'android', updated_at: NOW },
    ],
    family_subscription: [{ family_id: fam, status: 'active', is_trial: 0, updated_at: NOW }],
    minute_pack: [{ id: `${p}.pack`, family_id: fam, minutes: 60, purchased_at: NOW, store_txn_id: `${p}.txn` }],
    usage_entry: [{ session_id: `${p}.s1`, family_id: fam, seconds: 120, window_start: NOW, created_at: NOW, included_s: 12000 }],
  });
}

describe('DELETE /api/me: family-owned data (Task 20)', () => {
  it('one of two parents deletes: their avatar (Napster agent and companion, photo, source video and voice) and their comfort_plan rows go; child_profile, memories, stories, rules, nanny logins and the other parent\'s avatar stay', async () => {
    const { e, del, count, napster, clerk } = setup();
    await seedFamily(e, 'tw1', { coParent: 'tw1b' });
    await seedFamilyOwned(e, 'tw1');
    const video = 'avatar-video/tw1/AAAAAAAAAAAAAAAAAAAAA.mp4';
    const voice = 'avatar-voice/tw1/BBBBBBBBBBBBBBBBBBBBB.m4a';
    await e.DB.prepare('UPDATE avatar SET source_video_key = ?, source_voice_key = ? WHERE id = ?').bind(video, voice, 'tw1.av').run();
    for (const k of [video, voice, 'avatar/tw1/a.jpg', 'avatar/tw1b/b.jpg']) await e.MEDIA.put(k, new Uint8Array([1]));
    await seedRows(e, {
      avatar: [{ id: 'tw1b.av', user_id: 'tw1b', napster_agent_id: 'tw1b.agent', photo_key: 'avatar/tw1b/b.jpg', status: 'approved' }],
      comfort_plan: [{ child_id: 'tw1.kid', avatar_id: 'tw1b.av', parent_title: 'Daddy' }],
      push_token: [{ token: 'tw1b.tok', user_id: 'tw1b', platform: 'android', updated_at: NOW }],
    });

    expect((await del('tw1')).status).toBe(200);

    // The leaver's avatar, everywhere.
    expect(napster.deleteAgent).toHaveBeenCalledWith('tw1.agent');
    expect(napster.deleteCompanion).toHaveBeenCalledWith('tw1.comp');
    expect(napster.deleteAgent).not.toHaveBeenCalledWith('tw1b.agent');
    expect(await count(`SELECT COUNT(*) AS n FROM avatar WHERE id = 'tw1.av'`)).toBe(0);
    for (const k of [video, voice, 'avatar/tw1/a.jpg']) expect(await e.MEDIA.get(k), k).toBeNull();
    expect(await count(`SELECT COUNT(*) AS n FROM comfort_plan WHERE avatar_id = 'tw1.av'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM push_token WHERE user_id = 'tw1'`)).toBe(0);

    // Everything the family owns stays for the other parent.
    expect(await count(`SELECT COUNT(*) AS n FROM avatar WHERE id = 'tw1b.av'`)).toBe(1);
    expect(await e.MEDIA.get('avatar/tw1b/b.jpg')).not.toBeNull();
    expect(await count(`SELECT COUNT(*) AS n FROM comfort_plan WHERE avatar_id = 'tw1b.av'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM push_token WHERE user_id = 'tw1b'`)).toBe(1);
    for (const [table, where] of [
      ['child', `id = 'tw1.kid'`],
      ['child_profile', `child_id = 'tw1.kid'`],
      ['child_memory', `id = 'tw1.mem'`],
      ['child_story', `id = 'tw1.story'`],
      ['child_rules', `child_id = 'tw1.kid'`],
      ['nanny_login', `user_id = 'tw1.nanny'`],
      ['user', `id = 'tw1.nanny'`],
      ['connection', `id = 'tw1.nconn'`],
      ['push_token', `token = 'tw1.ntok'`],
      ['family_subscription', `family_id = 'tw1.fam'`],
      ['minute_pack', `id = 'tw1.pack'`],
      ['family', `id = 'tw1.fam'`],
    ] as const) {
      expect(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`), table).toBe(1);
    }
    expect(clerk.deleteUser).not.toHaveBeenCalled();
    expect(clerk.revokeSessions).not.toHaveBeenCalled();
  });

  it("the leaver's calls stay in the other parent's history list and detail, and their test calls go", async () => {
    const { e, del, count, deleteSession, app } = setup();
    await seedFamily(e, 'tw2', { coParent: 'tw2b' });
    await e.DB.prepare(`UPDATE comfort_session SET status = 'ended', ended_at = ?, summary = 'Calm call' WHERE id = 'tw2.s1'`).bind(NOW + 1).run();
    await seedRows(e, {
      comfort_session: [
        { id: 'tw2.test', napster_session_id: 'tw2.nstest', avatar_id: 'tw2.av', caregiver_user_id: 'tw2', started_at: NOW, kind: 'test', status: 'ended', ended_at: NOW + 1 },
      ],
    });
    expect((await del('tw2')).status).toBe(200);

    expect(await count(`SELECT COUNT(*) AS n FROM comfort_session WHERE id = 'tw2.test'`)).toBe(0);
    expect(deleteSession).toHaveBeenCalledWith('tw2.nstest');

    const list = await app.request('/api/sessions?childId=tw2.kid', { headers: authAs('tw2b') }, e);
    expect(list.status).toBe(200);
    const body = (await list.json()) as { items: { id: string; parentTitle: string; summary: string | null }[] };
    expect(body.items.map((i) => i.id)).toEqual(['tw2.s1']);
    // The avatar is gone: the title is blank so the app says "Comfort call", never "Missing Mom" (final review M1).
    expect(body.items[0]!.parentTitle).toBe('');
    const detail = await app.request('/api/sessions/tw2.s1', { headers: authAs('tw2b') }, e);
    expect(detail.status).toBe(200);
    expect(((await detail.json()) as { summary: string }).summary).toBe('Calm call');
  });

  it("last parent deletes: memories, stories, rules, nanny_login rows, the nannies' Clerk users (deleteUser called) and push tokens go", async () => {
    const { e, del, count, clerk, deleteAuthUser } = setup();
    await seedFamily(e, 'lp1');
    await seedFamilyOwned(e, 'lp1');
    // A nanny removed earlier keeps a tombstoned login row; it goes with the family too.
    await seedRows(e, {
      user: [u('lp1.old', { email: '' })],
      nanny_login: [
        { user_id: 'lp1.old', family_id: 'lp1.fam', username: 'lp1.old', username_lc: '!removed:lp1.old', password_hash: '!removed', created_by: 'lp1', created_at: NOW },
      ],
    });
    const upKey = 'avatar-video/lp1/CCCCCCCCCCCCCCCCCCCCC.mp4';
    await e.MEDIA.put(upKey, new Uint8Array([1]));
    await seedRows(e, { upload: [{ id: 'lp1.up', user_id: 'lp1', key: upKey, r2_upload_id: null, purpose: 'avatar-video', created_at: NOW, completed_at: NOW }] });

    expect((await del('lp1')).status).toBe(200);

    expect(clerk.revokeSessions).toHaveBeenCalledWith('lp1.nanny');
    expect(clerk.deleteUser).toHaveBeenCalledWith('lp1.nanny');
    expect(clerk.deleteUser).toHaveBeenCalledWith('lp1.old');
    expect(deleteAuthUser).toHaveBeenCalledWith('lp1');
    for (const [table, where] of [
      ['child', `id = 'lp1.kid'`],
      ['child_profile', `child_id = 'lp1.kid'`],
      ['child_memory', `child_id = 'lp1.kid'`],
      ['child_story', `child_id = 'lp1.kid'`],
      ['child_rules', `child_id = 'lp1.kid'`],
      ['nanny_login', `family_id = 'lp1.fam'`],
      ['user', `id IN ('lp1', 'lp1.nanny', 'lp1.old')`],
      ['connection', `caregiver_user_id = 'lp1.nanny'`],
      ['push_token', `user_id IN ('lp1', 'lp1.nanny')`],
      ['family_subscription', `family_id = 'lp1.fam'`],
      ['minute_pack', `family_id = 'lp1.fam'`],
      ['upload', `user_id = 'lp1'`],
      ['family', `id = 'lp1.fam'`],
    ] as const) {
      expect(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`), table).toBe(0);
    }
    expect(await e.MEDIA.get(upKey)).toBeNull();
  });

  it("a nanny's Clerk user failing to delete doesn't stop the parent's account deletion", async () => {
    const { e, del, count, deleteAuthUser } = setup({
      clerkDeleteUser: async () => {
        throw new Error('Clerk down');
      },
    });
    await seedFamily(e, 'lp2');
    await seedFamilyOwned(e, 'lp2');
    expect((await del('lp2')).status).toBe(200);
    expect(deleteAuthUser).toHaveBeenCalledWith('lp2');
    expect(await count(`SELECT COUNT(*) AS n FROM nanny_login WHERE user_id = 'lp2.nanny'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM user WHERE id = 'lp2.nanny'`)).toBe(0);
  });

  it('a nanny who also belongs to another family keeps her Clerk user', async () => {
    const { e, del, count, clerk } = setup();
    await seedFamily(e, 'nf1');
    await seedFamilyOwned(e, 'nf1');
    // Another family's parent invited her with a home_caregiver code too.
    await seedFamily(e, 'nf2');
    await seedRows(e, { connection: [{ id: 'nf2.nconn', child_id: 'nf2.kid', kind: 'home', caregiver_user_id: 'nf1.nanny', transcript_access: 0 }] });

    expect((await del('nf1')).status).toBe(200);

    expect(clerk.deleteUser).not.toHaveBeenCalledWith('nf1.nanny');
    expect(clerk.revokeSessions).not.toHaveBeenCalledWith('nf1.nanny');
    expect(await count(`SELECT COUNT(*) AS n FROM user WHERE id = 'nf1.nanny'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM push_token WHERE user_id = 'nf1.nanny'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM connection WHERE id = 'nf2.nconn'`)).toBe(1);
    // Only this family's part of her goes.
    expect(await count(`SELECT COUNT(*) AS n FROM nanny_login WHERE user_id = 'nf1.nanny'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM connection WHERE id = 'nf1.nconn'`)).toBe(0);
  });

  it('usage_entry rows survive account deletion', async () => {
    const { e, del, count } = setup();
    await seedFamily(e, 'ue1');
    await seedFamilyOwned(e, 'ue1');
    await seedFamily(e, 'ue2', { coParent: 'ue2b' });
    await seedFamilyOwned(e, 'ue2');
    expect((await del('ue1')).status).toBe(200);
    expect((await del('ue2')).status).toBe(200);
    expect(await count(`SELECT COUNT(*) AS n FROM usage_entry WHERE session_id IN ('ue1.s1', 'ue2.s1')`)).toBe(2);
  });

  it('a nanny deleting her own account removes her nanny_login and connections', async () => {
    const { e, del, count, deleteAuthUser } = setup();
    await seedFamily(e, 'nd1');
    await seedFamilyOwned(e, 'nd1');
    expect((await del('nd1.nanny')).status).toBe(200);
    expect(deleteAuthUser).toHaveBeenCalledWith('nd1.nanny');
    expect(await count(`SELECT COUNT(*) AS n FROM nanny_login WHERE user_id = 'nd1.nanny'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM connection WHERE caregiver_user_id = 'nd1.nanny'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM push_token WHERE user_id = 'nd1.nanny'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM user WHERE id = 'nd1.nanny'`)).toBe(0);
    // The family is untouched.
    expect(await count(`SELECT COUNT(*) AS n FROM child WHERE id = 'nd1.kid'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM child_memory WHERE id = 'nd1.mem'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM family_member WHERE user_id = 'nd1'`)).toBe(1);
  });
});
