import { describe, it, expect, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { NapsterError } from '../src/napster/client';
import { testVerify, testFetchProfile, authAs, seedRows } from './helpers';

const NOW = Date.now();
const u = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `User ${id}`, email: `${id}@x`, created_at: NOW, ...extra });

function setup(over: { deleteSession?: (id: string) => Promise<void>; deleteAgent?: (id: string) => Promise<void> } = {}) {
  const deleteSession = vi.fn(over.deleteSession ?? (async (_id: string) => {}));
  const deleteAuthUser = vi.fn(async (_id: string) => {});
  const napster = {
    deleteAgent: vi.fn(over.deleteAgent ?? (async (_id: string) => undefined)),
    deleteCompanion: vi.fn(async (_id: string) => undefined),
  };
  const app = createApp({ verify: testVerify, fetchProfile: testFetchProfile, napsterDeleteSession: deleteSession, napster: napster as never, deleteAuthUser });
  const e = env as Env;
  const del = (user: string, body: unknown = { confirm: 'DELETE' }) =>
    app.request('/api/me', { method: 'DELETE', headers: { ...authAs(user), 'content-type': 'application/json' }, body: JSON.stringify(body) }, e);
  const count = async (sql: string, ...b: unknown[]) => ((await e.DB.prepare(sql).bind(...b).first<{ n: number }>())?.n ?? 0);
  return { e, del, count, deleteSession, deleteAuthUser, napster };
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

  it('a shared family: the other parent keeps the child; only the leaver, their avatar and its sessions go', async () => {
    const { e, del, count } = setup();
    await seedFamily(e, 'del2', { coParent: 'del2b' });
    // The co-parent's own avatar and a session with it stay.
    await seedRows(e, {
      avatar: [{ id: 'del2b.av', user_id: 'del2b', status: 'approved' }],
      comfort_session: [{ id: 'del2b.s', child_id: 'del2.kid', avatar_id: 'del2b.av', caregiver_user_id: 't1', started_at: NOW }],
    });
    expect((await del('del2')).status).toBe(200);
    expect(await count(`SELECT COUNT(*) AS n FROM child WHERE id = 'del2.kid'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM family_member WHERE family_id = 'del2.fam'`)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM comfort_session WHERE id = 'del2.s1'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM comfort_session WHERE id = 'del2b.s'`)).toBe(1);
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
