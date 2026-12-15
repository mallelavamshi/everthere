import { describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { createOwnerApp } from '../src/owner/app';
import type { Env } from '../src/env';
import { seedRows } from './helpers';

const NOW = Date.now();
const ownerApp = createOwnerApp({ verify: async (t) => ({ email: t }), napster: { deleteConnection: vi.fn(async () => undefined) } as never });
const e: Env = { ...env, OWNER_EMAILS: 'boss@x.com' };

type Json = Record<string, any>;
const call = (path: string, who = 'boss@x.com') => ownerApp.request(path, { headers: { 'Cf-Access-Jwt-Assertion': who } }, e);
const get = async (path: string) => (await (await call(path)).json()) as Json;

await seedRows(env, { owner_staff: [{ email: 'sam@x.com', role: 'support', added_by: 'boss@x.com', added_at: 1 }] });

async function seedWorld(p: string, family: Record<string, unknown> = {}) {
  await seedRows(env, {
    user: [{ id: `${p}_u`, name: 'Pat Doe', email: `${p}@x`, created_at: 1 }],
    family: [{ id: `${p}_f`, created_at: 1, ...family }],
    family_member: [{ family_id: `${p}_f`, user_id: `${p}_u`, role: 'parent' }],
    child: [{ id: `${p}_c`, family_id: `${p}_f`, name: 'Mia Rose', birthday: '2022-03-01' }],
    avatar: [{ id: `${p}_a`, user_id: `${p}_u`, status: 'approved', napster_agent_id: 'ag', parent_title: 'Mommy', created_at: 1 }],
  });
  return { u: `${p}_u`, f: `${p}_f`, c: `${p}_c`, a: `${p}_a` };
}
const session = (id: string, w: { u: string; c: string; a: string }, o: Record<string, unknown> = {}) => ({
  id, child_id: w.c, avatar_id: w.a, caregiver_user_id: w.u, started_at: NOW, kind: 'child', status: 'ended', ended_at: NOW + 1000, duration_s: 60, cost_usd: 0.5, ...o,
});

describe('live calls', () => {
  it('live list shows only running calls', async () => {
    const w = await seedWorld('lv');
    await seedRows(env, {
      org: [{ id: 'lv_o', name: 'Sunny Days', status: 'approved' }],
      comfort_session: [
        session('lv_run', w, { status: 'active', ended_at: null, duration_s: null, org_id: 'lv_o', started_at: NOW - 60_000 }),
        session('lv_cap', w, { status: 'started', ended_at: null, duration_s: null, max_call_ms: 120_000, started_at: NOW - 30_000 }),
        session('lv_done', w, { status: 'ended' }),
        session('lv_closed', w, { status: 'closed', ended_at: NOW }),
        session('lv_ghost', w, { status: 'active', ended_at: NOW }),
      ],
    });
    expect((await call('/owner/calls/live', 'sam@x.com')).status).toBe(200);
    expect((await call('/owner/calls', 'sam@x.com')).status).toBe(200);
    const items = ((await get('/owner/calls/live')).items as Json[]).filter((i) => i.id.startsWith('lv_'));
    expect(items).toEqual([
      { id: 'lv_run', startedAt: NOW - 60_000, caregiverName: 'Pat Doe', childFirstName: 'Mia', avatarId: w.a, orgName: 'Sunny Days', capMs: 600_000 },
      { id: 'lv_cap', startedAt: NOW - 30_000, caregiverName: 'Pat Doe', childFirstName: 'Mia', avatarId: w.a, orgName: null, capMs: 120_000 },
    ]);
  });
});

describe('call history', () => {
  it('history totals match the filtered rows', async () => {
    const w = await seedWorld('hs');
    const x = await seedWorld('hx');
    await seedRows(env, {
      comfort_session: [
        session('hs_1', w, { started_at: NOW - 3000, duration_s: 90, cost_usd: 0.25, summary: 'Calmed down', ended_reason: 'child' }),
        session('hs_2', w, { started_at: NOW - 2000, duration_s: 30, cost_usd: 0.1 }),
        session('hs_3', w, { started_at: NOW - 1000, duration_s: 60, cost_usd: 0.15, kind: 'test', child_id: null }),
        session('hx_1', x, { started_at: NOW - 1500, duration_s: 600, cost_usd: 2 }),
      ],
      session_flag: [{ id: 'hs_fl', session_id: 'hs_1', source: 'manual', category: 'reported', severity: 'low', created_at: NOW }],
    });
    const v = await get(`/owner/calls?familyId=${w.f}`);
    expect(v.items.map((i: Json) => i.id)).toEqual(['hs_3', 'hs_2', 'hs_1']);
    expect(v.totals).toEqual({ calls: 3, minutes: 3, costUsd: 0.5 });
    expect(v.items[2]).toMatchObject({ durationS: 90, costUsd: 0.25, kind: 'child', endedReason: 'child', hasSummary: true, flagCount: 1, familyId: w.f, avatarId: w.a });
    expect(v.items[1]).toMatchObject({ hasSummary: false, flagCount: 0 });
    expect(v.items[0]).toMatchObject({ kind: 'test', familyId: w.f });
    expect(v.nextCursor).toBeNull();

    const range = await get(`/owner/calls?familyId=${w.f}&from=${NOW - 2500}&to=${NOW - 1500}`);
    expect(range.items.map((i: Json) => i.id)).toEqual(['hs_2']);
    expect(range.totals).toEqual({ calls: 1, minutes: 0.5, costUsd: 0.1 });
    expect((await get(`/owner/calls?avatarId=${x.a}`)).totals.calls).toBe(1);
    expect((await call('/owner/calls?from=abc')).status).toBe(400);
  });

  it('pages 50 at a time with a cursor, and totals cover the whole filtered set', async () => {
    const w = await seedWorld('pg');
    await seedRows(env, {
      comfort_session: Array.from({ length: 55 }, (_, i) => session(`pg_${String(i).padStart(2, '0')}`, w, { started_at: NOW - 100_000 + (i % 5) * 10, duration_s: 60, cost_usd: 0.01 })),
    });
    const first = await get(`/owner/calls?familyId=${w.f}`);
    expect(first.items).toHaveLength(50);
    expect(first.totals).toEqual({ calls: 55, minutes: 55, costUsd: 0.55 });
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await get(`/owner/calls?familyId=${w.f}&cursor=${encodeURIComponent(first.nextCursor)}`);
    expect(second.items).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.items, ...second.items].map((i: Json) => i.id);
    expect(new Set(ids).size).toBe(55);
    expect((await call('/owner/calls?cursor=%%%')).status).toBe(400);
  });

  it('a daycare demo family shows as demo', async () => {
    const w = await seedWorld('dm', { kind: 'daycare_demo' });
    await seedRows(env, { comfort_session: [session('dm_1', w)] });
    expect((await get(`/owner/calls?familyId=${w.f}`)).items[0].kind).toBe('demo');
  });
});
