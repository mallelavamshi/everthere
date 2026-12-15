import { describe, it, expect, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { assertRulesAllow } from '../src/services/rules';
import { testVerify, testFetchProfile, authAs, seedRows } from './helpers';

const NOW = Date.now();
const e = env as Env;
const napster = () => ({
  createConnection: vi.fn(async () => ({ token: 'tok', connectionId: 'conn' })),
  deleteConnection: vi.fn(async () => undefined),
});
const app = createApp({ verify: testVerify, fetchProfile: testFetchProfile, napster: napster() as never });
const call = (user: string, method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: { ...authAs(user), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, e);
const code = async (r: Response) => ((await r.json()) as any).error?.code;
const sessions = (childId: string) => e.DB.prepare('SELECT * FROM comfort_session WHERE child_id = ?').bind(childId).all<Record<string, any>>().then((r) => r.results);

/** Family F (parent P, nanny N with a home connection) with child C "Mia" in America/New_York; org A teacher T (daycare). */
async function world(p: string, tz = 'America/New_York') {
  const id = (s: string) => `${p}${s}`;
  await seedRows(e, {
    user: ['P', 'N', 'T', 'X'].map((u) => ({ id: id(u), name: u, email: `${id(u)}@x`, created_at: NOW })),
    org: [{ id: id('A'), name: 'A', status: 'approved' }],
    org_member: [{ org_id: id('A'), user_id: id('T'), role: 'teacher' }],
    classroom: [{ id: id('A1'), org_id: id('A'), name: 'A1' }],
    classroom_staff: [{ classroom_id: id('A1'), user_id: id('T') }],
    family: [{ id: id('F'), created_at: 1 }],
    family_member: [{ family_id: id('F'), user_id: id('P'), role: 'parent' }],
    child: [{ id: id('C'), family_id: id('F'), name: 'Mia', birthday: '2022-03-01', timezone: tz }],
    classroom_child: [{ classroom_id: id('A1'), child_id: id('C') }],
    nanny_login: [{ user_id: id('N'), family_id: id('F'), username: 'n', username_lc: id('n'), password_hash: 'x', created_by: id('P'), created_at: NOW }],
    connection: [
      { id: id('cnN'), child_id: id('C'), kind: 'home', caregiver_user_id: id('N'), transcript_access: 0 },
      { id: id('cnT'), child_id: id('C'), kind: 'daycare', org_id: id('A'), transcript_access: 0 },
    ],
    avatar: [{ id: id('av'), user_id: id('P'), status: 'approved', napster_agent_id: 'ag', parent_title: 'Mommy', created_at: NOW }],
  });
  return id;
}
const setRules = (childId: string, r: Record<string, unknown>) =>
  seedRows(e, { child_rules: [{ child_id: childId, max_call_min: 10, calls_per_day: null, notify_on_start: 1, ...r }] });
const iso = (s: string) => Date.parse(s);

describe('rules routes', () => {
  it('GET returns defaults with no row; PUT saves; validation; only parents', async () => {
    const id = await world('r1_');
    const g = await call(id('P'), 'GET', `/api/children/${id('C')}/rules`);
    expect(await g.json()).toEqual({ maxCallMin: 10, callsPerDay: 3, quietStart: null, quietEnd: null, notifyOnStart: true });
    const body = { maxCallMin: 5, callsPerDay: null, quietStart: '20:00', quietEnd: '07:00', notifyOnStart: false };
    const p = await call(id('P'), 'PUT', `/api/children/${id('C')}/rules`, body);
    expect(p.status).toBe(200);
    expect(await p.json()).toEqual(body);
    expect(await (await call(id('P'), 'GET', `/api/children/${id('C')}/rules`)).json()).toEqual(body);
    for (const bad of [
      { ...body, maxCallMin: 7 }, { ...body, callsPerDay: 6 }, { ...body, callsPerDay: 0 }, { ...body, quietStart: '25:00' },
      { ...body, quietStart: '8:00' }, { ...body, quietEnd: null }, { ...body, notifyOnStart: 'yes' },
    ]) {
      const r = await call(id('P'), 'PUT', `/api/children/${id('C')}/rules`, bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await call(id('P'), 'PUT', `/api/children/${id('C')}/rules`, { ...body, quietStart: null, quietEnd: null })).status).toBe(200);
    for (const u of ['N', 'T', 'X']) {
      expect(await code(await call(id(u), 'GET', `/api/children/${id('C')}/rules`))).toBe('NOT_FOUND');
      expect(await code(await call(id(u), 'PUT', `/api/children/${id('C')}/rules`, body))).toBe('NOT_FOUND');
    }
  });
});

describe('assertRulesAllow', () => {
  it('quiet hours 20:00-07:00 in America/New_York: 06:59 local refused, 07:00 allowed, 23:30 refused', async () => {
    const id = await world('r2_');
    await setRules(id('C'), { quiet_start: '20:00', quiet_end: '07:00' });
    const at = (z: string) => assertRulesAllow(e, id('C'), iso(z));
    // January: EST = UTC-5.
    await expect(at('2026-01-15T11:59:00Z')).rejects.toMatchObject({ status: 409 });
    expect((await at('2026-01-15T12:00:00Z')).maxCallMs).toBe(600_000);
    await expect(at('2026-01-16T04:30:00Z')).rejects.toMatchObject({ status: 409 }); // 23:30 local
    await expect(at('2026-01-15T18:00:00Z')).resolves.toBeTruthy(); // 13:00 local
    const err = await at('2026-01-15T11:59:00Z').catch((x) => x);
    expect(((await err.res.json()) as any).error).toEqual({ code: 'QUIET_HOURS', message: "It's quiet hours for Mia right now." });
  });

  it('quiet hours across the March DST change still compare local wall time', async () => {
    const id = await world('r3_');
    await setRules(id('C'), { quiet_start: '20:00', quiet_end: '07:00' });
    const at = (z: string) => assertRulesAllow(e, id('C'), iso(z));
    // US spring forward: 2026-03-08 02:00 EST -> 03:00 EDT. Before it 07:00 local = 12:00Z; after it 07:00 local = 11:00Z.
    await expect(at('2026-03-07T11:59:00Z')).rejects.toBeTruthy();
    await expect(at('2026-03-07T12:00:00Z')).resolves.toBeTruthy();
    await expect(at('2026-03-08T10:59:00Z')).rejects.toBeTruthy(); // 06:59 EDT
    await expect(at('2026-03-08T11:00:00Z')).resolves.toBeTruthy(); // 07:00 EDT
    await expect(at('2026-03-09T00:00:00Z')).rejects.toBeTruthy(); // 20:00 EDT
    await expect(at('2026-03-08T23:59:00Z')).resolves.toBeTruthy(); // 19:59 EDT
  });

  it('a same-day window and start == end', async () => {
    const id = await world('r4_', 'UTC');
    await setRules(id('C'), { quiet_start: '13:00', quiet_end: '15:00' });
    await expect(assertRulesAllow(e, id('C'), iso('2026-01-15T12:59:00Z'))).resolves.toBeTruthy();
    await expect(assertRulesAllow(e, id('C'), iso('2026-01-15T13:00:00Z'))).rejects.toBeTruthy();
    await expect(assertRulesAllow(e, id('C'), iso('2026-01-15T15:00:00Z'))).resolves.toBeTruthy();
    await e.DB.prepare('UPDATE child_rules SET quiet_start = ?, quiet_end = ? WHERE child_id = ?').bind('09:00', '09:00', id('C')).run();
    await expect(assertRulesAllow(e, id('C'), iso('2026-01-15T09:00:00Z'))).resolves.toBeTruthy();
  });

  it('calls_per_day 3: the 4th family call that local day is refused; daycare calls neither count nor are blocked', async () => {
    const id = await world('r5_');
    await setRules(id('C'), { calls_per_day: 3 });
    const now = iso('2026-01-15T15:00:00Z'); // 10:00 local
    const mk = (n: string, startedAt: number, extra: Record<string, unknown> = {}) => ({
      id: id(n), child_id: id('C'), avatar_id: id('av'), caregiver_user_id: id('P'), started_at: startedAt, status: 'closed', kind: 'child', ...extra,
    });
    await seedRows(e, {
      comfort_session: [
        mk('s1', iso('2026-01-15T05:30:00Z')), // 00:30 local: today
        mk('s2', iso('2026-01-15T13:00:00Z')),
        mk('yest', iso('2026-01-15T04:30:00Z')), // 23:30 local yesterday: not counted
        mk('failed', iso('2026-01-15T14:00:00Z'), { status: 'failed' }),
        mk('day1', iso('2026-01-15T14:10:00Z'), { org_id: id('A'), caregiver_user_id: id('T') }),
        mk('day2', iso('2026-01-15T14:20:00Z'), { org_id: id('A'), caregiver_user_id: id('T') }),
        mk('day3', iso('2026-01-15T14:30:00Z'), { org_id: id('A'), caregiver_user_id: id('T') }),
      ],
    });
    await expect(assertRulesAllow(e, id('C'), now)).resolves.toBeTruthy(); // 2 counted
    await seedRows(e, { comfort_session: [mk('s3', iso('2026-01-15T14:40:00Z'))] });
    const err = await assertRulesAllow(e, id('C'), now).catch((x) => x);
    expect(((await err.res.json()) as any).error).toEqual({ code: 'DAILY_LIMIT', message: "Mia has had 3 calls today. That's the limit set at home." });
    // Next local day it is fine again.
    await expect(assertRulesAllow(e, id('C'), iso('2026-01-16T15:00:00Z'))).resolves.toBeTruthy();
  });
});

describe('rules at POST /sessions', () => {
  it('the nanny hits the limit; the daycare teacher does not', async () => {
    const id = await world('r6_', 'UTC');
    await setRules(id('C'), { calls_per_day: 1 });
    const body = { childId: id('C'), avatarId: id('av'), reason: 'missing_parent' };
    const first = await call(id('N'), 'POST', '/api/sessions', body);
    expect(first.status).toBe(200);
    expect(((await first.json()) as any).maxCallMs).toBe(600_000);
    await e.DB.prepare("UPDATE comfort_session SET status = 'closed', ended_at = ? WHERE child_id = ?").bind(Date.now(), id('C')).run();
    const second = await call(id('N'), 'POST', '/api/sessions', body);
    expect(second.status).toBe(409);
    expect(await code(second)).toBe('DAILY_LIMIT');
    const teacher = await call(id('T'), 'POST', '/api/sessions', body);
    expect(teacher.status).toBe(200);
    expect((await sessions(id('C'))).filter((s) => s.org_id === id('A'))).toHaveLength(1);
  });
});
