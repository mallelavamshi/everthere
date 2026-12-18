import { beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { Hono } from 'hono';
import type { AppEnv } from '../src/env';
import { onError } from '../src/http';
import { createOwnerApp } from '../src/owner/app';
import { pruneOps, recordOps, recordPushCounts, runCron } from '../src/services/ops';
import { seedRows } from './helpers';

const DAY = 86_400_000;
const HOUR = 3_600_000;

type OpsRow = { source: string; kind: string; status_code: number | null; route: string | null; detail: string | null };
const events = async (): Promise<OpsRow[]> =>
  (await env.DB.prepare('SELECT source, kind, status_code, route, detail FROM ops_event ORDER BY at').all<OpsRow>()).results;

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare('DELETE FROM ops_event'), env.DB.prepare('DELETE FROM cron_run')]);
});

describe('recording', () => {
  it('an unhandled route error records an api ops_event with no body text', async () => {
    const app = new Hono<AppEnv>();
    app.onError(onError);
    app.get('/boom', () => {
      throw new Error('secret abc');
    });
    const res = await app.request('/boom', {}, env);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
    // Without an ExecutionContext the insert is not awaited, so wait for it (bounded).
    await vi.waitFor(async () => expect(await events()).toHaveLength(1));
    const rows = await events();
    expect(rows[0]).toMatchObject({ source: 'api', kind: 'unhandled', status_code: 500, route: '/boom' });
    expect(rows[0]!.detail ?? '').not.toContain('abc');
  });

  it('recordOps truncates detail to 200 characters and never throws', async () => {
    await recordOps(env, { source: 'clerk', kind: 'x', detail: 'a'.repeat(500) });
    expect((await events())[0]!.detail).toHaveLength(200);
    await expect(recordOps({ DB: {} as never }, { source: 'api', kind: 'x' })).resolves.toBeUndefined();
  });

  it('runCron records ok and counts, and a throwing job records ok=0 and a cron ops_event', async () => {
    expect(await runCron(env, 'good', async () => ({ done: 3 }))).toEqual({ done: 3 });
    expect(
      await runCron(env, 'bad', async () => {
        throw new Error('nope');
      }),
    ).toBeNull();
    const runs = (await env.DB.prepare('SELECT name, ok, counts_json, finished_at FROM cron_run ORDER BY name').all<{ name: string; ok: number; counts_json: string | null; finished_at: number }>()).results;
    expect(runs.map((r) => [r.name, r.ok, r.counts_json])).toEqual([
      ['bad', 0, null],
      ['good', 1, '{"done":3}'],
    ]);
    expect(runs[0]!.finished_at).toBeGreaterThan(0);
    expect(await events()).toMatchObject([{ source: 'cron', kind: 'bad', detail: 'Error' }]);
  });

  it('recordPushCounts adds up per hour', async () => {
    const t = 10 * HOUR + 5;
    await recordPushCounts(env, 2, 1, t);
    await recordPushCounts(env, 3, 0, t + 1000);
    const rows = (await env.DB.prepare('SELECT id, status_code FROM ops_event ORDER BY id').all<{ id: string; status_code: number }>()).results;
    expect(rows).toEqual([
      { id: `push_failed:${10 * HOUR}`, status_code: 1 },
      { id: `push_sent:${10 * HOUR}`, status_code: 5 },
    ]);
  });

  it('pruneOps removes rows older than 30 days', async () => {
    const now = 100 * DAY;
    await seedRows(env, {
      ops_event: [
        { id: 'old', at: now - 31 * DAY, source: 'api', kind: 'k' },
        { id: 'new', at: now - 29 * DAY, source: 'api', kind: 'k' },
      ],
      cron_run: [
        { id: 'c-old', name: 'n', started_at: now - 31 * DAY, ok: 1 },
        { id: 'c-new', name: 'n', started_at: now - DAY, ok: 1 },
      ],
    });
    await pruneOps(env, now);
    expect((await env.DB.prepare('SELECT id FROM ops_event').all<{ id: string }>()).results.map((r) => r.id)).toEqual(['new']);
    expect((await env.DB.prepare('SELECT id FROM cron_run').all<{ id: string }>()).results.map((r) => r.id)).toEqual(['c-new']);
  });
});

describe('GET /owner/health', () => {
  const get = async (e = { ...env, OWNER_DEV_EMAIL: 'boss@x.com', ACCESS_TEAM_DOMAIN: '' }) => {
    const res = await createOwnerApp().request('/owner/health', {}, e);
    expect(res.status).toBe(200);
    return (await res.json()) as {
      sources: Record<string, string>;
      recent: unknown[];
      cron: { name: string; lastRunAt: number; ok: boolean }[];
      push: { day: string; sent: number; failed: number }[];
      creditGuard: { capUsd: number; spentUsd: number; period: string; warn: boolean; warnShare: number };
    };
  };

  it('health colours: error 30 min ago is red, 5 h ago amber, 2 days ago green', async () => {
    const now = Date.now();
    await seedRows(env, {
      ops_event: [
        { id: 'a', at: now - 30 * 60_000, source: 'napster', kind: 'e' },
        { id: 'b', at: now - 5 * HOUR, source: 'clerk', kind: 'e' },
        { id: 'c', at: now - 2 * DAY, source: 'email', kind: 'e' },
        { id: 'push_failed:1', at: now - 10 * 60_000, source: 'fcm', kind: 'push_failed', status_code: 2 },
        { id: 'push_sent:1', at: now - 60_000, source: 'fcm', kind: 'push_sent', status_code: 4 },
      ],
    });
    const h = await get();
    expect(h.sources).toMatchObject({ napster: 'red', clerk: 'amber', email: 'green', fcm: 'green', api: 'green' });
    expect(h.recent).toHaveLength(3);
    expect(h.creditGuard).toMatchObject({ period: 'lifetime', warn: false, warnShare: 0.8 });
  });

  it('lists the latest cron run per job and daily push totals', async () => {
    const now = Date.now();
    await seedRows(env, {
      cron_run: [
        { id: 'r1', name: 'job', started_at: now - 2 * HOUR, ok: 0 },
        { id: 'r2', name: 'job', started_at: now - HOUR, ok: 1 },
      ],
    });
    await recordPushCounts(env, 4, 1, now);
    const h = await get();
    expect(h.cron).toEqual([{ name: 'job', lastRunAt: now - HOUR, ok: true }]);
    expect(h.push).toEqual([{ day: new Date(now).toISOString().slice(0, 10), sent: 4, failed: 1 }]);
  });
});
