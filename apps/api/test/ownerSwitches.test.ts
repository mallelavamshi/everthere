import { describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { createOwnerApp } from '../src/owner/app';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { seedRows, testFetchProfile, testVerify } from './helpers';

const napster = {
  createConnection: vi.fn(async () => ({ token: 'tok', connectionId: 'conn' })),
  deleteConnection: vi.fn(async (_id: string) => undefined),
};
const ownerApp = createOwnerApp({ verify: async (t) => ({ email: t }), napster: napster as never });
const publicApp = createApp({ verify: testVerify, fetchProfile: testFetchProfile, napster: napster as never });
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
const code = async (res: Response) => ((await res.json()) as Json).error?.code;
const q = <T>(sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .all<T>()
    .then((r) => r.results);
const audits = (action: string) => q<Json>('SELECT * FROM audit_log WHERE action = ? ORDER BY at', action);
const status = async () => (await publicApp.request('/api/platform/status', {}, e)).json() as Promise<Json>;

await seedRows(env, { owner_staff: [{ email: SAM, role: 'support', added_by: BOSS, added_at: 1 }] });

describe('owner switches', () => {
  it('reads the settings, the cap and its history', async () => {
    const res = await call('GET', '/owner/switches', BOSS);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.settings.calls_paused).toBe(false);
    expect(typeof body.creditGuard.capUsd).toBe('number');
    expect(Array.isArray(body.history)).toBe(true);
    expect((await call('GET', '/owner/switches', SAM)).status).toBe(403);
  });

  it('changes the spending cap with an audit row', async () => {
    expect(await code(await call('PUT', '/owner/switches/cap', BOSS, { capUsd: 0, reason: 'raise the cap' }))).toBe('INVALID');
    expect((await call('PUT', '/owner/switches/cap', BOSS, { capUsd: 123, reason: 'raise the cap' })).status).toBe(200);
    const g = (await (await call('GET', '/owner/switches', BOSS)).json()) as Json;
    expect(g.creditGuard.capUsd).toBe(123);
    const row = (await audits('switch.cap'))[0]!;
    expect(row.target_id).toBe('credit_guard');
    expect(JSON.parse(row.details_json)).toEqual({ capUsd: 123 });
  });

  it('pausing needs PAUSE and the status endpoint reports it', async () => {
    const body = { paused: true, reason: 'provider outage' };
    expect(await code(await call('PUT', '/owner/switches/calls-paused', BOSS, body))).toBe('CONFIRM_REQUIRED');
    expect((await status()).callsPaused).toBe(false);
    expect((await call('PUT', '/owner/switches/calls-paused', SAM, { ...body, confirm: 'PAUSE' })).status).toBe(403);
    expect((await call('PUT', '/owner/switches/calls-paused', BOSS, { ...body, confirm: 'pause' })).status).toBe(200);
    expect((await status()).callsPaused).toBe(true);
    expect((await call('PUT', '/owner/switches/calls-paused', BOSS, { paused: false, reason: 'all clear now' })).status).toBe(200);
    expect((await status()).callsPaused).toBe(false);
    const rows = await audits('switch.calls_paused');
    expect(rows.map((r) => JSON.parse(r.details_json).paused)).toEqual([true, false]);
  });

  it('shows and clears a banner', async () => {
    const banner = { text: '  Back at noon  ', level: 'info', endsAt: null };
    const base = { banner, reason: 'planned work' };
    expect(await code(await call('PUT', '/owner/switches/banner', BOSS, base))).toBe('CONFIRM_REQUIRED');
    expect(await code(await call('PUT', '/owner/switches/banner', BOSS, { ...base, confirm: 'SHOW', banner: { ...banner, text: ' ' } }))).toBe('INVALID');
    expect(await code(await call('PUT', '/owner/switches/banner', BOSS, { ...base, confirm: 'SHOW', banner: { ...banner, text: 'x'.repeat(201) } }))).toBe('INVALID');
    expect(await code(await call('PUT', '/owner/switches/banner', BOSS, { ...base, confirm: 'SHOW', banner: { ...banner, endsAt: 5 } }))).toBe('INVALID');
    expect((await call('PUT', '/owner/switches/banner', BOSS, { ...base, confirm: 'SHOW' })).status).toBe(200);
    expect((await status()).banner).toEqual({ text: 'Back at noon', level: 'info', endsAt: null });
    const row = (await audits('switch.banner'))[0]!;
    expect(JSON.parse(row.details_json)).toEqual({ level: 'info', endsAt: null, length: 12 });
    expect(row.details_json).not.toContain('Back at noon');
    expect((await call('PUT', '/owner/switches/banner', BOSS, { banner: null, reason: 'work is finished' })).status).toBe(200);
    expect((await status()).banner).toBeNull();
  });

  it('maintenance sets banner and pause in one audit row', async () => {
    const on = { on: true, reason: 'database work' };
    expect(await code(await call('PUT', '/owner/switches/maintenance', BOSS, on))).toBe('CONFIRM_REQUIRED');
    expect((await call('PUT', '/owner/switches/maintenance', BOSS, { ...on, confirm: 'PAUSE' })).status).toBe(200);
    const s = await status();
    expect(s.callsPaused).toBe(true);
    expect(s.banner).toEqual({ text: 'EverThere is having a short tune-up. Calls will be back soon.', level: 'warning', endsAt: null });
    expect(await audits('switch.maintenance')).toHaveLength(1);
    expect((await call('PUT', '/owner/switches/maintenance', BOSS, { on: false, reason: 'work is done' })).status).toBe(200);
    const after = await status();
    expect(after).toEqual({ banner: null, callsPaused: false });
    expect(await audits('switch.maintenance')).toHaveLength(2);
  });

  it('settings rejects an unknown key and an out-of-range value', async () => {
    const put = (values: unknown) => call('PUT', '/owner/switches/settings', BOSS, { values, reason: 'tune the program' });
    expect(await code(await put({ calls_paused: true }))).toBe('INVALID');
    expect(await code(await put({ nope: 1 }))).toBe('INVALID');
    expect(await code(await put({ daycare_real_call_min_seconds: 5 }))).toBe('INVALID');
    expect(await code(await put({ daycare_paid_months_required: 13 }))).toBe('INVALID');
    expect(await code(await put({ daycare_commission_default_cents: 1.5 }))).toBe('INVALID');
    expect(await code(await put({}))).toBe('INVALID');
    expect((await put({ daycare_demo_minutes_monthly: 300, family_daily_minutes_cap: 90 })).status).toBe(200);
    const g = (await (await call('GET', '/owner/switches', BOSS)).json()) as Json;
    expect(g.settings.daycare_demo_minutes_monthly).toBe(300);
    expect(g.settings.family_daily_minutes_cap).toBe(90);
    const row = (await audits('settings.update'))[0]!;
    expect(JSON.parse(row.details_json)).toEqual({ daycare_demo_minutes_monthly: 300, family_daily_minutes_cap: 90 });
    expect((await put({ family_daily_minutes_cap: null })).status).toBe(200);
  });

  it('end-all-calls is an alias of the calls end-all', async () => {
    expect(await code(await call('POST', '/owner/switches/end-all-calls', BOSS, { reason: 'emergency stop' }))).toBe('CONFIRM_REQUIRED');
    const res = await call('POST', '/owner/switches/end-all-calls', BOSS, { reason: 'emergency stop', confirm: 'END' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ count: 0 });
    expect((await call('POST', '/owner/switches/end-all-calls', SAM, { reason: 'emergency stop', confirm: 'END' })).status).toBe(403);
  });
});

describe('owner audit log', () => {
  it('audit csv quotes commas and quotes', async () => {
    await seedRows(env, {
      audit_log: [
        { id: 'au1', at: 5_000_000_000_001, actor_email: 'a@x.com', actor_role: 'owner', action: 'csv.test', target_type: 'x', target_id: 't1', reason: 'has, comma and "quote"', details_json: '{"a":1}' },
        { id: 'au2', at: 5_000_000_000_002, actor_email: 'a@x.com', actor_role: 'owner', action: 'csv.test', target_type: 'x', target_id: 't2', reason: '=SUM(A1)', details_json: null },
      ],
    });
    const res = await call('GET', '/owner/audit?action=csv.test&format=csv', SAM);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="audit.csv"');
    const lines = (await res.text()).split('\r\n');
    expect(lines[0]).toBe('at,actor_email,actor_role,action,target_type,target_id,reason,details_json');
    expect(lines[1]).toBe(`5000000000002,a@x.com,owner,csv.test,x,t2,'=SUM(A1),`);
    expect(lines[2]).toBe(`5000000000001,a@x.com,owner,csv.test,x,t1,"has, comma and ""quote""","{""a"":1}"`);
  });

  it('pages newest first and filters', async () => {
    await seedRows(env, {
      audit_log: Array.from({ length: 55 }, (_, i) => ({
        id: `pg${String(i).padStart(2, '0')}`, at: 6_000_000_000_000 + i, actor_email: 'pager@x.com', actor_role: 'owner', action: 'page.test', target_type: 'x', target_id: null, reason: 'r', details_json: null,
      })),
    });
    const one = (await (await call('GET', '/owner/audit?actor=pager@x.com&action=page.test', SAM)).json()) as Json;
    expect(one.items).toHaveLength(50);
    expect(one.items[0].id).toBe('pg54');
    expect(one.nextCursor).toBeTruthy();
    const two = (await (await call('GET', `/owner/audit?actor=pager@x.com&action=page.test&cursor=${encodeURIComponent(one.nextCursor)}`, SAM)).json()) as Json;
    expect(two.items.map((i: Json) => i.id)).toEqual(['pg04', 'pg03', 'pg02', 'pg01', 'pg00']);
    expect(two.nextCursor).toBeNull();
    const ranged = (await (await call('GET', '/owner/audit?action=page.test&from=6000000000010&to=6000000000012', SAM)).json()) as Json;
    expect(ranged.items).toHaveLength(3);
    expect(await code(await call('GET', '/owner/audit?format=xml', SAM))).toBe('INVALID');
    expect(await code(await call('GET', '/owner/audit?cursor=garbage', SAM))).toBe('INVALID');
  });
});
