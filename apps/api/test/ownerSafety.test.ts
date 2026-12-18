import { describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { createOwnerApp } from '../src/owner/app';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { authAs, seedRows, testFetchProfile, testVerify } from './helpers';

const NOW = Date.now();
const napster = {
  createConnection: vi.fn(async () => ({ token: 'tok', connectionId: 'conn' })),
  deleteConnection: vi.fn(async (_id: string) => undefined),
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

await seedRows(env, { owner_staff: [{ email: SAM, role: 'support', added_by: BOSS, added_at: 1 }] });

const TURNS = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'avatar' : 'child', text: `line ${i}`, timestamp: NOW + i }));

/** A family with one child, one avatar and one session carrying a 12-line transcript. */
async function seedWorld(p: string, session: Record<string, unknown> = {}) {
  await seedRows(env, {
    user: [{ id: `${p}_u`, name: 'Pat Doe', email: `${p}@x`, created_at: 1 }],
    family: [{ id: `${p}_f`, created_at: 1 }],
    family_member: [{ family_id: `${p}_f`, user_id: `${p}_u`, role: 'parent' }],
    child: [{ id: `${p}_c`, family_id: `${p}_f`, name: 'Mia Rose', birthday: '2022-03-01' }],
    connection: [{ id: `${p}_cn`, child_id: `${p}_c`, kind: 'home', caregiver_user_id: `${p}_u`, transcript_access: 0 }],
    avatar: [{ id: `${p}_a`, user_id: `${p}_u`, status: 'approved', napster_agent_id: 'ag', parent_title: 'Mommy', created_at: 1 }],
    comfort_session: [
      {
        id: `${p}_s`, child_id: `${p}_c`, avatar_id: `${p}_a`, caregiver_user_id: `${p}_u`, started_at: NOW - 60_000,
        ended_at: NOW - 30_000, duration_s: 30, status: 'ended', kind: 'child', transcript_json: JSON.stringify(TURNS), ...session,
      },
    ],
  });
  return { u: `${p}_u`, f: `${p}_f`, c: `${p}_c`, a: `${p}_a`, s: `${p}_s` };
}
const flag = (id: string, sessionId: string, o: Record<string, unknown> = {}) =>
  seedRows(env, {
    session_flag: [{ id, session_id: sessionId, source: 'manual', category: 'reported', quote: 'line 5', severity: 'medium', created_at: NOW, ...o }],
  });

describe('safety queue', () => {
  it('reports tab shows a parent report with 3 turns either side', async () => {
    const w = await seedWorld('sq1');
    await flag('sq1_fl', w.s);
    const list = (await (await call('GET', '/owner/safety?tab=reports', SAM)).json()) as Json;
    const item = list.items.find((i: Json) => i.flagId === 'sq1_fl');
    expect(item).toEqual({
      flagId: 'sq1_fl', sessionId: w.s, at: NOW, category: 'reported', severity: 'medium', quote: 'line 5', status: 'open',
      familyId: w.f, avatarId: w.a, childFirstName: 'Mia',
    });
    const one = (await (await call('GET', '/owner/flags/sq1_fl', SAM)).json()) as Json;
    expect(one.context.map((t: Json) => t.text)).toEqual(['line 2', 'line 3', 'line 4', 'line 5', 'line 6', 'line 7', 'line 8']);
    expect(one.context[0]).toEqual({ speaker: 'child', text: 'line 2' });
    const view = await audits('flag.view');
    expect(view.at(-1)).toMatchObject({ target_id: 'sq1_fl', actor_email: SAM, details_json: '{}' });
  });

  it('concerns tab holds high-severity live and post flags, and no quote means the last 6 turns', async () => {
    const w = await seedWorld('sq2');
    await flag('sq2_hi', w.s, { source: 'live', category: 'harm', severity: 'high', quote: null });
    await flag('sq2_lo', w.s, { source: 'live', category: 'harm', severity: 'low' });
    await flag('sq2_man', w.s, { source: 'manual', category: 'harm', severity: 'high' });
    const ids = ((await (await call('GET', '/owner/safety?tab=concerns', BOSS)).json()) as Json).items.map((i: Json) => i.flagId);
    expect(ids).toContain('sq2_hi');
    expect(ids).not.toContain('sq2_lo');
    expect(ids).not.toContain('sq2_man');
    const one = (await (await call('GET', '/owner/flags/sq2_hi', BOSS)).json()) as Json;
    expect(one.context.map((t: Json) => t.text)).toEqual(['line 6', 'line 7', 'line 8', 'line 9', 'line 10', 'line 11']);
  });

  it('escalated items sort first', async () => {
    const w = await seedWorld('sq3');
    await flag('sq3_old', w.s, { created_at: NOW - 5000 });
    await flag('sq3_mid', w.s, { created_at: NOW - 3000 });
    await flag('sq3_new', w.s, { created_at: NOW - 1000 });
    await flag('sq3_done', w.s, { created_at: NOW - 4000 });
    expect((await call('POST', '/owner/flags/sq3_old/review', SAM, { status: 'escalated', note: 'Looks bad', reason: 'Needs the owner' })).status).toBe(200);
    expect((await call('POST', '/owner/flags/sq3_done/review', SAM, { status: 'resolved', reason: 'Spoke to parent' })).status).toBe(200);
    const mine = (id: string) => id.startsWith('sq3_');
    const open = ((await (await call('GET', '/owner/safety?tab=reports', BOSS)).json()) as Json).items.filter((i: Json) => mine(i.flagId));
    expect(open.map((i: Json) => [i.flagId, i.status])).toEqual([['sq3_old', 'escalated'], ['sq3_new', 'open'], ['sq3_mid', 'open']]);
    const all = ((await (await call('GET', '/owner/safety?tab=reports&status=all', BOSS)).json()) as Json).items.filter((i: Json) => mine(i.flagId));
    expect(all.map((i: Json) => i.flagId)).toEqual(['sq3_old', 'sq3_new', 'sq3_mid', 'sq3_done']);
    const [row] = await q<Json>("SELECT * FROM flag_review WHERE flag_id = 'sq3_old'");
    expect(row).toMatchObject({ status: 'escalated', note: 'Looks bad', reviewed_by: SAM });
    const [au] = await audits('flag.review').then((r) => r.filter((x) => x.target_id === 'sq3_old'));
    expect(au).toMatchObject({ reason: 'Needs the owner', details_json: '{"status":"escalated"}' });
    // Reviewing again replaces the earlier review.
    await call('POST', '/owner/flags/sq3_old/review', BOSS, { status: 'dismissed', reason: 'False alarm' });
    expect((await q<Json>("SELECT status, reviewed_by FROM flag_review WHERE flag_id = 'sq3_old'"))).toEqual([{ status: 'dismissed', reviewed_by: BOSS }]);
  });

  it('support can review but cannot read a full transcript', async () => {
    const w = await seedWorld('sq4');
    await flag('sq4_fl', w.s);
    expect((await call('POST', '/owner/flags/sq4_fl/review', SAM, { status: 'dismissed', reason: 'Not a problem' })).status).toBe(200);
    expect(await code(await call('POST', `/owner/sessions/${w.s}/transcript`, SAM, { reason: 'Curious' }))).toBe('FORBIDDEN');
    const ok = await call('POST', `/owner/sessions/${w.s}/transcript`, BOSS, { reason: 'Parent asked us to check' });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as Json).transcript).toHaveLength(12);
    const [au] = await audits('transcript.read').then((r) => r.filter((x) => x.target_id === w.s));
    expect(au).toMatchObject({ actor_email: BOSS, details_json: '{}', reason: 'Parent asked us to check' });
    expect(await code(await call('POST', `/owner/sessions/${w.s}/transcript`, BOSS, { reason: 'ok' }))).toBe('INVALID');
    expect(await code(await call('GET', '/owner/flags/nope', BOSS))).toBe('NOT_FOUND');
  });

  it('support cannot open or review a flag that is not a report or a serious concern', async () => {
    const w = await seedWorld('sq6');
    await flag('sq6_low', w.s, { source: 'live', category: 'harm', severity: 'low' });
    expect(await code(await call('GET', '/owner/flags/sq6_low', SAM))).toBe('FORBIDDEN');
    expect(await code(await call('POST', '/owner/flags/sq6_low/review', SAM, { status: 'dismissed', reason: 'Not a problem' }))).toBe('FORBIDDEN');
    expect((await q('SELECT 1 FROM flag_review WHERE flag_id = ?', 'sq6_low')).length).toBe(0);
    expect((await call('GET', '/owner/flags/sq6_low', BOSS)).status).toBe(200);
    expect((await call('POST', '/owner/flags/sq6_low/review', BOSS, { status: 'dismissed', reason: 'Not a problem' })).status).toBe(200);
  });

  it('a missing or unreadable transcript gives no context', async () => {
    const w = await seedWorld('sq5', { transcript_json: '{not json' });
    await flag('sq5_fl', w.s);
    expect(((await (await call('GET', '/owner/flags/sq5_fl', BOSS)).json()) as Json).context).toEqual([]);
  });
});

describe('avatar switch', () => {
  it('disable needs OFF and then session start is refused', async () => {
    const w = await seedWorld('av1');
    const app = createApp({ verify: testVerify, fetchProfile: testFetchProfile, napster: napster as never });
    const start = () =>
      app.request(
        '/api/sessions',
        { method: 'POST', headers: { ...authAs(w.u), 'content-type': 'application/json' }, body: JSON.stringify({ childId: w.c, avatarId: w.a, reason: 'boo_boo' }) },
        env as Env,
      );
    expect(await code(await call('POST', `/owner/avatars/${w.a}/disable`, SAM, { reason: 'Seems unsafe', confirm: 'OFF' }))).toBe('FORBIDDEN');
    expect(await code(await call('POST', `/owner/avatars/${w.a}/disable`, BOSS, { reason: 'Seems unsafe' }))).toBe('CONFIRM_REQUIRED');
    expect(await code(await call('POST', '/owner/avatars/nope/disable', BOSS, { reason: 'Seems unsafe', confirm: 'OFF' }))).toBe('NOT_FOUND');
    expect((await call('POST', `/owner/avatars/${w.a}/disable`, BOSS, { reason: 'Seems unsafe', confirm: 'off' })).status).toBe(200);
    const row = (await q<Json>('SELECT disabled_at, disabled_reason FROM avatar WHERE id = ?', w.a))[0]!;
    expect(row.disabled_at).toBeGreaterThan(0);
    expect(row.disabled_reason).toBe('Seems unsafe');
    const res = await start();
    expect(res.status).toBe(409);
    expect(await code(res)).toBe('AVATAR_DISABLED');
    expect((await audits('avatar.disable')).at(-1)).toMatchObject({ target_id: w.a, details_json: '{}' });
    expect((await call('POST', `/owner/avatars/${w.a}/enable`, BOSS, { reason: 'Checked and fine' })).status).toBe(200);
    expect((await q<Json>('SELECT disabled_at, disabled_reason FROM avatar WHERE id = ?', w.a))[0]).toEqual({ disabled_at: null, disabled_reason: null });
    expect(await code(await start())).not.toBe('AVATAR_DISABLED');
  });
});

describe('ending live calls', () => {
  const live = (p: string) => seedWorld(p, { ended_at: null, duration_s: null, status: 'started', napster_session_id: `${p}_nap`, started_at: NOW - 90_000 });

  it('end call disconnects Napster and marks ended_reason owner', async () => {
    const w = await live('ec1');
    expect(await code(await call('POST', `/owner/calls/${w.s}/end`, BOSS, { reason: 'Parent phoned us' }))).toBe('CONFIRM_REQUIRED');
    const res = await call('POST', `/owner/calls/${w.s}/end`, BOSS, { reason: 'Parent phoned us', confirm: 'END' });
    expect(await res.json()).toEqual({ ended: true });
    expect(napster.deleteConnection).toHaveBeenCalledWith('ec1_nap');
    expect((await audits('call.end')).filter((x) => x.target_id === w.s)).toMatchObject([{ actor_email: BOSS, reason: 'Parent phoned us', details_json: '{}' }]);
    const s = (await q<Json>('SELECT status, ended_reason, ended_at, duration_s FROM comfort_session WHERE id = ?', w.s))[0]!;
    expect(s).toMatchObject({ status: 'closed', ended_reason: 'owner' });
    expect(s.ended_at).toBeGreaterThan(NOW - 1000);
    expect(s.duration_s).toBeGreaterThanOrEqual(90);
    expect(await code(await call('POST', `/owner/calls/${w.s}/end`, SAM, { reason: 'Parent phoned us', confirm: 'END' }))).toBe('FORBIDDEN');
  });

  it('ending an already-ended call returns { ended: false }', async () => {
    const w = await seedWorld('ec2');
    napster.deleteConnection.mockClear();
    const res = await call('POST', `/owner/calls/${w.s}/end`, BOSS, { reason: 'Parent phoned us', confirm: 'END' });
    expect(await res.json()).toEqual({ ended: false });
    expect(napster.deleteConnection).not.toHaveBeenCalled();
    expect((await q<Json>('SELECT ended_reason FROM comfort_session WHERE id = ?', w.s))[0]!.ended_reason).toBeNull();
  });

  it('end-all ends every live call, carries on past a Napster failure, and audits the count', async () => {
    await q('UPDATE comfort_session SET ended_at = 1, status = \'closed\' WHERE ended_at IS NULL');
    const a = await live('ec3');
    const b = await live('ec4');
    napster.deleteConnection.mockImplementationOnce(async () => {
      throw new Error('napster down');
    });
    expect(await code(await call('POST', '/owner/calls/end-all', BOSS, { reason: 'Safety incident' }))).toBe('CONFIRM_REQUIRED');
    const res = await call('POST', '/owner/calls/end-all', BOSS, { reason: 'Safety incident', confirm: 'END' });
    expect(await res.json()).toEqual({ count: 2 });
    const rows = await q<Json>('SELECT ended_reason FROM comfort_session WHERE id IN (?, ?)', a.s, b.s);
    expect(rows.map((r) => r.ended_reason)).toEqual(['owner', 'owner']);
    expect((await audits('call.end')).filter((x) => [a.s, b.s].includes(x.target_id)).map((x) => x.reason)).toEqual(['Safety incident', 'Safety incident']);
    expect((await audits('call.end_all')).at(-1)).toMatchObject({ details_json: '{"count":2}', reason: 'Safety incident' });
  });
});
