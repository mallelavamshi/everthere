import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:workers';
import type { HTTPException } from 'hono/http-exception';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { assertCallAllowed, isSuspended, type CallGateInput } from '../src/services/gates';
import type { ClerkAdmin } from "../src/auth/clerkAdmin";
import { testVerify, testFetchProfile, authAs, seedRows } from './helpers';

const NOW = 1_800_000_000_000; // a fixed UTC moment, mid-day
const DAY_START = Math.floor(NOW / 86_400_000) * 86_400_000;
let seq = 0;

const napster = {
  createConnection: vi.fn(async () => ({ token: 'tok', connectionId: 'conn' })),
  deleteConnection: vi.fn(async () => undefined),
};
let nannySeq = 0;
const clerk = {
  createUser: vi.fn(async () => ({ id: `gate_nanny_${++nannySeq}` })),
  revokeSessions: vi.fn(async () => {}),
  deleteUser: vi.fn(async () => {}),
} satisfies ClerkAdmin;
const signInToken = vi.fn(async (_e: unknown, userId: string) => `ticket:${userId}`);
const app = createApp({ verify: testVerify, fetchProfile: testFetchProfile, napster: napster as never, clerkAdmin: clerk, signInToken });
const request = (path: string, init?: RequestInit) => app.request(path, init, env as Env);
const send = (method: string, path: string, user: string | null, body?: unknown, headers: Record<string, string> = {}) =>
  request(path, {
    method,
    headers: { ...(user ? authAs(user) : {}), 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const errOf = async (res: Response) => ((await res.json()) as { error?: { code: string; message: string } }).error;

/** A family with a parent, a child, an approved avatar, and no daycare. */
async function world() {
  const p = `g${++seq}`;
  await seedRows(env, {
    user: [{ id: `${p}_u`, name: 'Pat Doe', email: `${p}@x`, created_at: 1 }],
    family: [{ id: `${p}_f`, created_at: 1 }],
    family_member: [{ family_id: `${p}_f`, user_id: `${p}_u`, role: 'parent' }],
    child: [{ id: `${p}_c`, family_id: `${p}_f`, name: 'Mia', birthday: '2022-03-01' }],
    connection: [{ id: `${p}_cn`, child_id: `${p}_c`, kind: 'home', caregiver_user_id: `${p}_u`, transcript_access: 0 }],
    avatar: [{ id: `${p}_a`, user_id: `${p}_u`, status: 'approved', napster_agent_id: 'ag', parent_title: 'Mommy', created_at: 1 }],
  });
  const input = (over: Partial<CallGateInput> = {}): CallGateInput => ({
    childId: `${p}_c`, avatarId: `${p}_a`, orgId: null, familyCall: true, kind: 'child', now: NOW, ...over,
  });
  const set = (table: string, id: string, col: string, v: unknown) =>
    env.DB.prepare(`UPDATE ${table} SET ${col} = ? WHERE id = ?`).bind(v, id).run();
  return { p, u: `${p}_u`, f: `${p}_f`, c: `${p}_c`, a: `${p}_a`, input, set };
}

const setting = (key: string, value: unknown) =>
  seedRows(env, { platform_setting: [{ key, value_json: JSON.stringify(value), updated_at: 1, updated_by: 't' }] });
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    const err = ((await (e as HTTPException).res?.json()) as { error: { code: string; message: string } }).error;
    return { code: err.code, message: err.message };
  }
};

afterEach(async () => {
  await env.DB.prepare('DELETE FROM platform_setting').run();
  napster.createConnection.mockClear();
});

describe('assertCallAllowed', () => {
  it('lets a normal call through', async () => {
    const w = await world();
    expect(await codeOf(assertCallAllowed(env, w.input()))).toBeNull();
  });

  it('calls_paused refuses with CALLS_PAUSED', async () => {
    const w = await world();
    await setting('calls_paused', true);
    expect(await codeOf(assertCallAllowed(env, w.input()))).toEqual({
      code: 'CALLS_PAUSED',
      message: 'Calls are paused for a short while. Please try again soon.',
    });
  });

  it('a daycare call through a daycare that is not approved is refused', async () => {
    const w = await world();
    await seedRows(env, { org: [{ id: `${w.p}_o`, name: 'O', status: 'pending' }] });
    const r = await codeOf(assertCallAllowed(env, w.input({ orgId: `${w.p}_o`, familyCall: false })));
    expect(r).toEqual({ code: 'DAYCARE_NOT_APPROVED', message: "This daycare can't start calls yet." });
    await w.set('org', `${w.p}_o`, 'status', 'approved');
    expect(await codeOf(assertCallAllowed(env, w.input({ orgId: `${w.p}_o`, familyCall: false })))).toBeNull();
  });

  it('a family call through a pending daycare is allowed', async () => {
    const w = await world();
    await seedRows(env, { org: [{ id: `${w.p}_o`, name: 'O', status: 'pending' }] });
    expect(await codeOf(assertCallAllowed(env, w.input({ orgId: `${w.p}_o`, familyCall: true })))).toBeNull();
  });

  it('a suspended family is refused with ACCOUNT_SUSPENDED', async () => {
    const w = await world();
    await w.set('family', w.f, 'suspended_at', 5);
    expect(await codeOf(assertCallAllowed(env, w.input()))).toEqual({
      code: 'ACCOUNT_SUSPENDED',
      message: 'This account is paused. Please contact support.',
    });
  });

  it('a family with calls paused is refused with FAMILY_CALLS_PAUSED', async () => {
    const w = await world();
    await w.set('family', w.f, 'calls_paused_at', 5);
    expect(await codeOf(assertCallAllowed(env, w.input()))).toEqual({
      code: 'FAMILY_CALLS_PAUSED',
      message: 'Calls are paused on this account. Please contact support.',
    });
  });

  it('a disabled avatar is refused with AVATAR_DISABLED', async () => {
    const w = await world();
    await w.set('avatar', w.a, 'disabled_at', 5);
    expect(await codeOf(assertCallAllowed(env, w.input()))).toEqual({
      code: 'AVATAR_DISABLED',
      message: "This avatar isn't available right now.",
    });
  });

  it('the daily cap (platform setting) refuses once the minutes are used', async () => {
    const w = await world();
    await setting('family_daily_minutes_cap', 10);
    await seedRows(env, {
      comfort_session: [
        { id: `${w.p}_s1`, child_id: w.c, avatar_id: w.a, caregiver_user_id: w.u, started_at: DAY_START + 1000, ended_at: DAY_START + 400_000, duration_s: 300, status: 'ended', kind: 'child' },
      ],
    });
    expect(await codeOf(assertCallAllowed(env, w.input()))).toBeNull(); // 5 of 10 minutes
    await seedRows(env, {
      comfort_session: [
        { id: `${w.p}_s2`, child_id: w.c, avatar_id: w.a, caregiver_user_id: w.u, started_at: DAY_START + 500_000, ended_at: DAY_START + 800_000, duration_s: 300, status: 'ended', kind: 'child' },
      ],
    });
    expect(await codeOf(assertCallAllowed(env, w.input()))).toEqual({
      code: 'FAMILY_DAILY_CAP',
      message: "Today's call time is used up. Calls can start again tomorrow.",
    });
  });

  it("the family's own cap beats the setting, and yesterday's calls do not count", async () => {
    const w = await world();
    await setting('family_daily_minutes_cap', 1);
    await w.set('family', w.f, 'daily_minutes_cap', 100);
    await seedRows(env, {
      comfort_session: [
        { id: `${w.p}_s1`, child_id: w.c, avatar_id: w.a, caregiver_user_id: w.u, started_at: DAY_START - 5000, ended_at: DAY_START - 1000, duration_s: 9000, status: 'ended', kind: 'child' },
        { id: `${w.p}_s2`, child_id: w.c, avatar_id: w.a, caregiver_user_id: w.u, started_at: DAY_START + 1000, ended_at: DAY_START + 400_000, duration_s: 300, status: 'ended', kind: 'child' },
      ],
    });
    expect(await codeOf(assertCallAllowed(env, w.input()))).toBeNull();
  });

  it("daily cap counts a live session's elapsed time", async () => {
    const w = await world();
    await w.set('family', w.f, 'daily_minutes_cap', 2);
    await seedRows(env, {
      comfort_session: [{ id: `${w.p}_live`, child_id: w.c, avatar_id: w.a, caregiver_user_id: w.u, started_at: NOW - 200_000, status: 'started', kind: 'child' }],
    });
    expect((await codeOf(assertCallAllowed(env, w.input({ now: NOW }))))?.code).toBe('FAMILY_DAILY_CAP'); // 200 s >= 120 s
    expect(await codeOf(assertCallAllowed(env, w.input({ now: NOW - 150_000 })))).toBeNull(); // 50 s elapsed
  });

  it('a test call skips the daily cap only', async () => {
    const w = await world();
    await w.set('family', w.f, 'daily_minutes_cap', 0);
    expect(await codeOf(assertCallAllowed(env, w.input({ childId: null, kind: 'test' })))).toBeNull();
    await w.set('avatar', w.a, 'disabled_at', 5);
    expect((await codeOf(assertCallAllowed(env, w.input({ childId: null, kind: 'test' }))))?.code).toBe('AVATAR_DISABLED');
  });

  it('order: paused beats suspended', async () => {
    const w = await world();
    await w.set('family', w.f, 'suspended_at', 5);
    await setting('calls_paused', true);
    expect((await codeOf(assertCallAllowed(env, w.input())))?.code).toBe('CALLS_PAUSED');
  });

  it('order: suspended beats family paused beats disabled avatar', async () => {
    const w = await world();
    await w.set('avatar', w.a, 'disabled_at', 5);
    await w.set('family', w.f, 'calls_paused_at', 5);
    expect((await codeOf(assertCallAllowed(env, w.input())))?.code).toBe('FAMILY_CALLS_PAUSED');
    await w.set('family', w.f, 'suspended_at', 5);
    expect((await codeOf(assertCallAllowed(env, w.input())))?.code).toBe('ACCOUNT_SUSPENDED');
  });
});

describe('isSuspended', () => {
  it('is true for a suspended user and for a member of a suspended family only', async () => {
    const w = await world();
    expect(await isSuspended(env, w.u)).toBe(false);
    await w.set('family', w.f, 'suspended_at', 5);
    expect(await isSuspended(env, w.u)).toBe(true);
    const x = await world();
    await x.set('user', x.u, 'suspended_at', 5);
    expect(await isSuspended(env, x.u)).toBe(true);
  });
});

describe('suspension at the door', () => {
  it('suspended parent gets ACCOUNT_SUSPENDED on /api/children but 200 on /api/me', async () => {
    const w = await world();
    expect((await send('GET', '/api/children', w.u)).status).toBe(200);
    await w.set('user', w.u, 'suspended_at', 5);
    const res = await send('GET', '/api/children', w.u);
    expect(res.status).toBe(403);
    expect(await errOf(res)).toEqual({ code: 'ACCOUNT_SUSPENDED', message: 'Your account is paused. Please contact support.' });
    expect((await send('GET', '/api/me', w.u)).status).toBe(200);
  });

  it('a member of a suspended family is refused the same way, and can still delete the account', async () => {
    const w = await world();
    await w.set('family', w.f, 'suspended_at', 5);
    expect((await errOf(await send('GET', '/api/children', w.u)))?.code).toBe('ACCOUNT_SUSPENDED');
    const del = await send('DELETE', '/api/me', w.u, { confirm: 'DELETE' });
    expect((await errOf(del))?.code).not.toBe('ACCOUNT_SUSPENDED');
  });

  it('nanny of a suspended family gets the wrong-login message', async () => {
    const w = await world();
    const created = await send('POST', `/api/families/${w.f}/nannies`, w.u, { username: 'gate.nanny', password: 'correct horse 12', name: 'Ana', childIds: [w.c] });
    expect(created.status).toBeLessThan(300);
    const signIn = () => send('POST', '/api/nanny/sign-in', null, { username: 'gate.nanny', password: 'correct horse 12' }, { 'CF-Connecting-IP': `10.9.${seq}.1` });
    expect((await signIn()).status).toBe(200);
    await w.set('family', w.f, 'suspended_at', 5);
    const res = await signIn();
    expect(res.status).toBe(401);
    expect((await errOf(res))?.message).toBe("That username or password isn't right");
  });
});

describe('GET /api/platform/status', () => {
  it('is public and hides an expired banner', async () => {
    await setting('banner', { text: 'Maintenance tonight', level: 'warning', endsAt: Date.now() - 1000 });
    const res = await send('GET', '/api/platform/status', null);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ banner: null, callsPaused: false });
  });

  it('shows a live banner and the pause flag', async () => {
    const banner = { text: 'Hello', level: 'info', endsAt: null };
    await setting('banner', banner);
    await setting('calls_paused', true);
    const res = await send('GET', '/api/platform/status', null);
    expect(await res.json()).toEqual({ banner, callsPaused: true });
  });
});

describe('POST /api/sessions through the gate', () => {
  it('a disabled avatar is 409 AVATAR_DISABLED and no Napster connection is made', async () => {
    const w = await world();
    await w.set('avatar', w.a, 'disabled_at', 5);
    const res = await send('POST', '/api/sessions', w.u, { childId: w.c, avatarId: w.a, reason: 'missing_parent' });
    expect(res.status).toBe(409);
    expect((await errOf(res))?.code).toBe('AVATAR_DISABLED');
    expect(napster.createConnection).not.toHaveBeenCalled();
  });

  it('shows a disabled avatar as disabled in the parent lists', async () => {
    const w = await world();
    await w.set('avatar', w.a, 'disabled_at', 5);
    const list = (await (await send('GET', '/api/avatars/mine', w.u)).json()) as { id: string; disabled?: boolean }[];
    expect(list.find((x) => x.id === w.a)?.disabled).toBe(true);
  });
});
