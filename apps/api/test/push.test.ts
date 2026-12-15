import { describe, it, expect, vi, beforeEach } from 'vitest';
import { env } from 'cloudflare:workers';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { sendPush, resetFcmCache } from '../src/lib/fcm';
import { notifyUsers, type PushMessage, type PushSender } from '../src/services/notify';
import { finalizeSession } from '../src/services/finalize';
import { windowStart } from '../src/services/billing';
import { advanceCreating } from '../src/cron';
import { testVerify, testFetchProfile, authAs, seedRows } from './helpers';
import { NOW, MIN, fakeMeta, fakeNapster, world as finalizeWorld } from './finalizeWorld';

// ---- helpers ------------------------------------------------------------------------------------------------------

type Sent = { userIds: string[]; msg: PushMessage };
function spyPush(impl?: () => Promise<void>) {
  const sent: Sent[] = [];
  const push = vi.fn<PushSender>(async (_env, userIds, msg) => {
    sent.push({ userIds: [...userIds].sort(), msg });
    if (impl) await impl();
  });
  return { push, sent };
}

function napsterFake() {
  let n = 0;
  return {
    createConnection: vi.fn(async () => ({ token: `tok${++n}`, connectionId: `conn${n}` })),
    deleteConnection: vi.fn(async () => undefined),
    getCompanion: vi.fn(async () => ({ id: 'comp1', status: 'readyToUse' })),
    createAgent: vi.fn(async () => ({ id: `agent${++n}` })),
    patchAgent: vi.fn(async () => undefined),
    deleteAgent: vi.fn(async () => undefined),
  };
}

function setup(push?: PushSender, vars: Partial<Env> = {}) {
  const app = createApp({ verify: testVerify, fetchProfile: testFetchProfile, napster: napsterFake() as never, push });
  const e = { ...(env as Env), ...vars } as Env;
  return (path: string, init?: RequestInit) => app.request(path, init, e);
}
type Req = ReturnType<typeof setup>;
const call = (req: Req, user: string, method: string, path: string, body?: unknown) =>
  req(path, {
    method,
    headers: { ...authAs(user), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const tokens = async (where = '1 = 1', ...b: unknown[]) =>
  (await env.DB.prepare(`SELECT token, user_id, platform FROM push_token WHERE ${where} ORDER BY token`).bind(...b).all()).results;

const toB64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const b64urlJson = (part: string) => JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
const b64urlBytes = (part: string) => Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));

/** A throwaway RSA key and a service-account JSON around it (never a real key). */
async function testServiceAccount(email = 'push@test-project.iam.gserviceaccount.com') {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pkcs8 = (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer;
  const pem = `-----BEGIN PRIVATE KEY-----\n${toB64(pkcs8).replace(/(.{64})/g, '$1\n')}\n-----END PRIVATE KEY-----\n`;
  const json = JSON.stringify({ type: 'service_account', project_id: 'test-project', client_email: email, private_key: pem });
  return { json, publicKey: pair.publicKey };
}

type Captured = { url: string; init: RequestInit };
/** fetch fake: the token endpoint hands out `at-N`; message sends answer with `send(token)`. */
function fcmFetch(send: (token: string) => Response = () => Response.json({ name: 'projects/test-project/messages/1' })) {
  const calls: Captured[] = [];
  let n = 0;
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: `at-${++n}`, expires_in: 3600, token_type: 'Bearer' });
    const body = JSON.parse(String(init.body)) as { message: { token: string } };
    return send(body.message.token);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const unregistered = () =>
  Response.json(
    { error: { code: 404, status: 'NOT_FOUND', message: 'Requested entity was not found.', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } },
    { status: 404 },
  );

beforeEach(() => resetFcmCache());

// ---- PUT / DELETE /api/push-tokens --------------------------------------------------------------------------------

describe('push token routes', () => {
  it('PUT /api/push-tokens upserts for the caller', async () => {
    await seedRows(env, { user: [{ id: 'pt1', name: 'A', email: 'pt1@x', created_at: NOW }, { id: 'pt2', name: 'B', email: 'pt2@x', created_at: NOW }] });
    const req = setup();
    expect((await call(req, 'pt1', 'PUT', '/api/push-tokens', { token: 'tok-pt-a', platform: 'android' })).status).toBe(200);
    expect(await tokens('token = ?', 'tok-pt-a')).toEqual([{ token: 'tok-pt-a', user_id: 'pt1', platform: 'android' }]);
    // Same phone, someone else signs in: the token moves to them (one row per token).
    expect((await call(req, 'pt2', 'PUT', '/api/push-tokens', { token: 'tok-pt-a', platform: 'android' })).status).toBe(200);
    expect(await tokens('token = ?', 'tok-pt-a')).toEqual([{ token: 'tok-pt-a', user_id: 'pt2', platform: 'android' }]);
  });

  it('PUT validates the body', async () => {
    await seedRows(env, { user: [{ id: 'pt3', name: 'A', email: 'pt3@x', created_at: NOW }] });
    const req = setup();
    for (const b of [{}, { token: '', platform: 'android' }, { token: 'x', platform: 'ios' }, { token: 'x'.repeat(4097), platform: 'android' }]) {
      expect((await call(req, 'pt3', 'PUT', '/api/push-tokens', b)).status, JSON.stringify(b).slice(0, 40)).toBe(400);
    }
    expect(await tokens('user_id = ?', 'pt3')).toEqual([]);
  });

  it('a demo account never stores a token (a shared persona must not reach anyone’s phone)', async () => {
    await seedRows(env, { user: [{ id: 'pt4', name: 'Demo', email: 'pt4@x', created_at: NOW, is_demo: 1 }] });
    await seedRows(env, { push_token: [{ token: 'tok-pt-demo', user_id: 'someone-before', platform: 'android', updated_at: 1 }] });
    const req = setup();
    expect((await call(req, 'pt4', 'PUT', '/api/push-tokens', { token: 'tok-pt-demo', platform: 'android' })).status).toBe(200);
    expect(await tokens('token = ?', 'tok-pt-demo')).toEqual([]);
  });

  it('DELETE /api/push-tokens/:token removes only the caller’s own token', async () => {
    await seedRows(env, {
      user: [{ id: 'pt5', name: 'A', email: 'pt5@x', created_at: NOW }, { id: 'pt6', name: 'B', email: 'pt6@x', created_at: NOW }],
      push_token: [{ token: 'tok/pt:5', user_id: 'pt5', platform: 'android', updated_at: 1 }],
    });
    const req = setup();
    const path = `/api/push-tokens/${encodeURIComponent('tok/pt:5')}`;
    expect((await call(req, 'pt6', 'DELETE', path)).status).toBe(200);
    expect(await tokens('token = ?', 'tok/pt:5')).toHaveLength(1);
    expect((await call(req, 'pt5', 'DELETE', path)).status).toBe(200);
    expect(await tokens('token = ?', 'tok/pt:5')).toEqual([]);
  });
});

// ---- call started -------------------------------------------------------------------------------------------------

/** Family F (parents P, P2) with child C "Mia", home-cared by nanny N "Nina Rivera"; approved avatar av (P). */
async function family(p: string, opts: { notifyOnStart?: 0 | 1 } = {}) {
  const id = (s: string) => `${p}${s}`;
  await seedRows(env, {
    user: [
      { id: id('P'), name: 'Pat Doe', email: `${id('P')}@x`, created_at: NOW },
      { id: id('P2'), name: 'Sam Doe', email: `${id('P2')}@x`, created_at: NOW },
      { id: id('N'), name: 'Nina Rivera', email: `${id('N')}@x`, created_at: NOW },
      { id: id('T'), name: 'Tina Teacher', email: `${id('T')}@x`, created_at: NOW },
    ],
    family: [{ id: id('F'), created_at: 1 }],
    family_member: [
      { family_id: id('F'), user_id: id('P'), role: 'parent' },
      { family_id: id('F'), user_id: id('P2'), role: 'parent' },
    ],
    child: [{ id: id('C'), family_id: id('F'), name: 'Mia', birthday: '2022-03-01' }],
    org: [{ id: id('A'), name: 'Sunny Days', status: 'approved' }],
    org_member: [{ org_id: id('A'), user_id: id('T'), role: 'teacher' }],
    classroom: [{ id: id('A1'), org_id: id('A'), name: 'A1' }],
    classroom_staff: [{ classroom_id: id('A1'), user_id: id('T') }],
    classroom_child: [{ classroom_id: id('A1'), child_id: id('C') }],
    connection: [
      { id: id('cnN'), child_id: id('C'), kind: 'home', caregiver_user_id: id('N'), transcript_access: 0 },
      { id: id('cnA'), child_id: id('C'), kind: 'daycare', org_id: id('A'), transcript_access: 0 },
    ],
    avatar: [{ id: id('av'), user_id: id('P'), status: 'approved', napster_agent_id: 'ag', parent_title: 'Mommy', created_at: NOW }],
    ...(opts.notifyOnStart === undefined
      ? {}
      : { child_rules: [{ child_id: id('C'), max_call_min: 10, calls_per_day: null, notify_on_start: opts.notifyOnStart }] }),
  });
  return { id, body: { childId: id('C'), avatarId: id('av'), reason: 'missing_parent' } };
}

describe('call started', () => {
  it('call start notifies both parents when notify_on_start, none when off', async () => {
    const on = await family('pcs1', { notifyOnStart: 1 });
    const a = spyPush();
    const res = await call(setup(a.push), on.id('N'), 'POST', '/api/sessions', on.body);
    expect(res.status).toBe(200);
    const { sessionId } = (await res.json()) as { sessionId: string };
    expect(a.sent).toEqual([
      {
        userIds: [on.id('P'), on.id('P2')].sort(),
        msg: { title: 'EverThere', body: 'Nina Rivera started a call with Mia', data: { route: '/parent', kind: 'call_started', sessionId } },
      },
    ]);

    const off = await family('pcs2', { notifyOnStart: 0 });
    const b = spyPush();
    expect((await call(setup(b.push), off.id('N'), 'POST', '/api/sessions', off.body)).status).toBe(200);
    expect(b.push).not.toHaveBeenCalled();
  });

  it('notifies by default when the child has no rules row', async () => {
    const w = await family('pcs3');
    const s = spyPush();
    expect((await call(setup(s.push), w.id('N'), 'POST', '/api/sessions', w.body)).status).toBe(200);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.userIds).toEqual([w.id('P'), w.id('P2')].sort());
  });

  it('a daycare call notifies no one', async () => {
    const w = await family('pcs4');
    const s = spyPush();
    expect((await call(setup(s.push), w.id('T'), 'POST', '/api/sessions', w.body)).status).toBe(200);
    expect(s.push).not.toHaveBeenCalled();
  });

  it('a parent who starts the call is not told about it; the other parent is', async () => {
    const w = await family('pcs5');
    await seedRows(env, { connection: [{ id: w.id('cnP'), child_id: w.id('C'), kind: 'home', caregiver_user_id: w.id('P2'), transcript_access: 0 }] });
    const s = spyPush();
    expect((await call(setup(s.push), w.id('P2'), 'POST', '/api/sessions', w.body)).status).toBe(200);
    expect(s.sent.map((x) => x.userIds)).toEqual([[w.id('P')]]);
  });

  it('a failing push never breaks the call start', async () => {
    const w = await family('pcs6');
    const s = spyPush(async () => {
      throw new Error('fcm down');
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await call(setup(s.push), w.id('N'), 'POST', '/api/sessions', w.body);
    expect(res.status).toBe(200);
    expect(s.push).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });
});

// ---- avatar ready -------------------------------------------------------------------------------------------------

describe('avatar ready', () => {
  it('avatar ready notifies the owner', async () => {
    await seedRows(env, {
      user: [{ id: 'par1', name: 'Pat Doe', email: 'par1@x', created_at: NOW }],
      avatar: [{
        id: 'par1av', user_id: 'par1', status: 'creating', napster_companion_id: 'comp1', voice_id: 'coral', parent_title: 'Mommy', created_at: NOW,
      }],
    });
    const s = spyPush();
    const req = setup(s.push, { NAPSTER_FLAG_FUNCTION_ID: 'fn1' });
    const g = await req('/api/avatars/par1av', { headers: authAs('par1') });
    expect(((await g.json()) as { status: string }).status).toBe('ready');
    expect(s.sent).toEqual([
      { userIds: ['par1'], msg: { title: 'EverThere', body: 'Your avatar is ready. Try a test call.', data: { route: '/parent/avatar', kind: 'avatar_ready', avatarId: 'par1av' } } },
    ]);
    // Polling a ready avatar again does not repeat it.
    await req('/api/avatars/par1av', { headers: authAs('par1') });
    expect(s.push).toHaveBeenCalledTimes(1);
  });

  it('the cron sweep that makes an avatar ready notifies the owner too', async () => {
    await seedRows(env, {
      user: [{ id: 'par3', name: 'Pat Doe', email: 'par3@x', created_at: NOW }],
      avatar: [{
        id: 'par3av', user_id: 'par3', status: 'creating', napster_companion_id: 'comp1', voice_id: 'coral', parent_title: 'Mommy', created_at: NOW,
      }],
    });
    const s = spyPush();
    await advanceCreating(env as Env, napsterFake() as never, s.push);
    expect(s.sent.filter((x) => x.userIds.includes('par3'))).toHaveLength(1);
  });

  it('a failed avatar notifies no one', async () => {
    await seedRows(env, {
      user: [{ id: 'par2', name: 'Pat Doe', email: 'par2@x', created_at: NOW }],
      avatar: [{
        id: 'par2av', user_id: 'par2', status: 'creating', napster_companion_id: 'comp1', voice_id: 'coral', parent_title: 'Mommy', created_at: NOW - 2 * 60 * MIN,
      }],
    });
    const s = spyPush();
    const app = createApp({
      verify: testVerify,
      fetchProfile: testFetchProfile,
      napster: { ...napsterFake(), getCompanion: vi.fn(async () => ({ id: 'comp1', status: 'failed' })) } as never,
      push: s.push,
    });
    await app.request('/api/avatars/par2av', { headers: authAs('par2') }, env);
    expect(s.push).not.toHaveBeenCalled();
  });
});

// ---- summaries, flags, usage ------------------------------------------------------------------------------------

describe('summary, flag and usage pushes', () => {
  it('a finalized child session pushes the summary to both parents', async () => {
    const w = await finalizeWorld('pfs1', { s: { ended_at: NOW - MIN } });
    const s = spyPush();
    expect(await finalizeSession(env as Env, w.id('s'), { napster: fakeNapster(), meta: fakeMeta(), ai: null, push: s.push })).toBe('done');
    const summary = s.sent.find((x) => x.msg.data?.kind === 'summary');
    expect(summary).toMatchObject({
      userIds: [w.id('P'), w.id('P2')].sort(),
      msg: { title: '💛 Mia\'s comfort session', data: { route: `/parent/sessions/${w.id('s')}`, sessionId: w.id('s') } },
    });
    expect(summary!.msg.body).toContain('Twinkle');
  });

  it('a post-call flag pushes the heads up to parents and the daycare admin', async () => {
    const w = await finalizeWorld('pfs2', { s: { ended_at: NOW - MIN } });
    const s = spyPush();
    const meta = fakeMeta({ summary: 'A calm chat.', moodSignal: 'same', flags: [{ category: 'injury', quote: 'My knee hurts!', severity: 'medium' }] });
    await finalizeSession(env as Env, w.id('s'), { napster: fakeNapster(), meta, ai: null, push: s.push });
    const flag = s.sent.find((x) => x.msg.data?.kind === 'flag');
    expect(flag).toMatchObject({
      userIds: [w.id('AD'), w.id('P'), w.id('P2')].sort(),
      msg: { title: '⚑ Heads up about Mia Doe', body: 'My knee hurts!', data: { route: `/parent/sessions/${w.id('s')}` } },
    });
  });

  it('the 80% usage alert is pushed once per window', async () => {
    const w = await finalizeWorld('pfs3', { s: { org_id: null, caregiver_user_id: 'pfs3P', ended_at: NOW - MIN } });
    const f = w.id('F');
    const anchor = NOW - 10 * 24 * 60 * MIN;
    await seedRows(env, {
      family_subscription: [{ family_id: f, status: 'active', is_trial: 0, product_id: 'everthere_family:monthly', updated_at: 1, sub_started_at: anchor, period_end: NOW + 20 * 24 * 60 * MIN }],
    });
    await seedRows(env, { usage_entry: [{ session_id: 'pfs3-old', family_id: f, seconds: 9400, window_start: windowStart(anchor, NOW), included_s: 12000, created_at: 1 }] });
    const s = spyPush();
    await finalizeSession(env as Env, w.id('s'), { napster: fakeNapster(), meta: fakeMeta(), ai: null, push: s.push });
    const usage = s.sent.filter((x) => x.msg.data?.kind === 'usage');
    expect(usage).toEqual([
      { userIds: [w.id('P'), w.id('P2')].sort(), msg: { title: 'Minutes running low', body: '160 of 200 minutes used this month.', data: { route: '/parent/plan', kind: 'usage' } } },
    ]);
  });
});

// ---- notifyUsers / FCM --------------------------------------------------------------------------------------------

describe('notifyUsers', () => {
  it('is a quiet no-op without FCM_SERVICE_ACCOUNT', async () => {
    await seedRows(env, { push_token: [{ token: 'tok-nu-0', user_id: 'nu0', platform: 'android', updated_at: 1 }] });
    const { fetch } = fcmFetch();
    const e = { ...(env as Env), FCM_SERVICE_ACCOUNT: undefined } as Env;
    await notifyUsers(e, ['nu0'], { title: 't', body: 'b' }, { fetch });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('an unregistered token reported by FCM is deleted', async () => {
    const sa = await testServiceAccount();
    await seedRows(env, {
      push_token: [
        { token: 'tok-nu-good', user_id: 'nu1', platform: 'android', updated_at: 1 },
        { token: 'tok-nu-gone', user_id: 'nu1', platform: 'android', updated_at: 1 },
        { token: 'tok-nu-bad', user_id: 'nu2', platform: 'android', updated_at: 1 },
        { token: 'tok-nu-other', user_id: 'nu3', platform: 'android', updated_at: 1 },
      ],
    });
    const { fetch, calls } = fcmFetch((t) =>
      t === 'tok-nu-gone'
        ? unregistered()
        : t === 'tok-nu-bad'
          ? Response.json(
              { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'The registration token is not a valid FCM registration token', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'INVALID_ARGUMENT' }] } },
              { status: 400 },
            )
          : Response.json({ name: 'ok' }),
    );
    const e = { ...(env as Env), FCM_SERVICE_ACCOUNT: sa.json } as Env;
    await notifyUsers(e, ['nu1', 'nu2'], { title: 't', body: 'b', data: { route: '/parent' } }, { fetch });
    expect(calls.filter((c) => c.url.includes('messages:send'))).toHaveLength(3);
    expect((await tokens("token IN ('tok-nu-good', 'tok-nu-gone', 'tok-nu-bad', 'tok-nu-other')")).map((r) => r.token)).toEqual(['tok-nu-good', 'tok-nu-other']);
  });

  it('a bare 404 (e.g. a wrong project) keeps the token; SENDER_ID_MISMATCH and NOT_FOUND about the token delete it', async () => {
    const sa = await testServiceAccount();
    await seedRows(env, {
      push_token: [
        { token: 'tok-nf-bare', user_id: 'nf1', platform: 'android', updated_at: 1 },
        { token: 'tok-nf-sender', user_id: 'nf1', platform: 'android', updated_at: 1 },
        { token: 'tok-nf-token', user_id: 'nf1', platform: 'android', updated_at: 1 },
      ],
    });
    const { fetch } = fcmFetch((t) =>
      t === 'tok-nf-bare'
        ? Response.json({ error: { code: 404, status: 'NOT_FOUND', message: 'Requested entity was not found.' } }, { status: 404 })
        : t === 'tok-nf-sender'
          ? Response.json(
              { error: { code: 403, status: 'PERMISSION_DENIED', message: 'SenderId mismatch', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'SENDER_ID_MISMATCH' }] } },
              { status: 403 },
            )
          : Response.json({ error: { code: 404, status: 'NOT_FOUND', message: 'The registration token is not registered' } }, { status: 404 }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await notifyUsers({ ...(env as Env), FCM_SERVICE_ACCOUNT: sa.json } as Env, ['nf1'], { title: 't', body: 'b' }, { fetch });
    warn.mockRestore();
    expect((await tokens('user_id = ?', 'nf1')).map((r) => r.token)).toEqual(['tok-nf-bare']);
  });

  it('a server error keeps the token', async () => {
    const sa = await testServiceAccount();
    await seedRows(env, { push_token: [{ token: 'tok-nu-500', user_id: 'nu5', platform: 'android', updated_at: 1 }] });
    const { fetch } = fcmFetch(() => Response.json({ error: { code: 500, status: 'INTERNAL', message: 'oops' } }, { status: 500 }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await notifyUsers({ ...(env as Env), FCM_SERVICE_ACCOUNT: sa.json } as Env, ['nu5'], { title: 't', body: 'b' }, { fetch });
    expect(await tokens('token = ?', 'tok-nu-500')).toHaveLength(1);
    // Logs never carry the token.
    expect(JSON.stringify(warn.mock.calls)).not.toContain('tok-nu-500');
    warn.mockRestore();
  });

  it('never throws (a broken service account is logged, not raised)', async () => {
    await seedRows(env, { push_token: [{ token: 'tok-nu-x', user_id: 'nu6', platform: 'android', updated_at: 1 }] });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { fetch } = fcmFetch();
    await expect(notifyUsers({ ...(env as Env), FCM_SERVICE_ACCOUNT: '{not json' } as Env, ['nu6'], { title: 't', body: 'b' }, { fetch })).resolves.toBeUndefined();
    expect(JSON.stringify(err.mock.calls)).not.toContain('tok-nu-x');
    err.mockRestore();
  });
});

describe('push counters', () => {
  it('notifyUsers counts one ok and one failed send into push_sent / push_failed', async () => {
    await env.DB.prepare("DELETE FROM ops_event WHERE source = 'fcm'").run();
    await seedRows(env, {
      push_token: [
        { token: 'tok-pc-ok', user_id: 'pc1', platform: 'android', updated_at: 1 },
        { token: 'tok-pc-bad', user_id: 'pc1', platform: 'android', updated_at: 1 },
      ],
    });
    const sa = await testServiceAccount();
    const { fetch } = fcmFetch((t) => (t === 'tok-pc-ok' ? Response.json({ name: 'm' }) : Response.json({ error: { code: 500, status: 'INTERNAL' } }, { status: 500 })));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await notifyUsers({ ...(env as Env), FCM_SERVICE_ACCOUNT: sa.json } as Env, ['pc1'], { title: 't', body: 'b' }, { fetch });
    warn.mockRestore();
    const rows = (await env.DB.prepare("SELECT kind, status_code FROM ops_event WHERE source = 'fcm' ORDER BY kind").all<{ kind: string; status_code: number }>()).results;
    expect(rows).toEqual([{ kind: 'push_failed', status_code: 1 }, { kind: 'push_sent', status_code: 1 }]);
  });
});

describe('fcm.sendPush', () => {
  it("fcm.sendPush builds a JWT with the service account's client_email as iss", async () => {
    const sa = await testServiceAccount('sender@test-project.iam.gserviceaccount.com');
    const { fetch, calls } = fcmFetch();
    const out = await sendPush({ FCM_SERVICE_ACCOUNT: sa.json }, ['tok-a'], { title: 'Hi', body: 'There', data: { route: '/parent' } }, { fetch });
    expect(out).toEqual({ invalid: [] });

    const tokenCall = calls.find((c) => c.url === 'https://oauth2.googleapis.com/token')!;
    expect(tokenCall.init.method).toBe('POST');
    const form = new URLSearchParams(String(tokenCall.init.body));
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const jwt = form.get('assertion')!;
    const [h, p, sig] = jwt.split('.') as [string, string, string];
    expect(b64urlJson(h)).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = b64urlJson(p);
    expect(claims).toMatchObject({
      iss: 'sender@test-project.iam.gserviceaccount.com',
      sub: 'sender@test-project.iam.gserviceaccount.com',
      aud: 'https://oauth2.googleapis.com/token',
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
    });
    expect((claims.exp as number) - (claims.iat as number)).toBe(3600);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', sa.publicKey, b64urlBytes(sig), new TextEncoder().encode(`${h}.${p}`));
    expect(ok).toBe(true);

    const send = calls.find((c) => c.url.includes('messages:send'))!;
    expect(send.url).toBe('https://fcm.googleapis.com/v1/projects/test-project/messages:send');
    expect(new Headers(send.init.headers).get('Authorization')).toBe('Bearer at-1');
    expect(JSON.parse(String(send.init.body))).toEqual({
      message: { token: 'tok-a', notification: { title: 'Hi', body: 'There' }, data: { route: '/parent' }, android: { priority: 'high' } },
    });
  });

  it('caches the access token across sends and reports invalid tokens', async () => {
    const sa = await testServiceAccount();
    const { fetch, calls } = fcmFetch((t) => (t === 'gone' ? unregistered() : Response.json({ name: 'ok' })));
    await sendPush({ FCM_SERVICE_ACCOUNT: sa.json }, ['a'], { title: 't', body: 'b' }, { fetch });
    const out = await sendPush({ FCM_SERVICE_ACCOUNT: sa.json }, ['b', 'gone'], { title: 't', body: 'b' }, { fetch });
    expect(out).toEqual({ invalid: ['gone'] });
    expect(calls.filter((c) => c.url === 'https://oauth2.googleapis.com/token')).toHaveLength(1);
  });

  it('refreshes the access token once it is about to expire', async () => {
    const sa = await testServiceAccount();
    const { fetch, calls } = fcmFetch();
    let t = 1_000_000;
    await sendPush({ FCM_SERVICE_ACCOUNT: sa.json }, ['a'], { title: 't', body: 'b' }, { fetch, now: () => t });
    t += 3600_000 - 30_000; // inside the last minute of the hour
    await sendPush({ FCM_SERVICE_ACCOUNT: sa.json }, ['a'], { title: 't', body: 'b' }, { fetch, now: () => t });
    expect(calls.filter((c) => c.url === 'https://oauth2.googleapis.com/token')).toHaveLength(2);
  });
});
