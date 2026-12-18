import { describe, it, expect, vi, afterEach } from 'vitest';
import { env } from 'cloudflare:workers';
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import type { Env } from '../src/env';
import { runCron, scheduled, type CronDeps } from '../src/cron';
import { seedRows } from './helpers';
import { GOOD_SUMMARY, MIN, NOW, all, fakeMeta, fakeNapster, sessionRow, world } from './finalizeWorld';

const EVERY_2 = '*/2 * * * *';
const DAILY_8 = '0 8 * * *';

afterEach(async () => {
  await env.DB.prepare('UPDATE credit_guard SET spent_usd = 0 WHERE id = 1').run();
});

const deps = (over: Partial<CronDeps> = {}): CronDeps => ({ napster: fakeNapster() as never, meta: fakeMeta(), ai: null, ...over });

/** env whose DB throws when preparing SQL that contains `match`. */
function envThrowingOn(match: string): Env {
  const real = env.DB;
  const DB = new Proxy(real, {
    get(t, p) {
      if (p === 'prepare') return (sql: string) => {
        if (sql.includes(match)) throw new Error(`boom: ${match}`);
        return t.prepare(sql);
      };
      const v = Reflect.get(t, p);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  return { ...(env as Env), DB } as Env;
}

async function seedCronWorld(p: string) {
  const { id } = await world(p, {
    s: { started_at: NOW - 12 * MIN, status: 'started' }, // over the cap: must be ended
    st: { started_at: NOW - 30 * MIN, ended_at: NOW - 3 * MIN, status: 'closed' }, // ended 3 min ago, no summary
  });
  await seedRows(env as Env, {
    comfort_session: [
      // Fresh live session: untouched.
      { id: id('fresh'), napster_session_id: id('fconn'), child_id: id('C'), avatar_id: id('av'), caregiver_user_id: id('T'), started_at: NOW - 5 * MIN, status: 'started', kind: 'child' },
      // Ended 1 minute ago: too early for the sweep (the webhook should get it).
      { id: id('recent'), napster_session_id: id('rconn'), child_id: id('C'), avatar_id: id('av'), caregiver_user_id: id('T'), started_at: NOW - 6 * MIN, ended_at: NOW - 1 * MIN, status: 'closed', kind: 'child' },
    ],
    avatar: [{ id: id('avc'), user_id: id('P'), status: 'creating', napster_companion_id: id('comp'), created_at: NOW }],
    comfort_plan: [
      { child_id: id('C'), avatar_id: id('av'), parent_title: 'Mommy', today_note: 'old', today_note_expires_at: NOW - 1000 },
      { child_id: id('C'), avatar_id: id('avc'), parent_title: 'Mommy', today_note: 'still valid', today_note_expires_at: NOW + 3_600_000 },
    ],
  });
  return { id };
}

const plan = (childId: string, avatarId: string) =>
  env.DB.prepare('SELECT today_note, today_note_expires_at FROM comfort_plan WHERE child_id = ? AND avatar_id = ?').bind(childId, avatarId).first();

describe('cron */2', () => {
  it('ends a 12-minute-old session and calls deleteConnection (Review Focus 2)', async () => {
    const { id } = await seedCronWorld('c2');
    const d = deps();
    await runCron(EVERY_2, env as Env, d);
    expect(d.napster!.deleteConnection).toHaveBeenCalledWith(id('conn'));
    const s = (await sessionRow(id('s')))!;
    expect(s.status).toBe('closed');
    expect(s.ended_reason).toBe('cap');
    expect(s.ended_at).toBeGreaterThanOrEqual(NOW);
    const fresh = (await sessionRow(id('fresh')))!;
    expect(fresh.status).toBe('started');
    expect(fresh.ended_at).toBeNull();
    expect(d.napster!.deleteConnection).not.toHaveBeenCalledWith(id('fconn'));
  });

  it('still ends the session when deleteConnection fails', async () => {
    const { id } = await seedCronWorld('cd');
    const n = fakeNapster();
    n.deleteConnection.mockRejectedValue(new Error('gone'));
    await runCron(EVERY_2, env as Env, deps({ napster: n as never }));
    expect((await sessionRow(id('s')))!.ended_reason).toBe('cap');
  });

  it('clears an expired today note and keeps a valid one', async () => {
    const { id } = await seedCronWorld('cn');
    await runCron(EVERY_2, env as Env, deps());
    expect(await plan(id('C'), id('av'))).toEqual({ today_note: null, today_note_expires_at: null });
    expect((await plan(id('C'), id('avc')))!.today_note).toBe('still valid');
  });

  it('finalizes sessions ended more than 2 minutes ago without a summary, not recent ones', async () => {
    const { id } = await seedCronWorld('cf');
    const d = deps();
    await runCron(EVERY_2, env as Env, d);
    expect((await sessionRow(id('st')))!.summary).toBe(GOOD_SUMMARY.summary);
    expect((await sessionRow(id('recent')))!.summary).toBeNull();
    expect(d.napster!.getSession).not.toHaveBeenCalledWith(id('rconn'));
  });

  it('advances avatars stuck in creating', async () => {
    const { id } = await seedCronWorld('ca');
    const d = deps();
    await runCron(EVERY_2, env as Env, d);
    expect(d.napster!.getCompanion).toHaveBeenCalledWith(id('comp'));
  });

  it('each step is isolated: a failing finalize sweep does not stop the others', async () => {
    const { id } = await seedCronWorld('ci');
    const d = deps();
    await runCron(EVERY_2, envThrowingOn('summary IS NULL'), d);
    expect((await sessionRow(id('s')))!.ended_reason).toBe('cap');
    expect(d.napster!.getCompanion).toHaveBeenCalledWith(id('comp'));
    expect((await plan(id('C'), id('av')))!.today_note).toBeNull();
  });

  it('each step is isolated: a failing cap sweep does not stop the others', async () => {
    const { id } = await seedCronWorld('cj');
    const d = deps();
    await runCron(EVERY_2, envThrowingOn("ended_reason = 'cap'"), d);
    expect((await sessionRow(id('s')))!.ended_at).toBeNull();
    expect((await sessionRow(id('st')))!.summary).toBe(GOOD_SUMMARY.summary);
    expect(d.napster!.getCompanion).toHaveBeenCalledWith(id('comp'));
    expect((await plan(id('C'), id('av')))!.today_note).toBeNull();
  });

  it('does not run the demo reset', async () => {
    const resetDemoWorld = vi.fn(async () => {});
    await runCron(EVERY_2, env as Env, deps({ resetDemoWorld }));
    expect(resetDemoWorld).not.toHaveBeenCalled();
  });
});

describe('cron 0 8 * * *', () => {
  it.each([undefined, '0', ''])('skips the demo reset unless DEMO_ENABLED is "1" (got %j)', async (flag) => {
    const resetDemoWorld = vi.fn(async () => {});
    await runCron(DAILY_8, { ...env, DEMO_ENABLED: flag } as Env, deps({ resetDemoWorld }));
    expect(resetDemoWorld).not.toHaveBeenCalled();
  });

  it.each([undefined, '1'])('finds cleanup candidates every day, with or without the demo (DEMO_ENABLED %j)', async (flag) => {
    const before = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM cron_run WHERE name = 'findCleanupCandidates'`).first<{ n: number }>())!.n;
    await runCron(DAILY_8, { ...env, DEMO_ENABLED: flag } as Env, deps({ resetDemoWorld: vi.fn(async () => {}) }));
    const after = await env.DB.prepare(`SELECT COUNT(*) AS n, MAX(ok) AS ok FROM cron_run WHERE name = 'findCleanupCandidates'`).first<{ n: number; ok: number }>();
    expect(after!.n).toBe(before + 1);
    expect(after!.ok).toBe(1);
  });

  it.each([undefined, '0', '1'])('prunes old rate-limit windows every day on every stack (DEMO_ENABLED %j)', async (flag) => {
    const now = Date.now();
    const key = `cron-prune-${String(flag)}`;
    await env.DB.batch([
      env.DB.prepare('INSERT INTO rate_limit (key, window_start, count) VALUES (?, ?, 1)').bind(`${key}:old`, now - 3 * 86_400_000),
      env.DB.prepare('INSERT INTO rate_limit (key, window_start, count) VALUES (?, ?, 1)').bind(`${key}:new`, now - 60_000),
    ]);
    await runCron(DAILY_8, { ...env, DEMO_ENABLED: flag } as Env, deps({ resetDemoWorld: vi.fn(async () => {}) }));
    const left = await env.DB.prepare('SELECT key FROM rate_limit WHERE key LIKE ? ORDER BY key').bind(`${key}:%`).all<{ key: string }>();
    expect(left.results.map((r) => r.key)).toEqual([`${key}:new`]);
    expect(await env.DB.prepare(`SELECT MAX(ok) AS ok FROM cron_run WHERE name = 'pruneRateLimits'`).first<{ ok: number }>()).toEqual({ ok: 1 });
  });

  it('runs the demo reset and the cleanup scan, and nothing from the sweep', async () => {
    const { id } = await seedCronWorld('c8');
    const resetDemoWorld = vi.fn(async () => {});
    const d = deps({ resetDemoWorld });
    await runCron(DAILY_8, { ...env, DEMO_ENABLED: '1' } as Env, d);
    expect(resetDemoWorld).toHaveBeenCalledTimes(1);
    expect(d.napster!.deleteConnection).not.toHaveBeenCalled();
    expect((await sessionRow(id('s')))!.ended_at).toBeNull();
  });
});

describe('scheduled()', () => {
  it('runs the sweep under ctx.waitUntil', async () => {
    const { id } = await seedCronWorld('cs');
    const ctx = createExecutionContext();
    await scheduled(createScheduledController({ cron: EVERY_2, scheduledTime: NOW }), env as Env, ctx, deps());
    await waitOnExecutionContext(ctx);
    expect((await sessionRow(id('s')))!.ended_reason).toBe('cap');
  });
});

describe('alert rows from the cron finalize', () => {
  it('test session finalized by the cron alerts the owner only', async () => {
    const { id } = await seedCronWorld('co');
    await runCron(EVERY_2, env as Env, deps());
    expect((await all('SELECT user_id, title FROM alert WHERE ref_id = ?', id('st')))).toEqual([
      { user_id: id('P'), title: 'Your test call is ready to review' },
    ]);
  });
});

describe('capOverdue with a per-call length', () => {
  it('ends a session 60s after its max_call_ms, not before', async () => {
    const { id } = await world('cm', {
      s: { started_at: NOW - 6 * MIN - 30_000, status: 'started', max_call_ms: 5 * MIN }, // 5 min + 60s = 6 min: over
      st: { started_at: NOW - 5 * MIN - 30_000, status: 'active', max_call_ms: 5 * MIN }, // 30s short of the cap: kept
    });
    // A test session has no rule; null max_call_ms falls back to the 10 min default (+60s).
    await seedRows(env as Env, {
      comfort_session: [
        { id: id('old'), napster_session_id: id('oc'), child_id: id('C'), avatar_id: id('av'), caregiver_user_id: id('T'), started_at: NOW - 10 * MIN - 30_000, status: 'started', kind: 'child' },
      ],
    });
    const d = deps();
    await runCron(EVERY_2, env as Env, d);
    const s = (await sessionRow(id('s')))!;
    expect(s.ended_reason).toBe('cap');
    expect(s.duration_s).toBeLessThanOrEqual(300);
    expect((await sessionRow(id('st')))!.ended_at).toBeNull();
    expect((await sessionRow(id('old')))!.ended_at).toBeNull();
  });
});

describe('stale uploads in the sweep', () => {
  it('deletes incomplete upload rows older than 24h and keeps newer ones', async () => {
    const old = Date.now() - 25 * 3_600_000;
    await seedRows(env as Env, {
      upload: [
        { id: 'cron-up-old', user_id: 'u', key: 'avatar-video/u/x.mp4', r2_upload_id: 'gone', purpose: 'avatar-video', created_at: old },
        { id: 'cron-up-new', user_id: 'u', key: 'avatar-video/u/y.mp4', r2_upload_id: 'gone', purpose: 'avatar-video', created_at: Date.now() },
      ],
    });
    await runCron(EVERY_2, env as Env, deps());
    const ids = (await env.DB.prepare("SELECT id FROM upload WHERE id LIKE 'cron-up-%'").all<{ id: string }>()).results.map((r) => r.id);
    expect(ids).toEqual(['cron-up-new']); // abort errors on the unknown R2 upload are tolerated
  });
});

describe('raw avatar files in the sweep (Task 14)', () => {
  it('cron deletes the raw video and voice after raw_delete_after; the display photo stays', async () => {
    const past = Date.now() - 1000;
    const future = Date.now() + 3_600_000;
    const keys = {
      video: 'avatar-video/rawu/AAAAAAAAAAAAAAAAAAAAA.mp4',
      photo: 'avatar/rawu/BBBBBBBBBBBBBBBBBBBBB.jpg',
      voice: 'avatar-voice/rawu/CCCCCCCCCCCCCCCCCCCCC.m4a',
      keepVideo: 'avatar-video/rawk/DDDDDDDDDDDDDDDDDDDDD.mp4',
      keepPhoto: 'avatar/rawk/EEEEEEEEEEEEEEEEEEEEE.jpg',
    };
    for (const k of Object.values(keys)) await env.MEDIA.put(k, new Uint8Array([1]));
    await seedRows(env as Env, {
      avatar: [
        { id: 'raw.due', user_id: 'rawu', status: 'approved', kind: 'video', source_video_key: keys.video, photo_key: keys.photo, raw_delete_after: past, created_at: NOW },
        { id: 'raw.due2', user_id: 'rawu', status: 'approved', kind: 'photo_voice', source_voice_key: keys.voice, raw_delete_after: past, created_at: NOW },
        { id: 'raw.later', user_id: 'rawk', status: 'approved', kind: 'video', source_video_key: keys.keepVideo, photo_key: keys.keepPhoto, raw_delete_after: future, created_at: NOW },
      ],
      upload: [{ id: 'raw.up', user_id: 'rawu', key: keys.video, purpose: 'avatar-video', created_at: NOW, completed_at: NOW }],
    });
    await runCron(EVERY_2, env as Env, deps());
    expect(await env.MEDIA.get(keys.video)).toBeNull();
    expect(await env.MEDIA.get(keys.voice)).toBeNull();
    expect(await env.MEDIA.get(keys.photo)).not.toBeNull(); // the face parents and caregivers see
    expect(await env.MEDIA.get(keys.keepVideo)).not.toBeNull();
    expect(await env.MEDIA.get(keys.keepPhoto)).not.toBeNull();
    const rows = await all("SELECT id, photo_key, source_video_key, source_voice_key, raw_delete_after, status FROM avatar WHERE id LIKE 'raw.%' ORDER BY id");
    expect(rows).toEqual([
      { id: 'raw.due', photo_key: keys.photo, source_video_key: null, source_voice_key: null, raw_delete_after: null, status: 'approved' },
      { id: 'raw.due2', photo_key: null, source_video_key: null, source_voice_key: null, raw_delete_after: null, status: 'approved' },
      { id: 'raw.later', photo_key: keys.keepPhoto, source_video_key: keys.keepVideo, source_voice_key: null, raw_delete_after: future, status: 'approved' },
    ]);
    expect(await all("SELECT id FROM upload WHERE id = 'raw.up'")).toEqual([]);
  });
});

describe('deferred avatar retirement in the sweep (Task 14 fix round)', () => {
  it('deletes a retired avatar once no live call uses it, and moves its history to the approved one', async () => {
    await seedRows(env as Env, {
      avatar: [
        { id: 'ret.old', user_id: 'retu', status: 'retired', napster_agent_id: 'ret.agent', napster_companion_id: 'ret.comp', created_at: NOW - 1000 },
        { id: 'ret.new', user_id: 'retu', status: 'approved', created_at: NOW },
        { id: 'ret.busy', user_id: 'retb', status: 'retired', napster_agent_id: 'retb.agent', created_at: NOW - 1000 },
        { id: 'ret.bnew', user_id: 'retb', status: 'approved', created_at: NOW },
      ],
      comfort_session: [
        { id: 'ret.s', avatar_id: 'ret.old', caregiver_user_id: 'retu', started_at: NOW - 60_000, ended_at: NOW - 1000, status: 'closed', kind: 'test' },
        { id: 'ret.live', avatar_id: 'ret.busy', caregiver_user_id: 'retb', started_at: Date.now(), status: 'active', kind: 'test' },
      ],
    });
    const d = deps();
    await runCron(EVERY_2, env as Env, d);
    expect(d.napster!.deleteAgent).toHaveBeenCalledWith('ret.agent');
    expect(d.napster!.deleteCompanion).toHaveBeenCalledWith('ret.comp');
    expect(d.napster!.deleteAgent).not.toHaveBeenCalledWith('retb.agent');
    expect(await all("SELECT id FROM avatar WHERE id LIKE 'ret.%' ORDER BY id")).toEqual([{ id: 'ret.bnew' }, { id: 'ret.busy' }, { id: 'ret.new' }]);
    expect(await all("SELECT avatar_id FROM comfort_session WHERE id = 'ret.s'")).toEqual([{ avatar_id: 'ret.new' }]);
  });
});
