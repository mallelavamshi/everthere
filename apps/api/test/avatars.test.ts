import { describe, it, expect, vi, beforeEach } from 'vitest';
import { env } from 'cloudflare:workers';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { NapsterError } from '../src/napster/client';
import { agentProviderSettings, companionReadiness, finishDeferredRetirements } from '../src/services/avatars';
import { makeMediaKey, makeUploadKey } from '../src/lib/mediaKeys';
import { testClientId, twinClientId } from '../src/lib/clientIds';
import { testVerify, testFetchProfile, authAs, seedRows } from './helpers';

const NOW = Date.now();
const u = (id: string, name: string) => ({ id, name, email: `${id}@x`, created_at: NOW });
const errCode = async (res: Response) => ((await res.json()) as { error?: { code: string } }).error?.code;

type Fake = ReturnType<typeof fake>;
// Each fake numbers its agents and companions from 1. Real ids are unique, and the agent-in-use check relies on that,
// so earlier tests' avatars (which reuse agent1, comp1) must not linger.
beforeEach(async () => {
  await env.DB.prepare(`DELETE FROM avatar WHERE napster_agent_id LIKE 'agent%' OR napster_companion_id LIKE 'comp%'`).run();
});
function fake(over: { agent?: () => Promise<{ id: string }>; companion?: () => Promise<Record<string, unknown>>; conn?: () => Promise<{ token: string; connectionId: string }> } = {}) {
  let n = 0;
  let t = 0;
  let m = 0;
  return {
    createCompanion: vi.fn(async (_b: unknown) => ({ id: `comp${++n}` })),
    createDigitalTwin: vi.fn(async (_b: unknown) => ({ id: `twin${++t}` })),
    listEthnicities: vi.fn(async () => ['asian', 'black', 'south asian', 'white']),
    getCompanion: vi.fn(over.companion ?? (async () => ({ id: 'comp1', status: 'readyToUse' }))),
    createAgent: vi.fn(over.agent ?? (async (_b: unknown) => ({ id: `agent${++m}` }))),
    patchAgent: vi.fn(async (_id: string, _p: unknown) => undefined),
    deleteAgent: vi.fn(async (_id: string) => undefined),
    deleteCompanion: vi.fn(async (_id: string) => undefined),
    createConnection: vi.fn(over.conn ?? (async () => ({ token: 'tok', connectionId: 'conn1' }))),
  };
}
function setup(f: Fake = fake(), vars: Partial<Env> = { NAPSTER_FLAG_FUNCTION_ID: 'fn1' }) {
  const app = createApp({ verify: testVerify, fetchProfile: testFetchProfile, napster: f as never });
  const e = { ...env, ...vars } as Env;
  return { f, e, request: (p: string, init?: RequestInit) => app.request(p, init, e) };
}
const json = (user: string, method: string, body?: unknown): RequestInit => ({
  method,
  headers: { ...authAs(user), 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const body = (user: string, over: Record<string, unknown> = {}) => ({
  photoKey: makeMediaKey('avatar', user, 'image/jpeg'),
  voiceId: 'coral',
  consentName: 'Pat Doe',
  consentAccepted: true,
  parentTitle: 'Mommy',
  ...over,
});
async function create(s: ReturnType<typeof setup>, user: string, over: Record<string, unknown> = {}) {
  const res = await s.request('/api/avatars', json(user, 'POST', body(user, over)));
  return { res, avatar: (await res.json()) as { id: string; status: string; approvedAt: number | null } };
}
async function ready(s: ReturnType<typeof setup>, user: string) {
  const { avatar } = await create(s, user);
  await s.request(`/api/avatars/${avatar.id}`, { headers: authAs(user) });
  return avatar.id;
}
const row = (id: string) => env.DB.prepare('SELECT * FROM avatar WHERE id=?').bind(id).first<Record<string, unknown>>();

describe('companionReadiness (statuses observed on the device spike)', () => {
  it('pending and generationCompleted are still creating (previewUrl fills while pending)', () => {
    expect(companionReadiness({ status: 'pending', previewUrl: 'https://x/p.jpg', versions: [] })).toBe('creating');
    expect(companionReadiness({ status: 'generationCompleted', videoLoopUrl: 'https://x/v.mp4', versions: ['v1'] })).toBe('creating');
  });
  it('readyToUse is ready, and so is a stock companion status completed', () => {
    expect(companionReadiness({ status: 'readyToUse', versions: ['v1'] })).toBe('ready');
    expect(companionReadiness({ status: 'completed' })).toBe('ready');
  });
  it('failure wins; fail/error statuses are failed', () => {
    expect(companionReadiness({ status: 'Failed' })).toBe('failed');
    expect(companionReadiness({ status: 'generationFailed' })).toBe('failed');
    expect(companionReadiness({ status: 'readyToUse', generationStatus: 'failed' })).toBe('failed');
  });
  it('unknown, missing or malformed input stays creating', () => {
    expect(companionReadiness({ status: 'processing', avatarUrl: 'https://x' })).toBe('creating');
    expect(companionReadiness({ previewUrl: 'https://x/p.jpg' })).toBe('creating');
    expect(companionReadiness({ status: 'inactive' })).toBe('creating');
    expect(companionReadiness({})).toBe('creating');
    expect(companionReadiness(null)).toBe('creating');
    expect(companionReadiness('x')).toBe('creating');
  });
});

describe('avatars', () => {
  it('create -> creating, with persona companion, signed picture url, consent stored', async () => {
    const s = setup();
    await seedRows(env, { user: [u('a1', 'Pat Doe')] });
    const { res, avatar } = await create(s, 'a1');
    expect(res.status).toBe(200);
    expect(avatar.status).toBe('creating');
    const arg = s.f.createCompanion.mock.calls[0]![0] as { pictureUrl: string; description: string; firstName: string; version: string };
    expect(arg.version).toBe('v1');
    expect(arg.pictureUrl).toContain('/m/avatar');
    expect(arg.firstName).toBe('Pat');
    expect(arg.description).toContain('Mommy');
    const r = (await row(avatar.id))!;
    expect(r).toMatchObject({ user_id: 'a1', napster_companion_id: 'comp1', voice_id: 'coral', consent_name: 'Pat Doe', parent_title: 'Mommy' });
    expect(r.consent_at).toBeGreaterThan(0);
  });

  it('consent is required; bad voice, foreign photoKey, bad title -> INVALID', async () => {
    const s = setup();
    await seedRows(env, { user: [u('a2', 'X')] });
    for (const over of [
      { consentAccepted: false },
      { consentAccepted: undefined },
      { consentName: '  ' },
      { voiceId: 'nope' },
      { photoKey: makeMediaKey('avatar', 'someone-else', 'image/png') },
      { photoKey: makeMediaKey('child', 'a2', 'image/png') },
      { parentTitle: '' },
      { parentTitle: 'x'.repeat(21) },
    ]) {
      const { res, avatar: err } = await create(s, 'a2', over);
      expect([res.status, (err as unknown as { error: { code: string } }).error.code], JSON.stringify(over)).toEqual([400, 'INVALID']);
    }
    expect(s.f.createCompanion).not.toHaveBeenCalled();
  });

  it('poll with ready companion creates the agent once -> ready', async () => {
    const s = setup();
    await seedRows(env, { user: [u('a3', 'Pat Doe')] });
    const { avatar } = await create(s, 'a3');
    const g = await s.request(`/api/avatars/${avatar.id}`, { headers: authAs('a3') });
    expect(((await g.json()) as { status: string }).status).toBe('ready');
    const a = s.f.createAgent.mock.calls[0]![0] as Record<string, any>;
    expect(a.companionId).toBe('comp1');
    expect(a.name).toBe(`everthere-${avatar.id}-omp1`.replace('-omp1', '-comp1'));
    expect(a.functions).toEqual(['fn1']);
    expect(a.voiceId).toBe('coral');
    expect(a.language).toBe('en');
    expect(a.mode).toBe('conversation');
    expect(a.providerSettings.temperature).toBe(0.6);
    expect(a.providerSettings.instructions).toContain('flag_concern');
    expect(a.providerSettings.instructions).toContain('You are Mommy (Pat)');
    // Task 32: no Napster idle timeout; FAQ and knowledge only when configured (not in this env).
    expect(a.disableIdleTimeout).toBe(true);
    expect(a).not.toHaveProperty('faqCollections');
    expect(a).not.toHaveProperty('knowledgeBaseId');
    // Device test P-4: a phone or tablet on a classroom table hears the room: far-field noise reduction. No
    // turnDetection override (fix round 1): Napster's defaults apply, so a child's mid-sentence pause isn't cut off.
    expect(a.providerSettings.noiseReduction).toEqual({ type: 'farField' });
    expect(a.providerSettings).not.toHaveProperty('turnDetection');
    expect(a.providerSettings).toEqual(agentProviderSettings(a.providerSettings.instructions));
    expect((await row(avatar.id))!.napster_agent_id).toBe('agent1');
    await s.request(`/api/avatars/${avatar.id}`, { headers: authAs('a3') });
    expect(s.f.createAgent).toHaveBeenCalledTimes(1);
  });

  it('an avatar without a voice is not given an agent: Napster is not called, error is logged', async () => {
    const s = setup();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await seedRows(env, { user: [u('a3v', 'Pat Doe')] });
    const { avatar } = await create(s, 'a3v');
    await env.DB.prepare('UPDATE avatar SET voice_id = NULL WHERE id = ?').bind(avatar.id).run();
    const g = await s.request(`/api/avatars/${avatar.id}`, { headers: authAs('a3v') });
    expect(((await g.json()) as { status: string }).status).toBe('creating');
    expect(s.f.createAgent).not.toHaveBeenCalled();
    expect(err.mock.calls.flat().join(' ')).toMatch(/voice/i);
    err.mockRestore();
  });

  it("a digital twin's own cloned voice (custom:<id>) is never sent as a stock voiceId: the agent gets no voiceId", async () => {
    const s = setup();
    await seedRows(env, { user: [u('a3c', 'Pat Doe')] });
    const { avatar } = await create(s, 'a3c');
    await env.DB.prepare('UPDATE avatar SET voice_id = ? WHERE id = ?').bind('custom:5edcdc24-1ebc', avatar.id).run();
    const g = await s.request(`/api/avatars/${avatar.id}`, { headers: authAs('a3c') });
    expect(((await g.json()) as { status: string }).status).toBe('ready');
    const a = s.f.createAgent.mock.calls[0]![0] as Record<string, unknown>;
    expect(a).not.toHaveProperty('voiceId');
    expect((await row(avatar.id))!.napster_agent_id).toBe('agent1');
  });

  it('configured FAQ collection and knowledge base are attached to every new agent (task 32)', async () => {
    const s = setup(fake(), { NAPSTER_FAQ_COLLECTION_ID: 'faq1', NAPSTER_KNOWLEDGE_BASE_ID: 'kb1' });
    await seedRows(env, { user: [u('a3k', 'Pat')] });
    await ready(s, 'a3k');
    expect(s.f.createAgent.mock.calls[0]![0]).toMatchObject({ faqCollections: ['faq1'], knowledgeBaseId: 'kb1', disableIdleTimeout: true });
  });

  it('empty flag function id -> functions [] and a warning, not a failure', async () => {
    const s = setup(fake(), { NAPSTER_FLAG_FUNCTION_ID: '' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await seedRows(env, { user: [u('a4', 'Pat')] });
    const id = await ready(s, 'a4');
    expect((s.f.createAgent.mock.calls[0]![0] as { functions: string[] }).functions).toEqual([]);
    expect(warn).toHaveBeenCalled();
    expect((await row(id))!.status).toBe('ready');
    warn.mockRestore();
  });

  it('still-generating companion stays creating; failed companion -> failed', async () => {
    const s = setup(fake({ companion: async () => ({ id: 'c', status: 'processing' }) }));
    await seedRows(env, { user: [u('a5', 'P'), u('a6', 'P')] });
    const { avatar } = await create(s, 'a5');
    const g = await s.request(`/api/avatars/${avatar.id}`, { headers: authAs('a5') });
    expect(((await g.json()) as { status: string }).status).toBe('creating');
    expect(s.f.createAgent).not.toHaveBeenCalled();
    const s2 = setup(fake({ companion: async () => ({ id: 'c', status: 'failed' }) }));
    const b = await create(s2, 'a6');
    const g2 = await s2.request(`/api/avatars/${b.avatar.id}`, { headers: authAs('a6') });
    expect(((await g2.json()) as { status: string }).status).toBe('failed');
  });

  it('creating for over 30 minutes -> failed', async () => {
    const s = setup(fake({ companion: async () => ({ id: 'c', status: 'processing' }) }));
    await seedRows(env, { user: [u('a7', 'P')] });
    const { avatar } = await create(s, 'a7');
    await env.DB.prepare('UPDATE avatar SET created_at=? WHERE id=?').bind(Date.now() - 31 * 60_000, avatar.id).run();
    const g = await s.request(`/api/avatars/${avatar.id}`, { headers: authAs('a7') });
    expect(((await g.json()) as { status: string }).status).toBe('failed');
  });

  it('approve: creating -> INVALID; ready -> approved with approved_at', async () => {
    const s = setup();
    await seedRows(env, { user: [u('a8', 'P')] });
    const { avatar } = await create(s, 'a8');
    const bad = await s.request(`/api/avatars/${avatar.id}/approve`, json('a8', 'POST'));
    expect(bad.status).toBe(400);
    expect(await errCode(bad)).toBe('INVALID');
    await s.request(`/api/avatars/${avatar.id}`, { headers: authAs('a8') });
    const ok = await s.request(`/api/avatars/${avatar.id}/approve`, json('a8', 'POST'));
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { status: string }).status).toBe('approved');
    expect((await row(avatar.id))!.approved_at).toBeGreaterThan(0);
  });

  it('changing the photo after approval resets to creating and clears approved_at + agent; old photo deleted', async () => {
    const s = setup();
    await seedRows(env, { user: [u('a9', 'P')] });
    const id = await ready(s, 'a9');
    await s.request(`/api/avatars/${id}/approve`, json('a9', 'POST'));
    const old = (await row(id))!.photo_key as string;
    await env.MEDIA.put(old, new Uint8Array([1]));
    const nk = makeMediaKey('avatar', 'a9', 'image/png');
    const res = await s.request(`/api/avatars/${id}`, json('a9', 'PATCH', { photoKey: nk, consentName: 'New Name', consentAccepted: true }));
    expect(res.status).toBe(200);
    const r = (await row(id))!;
    expect(r).toMatchObject({ status: 'creating', approved_at: null, napster_agent_id: null, photo_key: nk, napster_companion_id: 'comp2' });
    expect(await env.MEDIA.get(old)).toBeNull();
    expect(r).toMatchObject({ consent_name: 'New Name' });
    expect(s.f.deleteAgent).toHaveBeenCalledWith('agent1');
    expect(s.f.deleteCompanion).toHaveBeenCalledWith('comp1');
    const bad = await s.request(`/api/avatars/${id}`, json('a9', 'PATCH', { photoKey: makeMediaKey('avatar', 'zzz', 'image/png'), consentName: 'N', consentAccepted: true }));
    expect(bad.status).toBe(400);
  });

  it('changing the voice patches the agent, stays ready, clears approval', async () => {
    const s = setup();
    await seedRows(env, { user: [u('b1', 'P')] });
    const id = await ready(s, 'b1');
    await s.request(`/api/avatars/${id}/approve`, json('b1', 'POST'));
    const res = await s.request(`/api/avatars/${id}`, json('b1', 'PATCH', { voiceId: 'sage' }));
    expect(res.status).toBe(200);
    expect(s.f.patchAgent).toHaveBeenCalledWith('agent1', { voiceId: 'sage' });
    expect(await row(id)).toMatchObject({ status: 'ready', approved_at: null, voice_id: 'sage' });
    const bad = await s.request(`/api/avatars/${id}`, json('b1', 'PATCH', { voiceId: 'nope' }));
    expect(await errCode(bad)).toBe('INVALID');
  });

  it('voice change while creating just stores it', async () => {
    const s = setup(fake({ companion: async () => ({ id: 'c', status: 'processing' }) }));
    await seedRows(env, { user: [u('b2', 'P')] });
    const { avatar } = await create(s, 'b2');
    await s.request(`/api/avatars/${avatar.id}`, json('b2', 'PATCH', { voiceId: 'ash' }));
    expect(s.f.patchAgent).not.toHaveBeenCalled();
    expect(await row(avatar.id)).toMatchObject({ status: 'creating', voice_id: 'ash' });
  });

  it("another user's avatar is NOT_FOUND on every route; /mine lists only own", async () => {
    const s = setup();
    await seedRows(env, { user: [u('b3', 'P'), u('b4', 'Q')] });
    const id = await ready(s, 'b3');
    for (const [m, p] of [['GET', ''], ['PATCH', ''], ['POST', '/approve'], ['POST', '/test-session']] as const) {
      const res = await s.request(`/api/avatars/${id}${p}`, json('b4', m, m === 'PATCH' ? { voiceId: 'ash' } : undefined));
      expect(res.status, `${m} ${p}`).toBe(404);
      expect(await errCode(res)).toBe('NOT_FOUND');
    }
    const mine = (await (await s.request('/api/avatars/mine', { headers: authAs('b4') })).json()) as unknown[];
    expect(mine).toEqual([]);
    const mine3 = (await (await s.request('/api/avatars/mine', { headers: authAs('b3') })).json()) as { id: string }[];
    expect(mine3.map((a) => a.id)).toEqual([id]);
  });

  it('test-session: creating -> INVALID', async () => {
    const s = setup(fake({ companion: async () => ({ id: 'c', status: 'processing' }) }));
    await seedRows(env, { user: [u('b5', 'P')] });
    const { avatar } = await create(s, 'b5');
    const res = await s.request(`/api/avatars/${avatar.id}/test-session`, json('b5', 'POST'));
    expect(res.status).toBe(400);
    expect(await errCode(res)).toBe('INVALID');
  });

  it('test-session on a ready avatar returns token and records a test comfort_session', async () => {
    const s = setup();
    await seedRows(env, { user: [u('b6', 'P')] });
    const id = await ready(s, 'b6');
    const res = await s.request(`/api/avatars/${id}/test-session`, json('b6', 'POST'));
    expect(res.status).toBe(200);
    const out = (await res.json()) as { sessionId: string; token: string };
    expect(out.token).toBe('tok');
    const [agentId, opts] = s.f.createConnection.mock.calls[0] as unknown as [string, Record<string, any>];
    expect(agentId).toBe('agent1');
    expect(opts).toMatchObject({ channelType: 'webrtc', externalClientId: await testClientId(id) });
    expect(opts.externalClientId).toMatch(/^t_[A-Za-z0-9_-]{30}$/);
    expect(opts.initialSpeech).toMatch(/^This is a test call with the grown-up who made you, not a child/);
    expect(opts.tags).toEqual({ kind: 'test', avatarId: id });
    const sess = await env.DB.prepare('SELECT * FROM comfort_session WHERE id=?').bind(out.sessionId).first<Record<string, unknown>>();
    expect(sess).toMatchObject({ kind: 'test', avatar_id: id, caregiver_user_id: 'b6', child_id: null, napster_session_id: 'conn1' });
  });

  it('a 4th test call for one avatar is refused; test calls never write usage_entry', async () => {
    const s = setup(fake(), { NAPSTER_FLAG_FUNCTION_ID: 'fn1', BILLING_ENABLED: '1' });
    await seedRows(env, { user: [u('tc1', 'P')] });
    const id = await ready(s, 'tc1');
    for (let i = 0; i < 3; i++) {
      const res = await s.request(`/api/avatars/${id}/test-session`, json('tc1', 'POST'));
      expect(res.status).toBe(200);
      const { sessionId } = (await res.json()) as { sessionId: string };
      const sess = await env.DB.prepare('SELECT max_call_ms FROM comfort_session WHERE id=?').bind(sessionId).first<{ max_call_ms: number }>();
      expect(sess!.max_call_ms).toBe(120_000);
    }
    const fourth = await s.request(`/api/avatars/${id}/test-session`, json('tc1', 'POST'));
    expect(fourth.status).toBe(409);
    expect(((await fourth.json()) as { error: { message: string } }).error.message).toBe("You've used your 3 test calls for this avatar. You can approve it now.");
    expect(s.f.createConnection).toHaveBeenCalledTimes(3);
    const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM comfort_session WHERE avatar_id=? AND kind='test'").bind(id).first<{ n: number }>();
    expect(c!.n).toBe(3);
    const ids = (await env.DB.prepare('SELECT id FROM comfort_session WHERE avatar_id=?').bind(id).all<{ id: string }>()).results.map((r) => r.id);
    const used = await env.DB.prepare(`SELECT COUNT(*) AS n FROM usage_entry WHERE session_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).first<{ n: number }>();
    expect(used!.n).toBe(0);
  });

  it('with billing off (the hackathon stack) test calls have no 3-call cap', async () => {
    const s = setup();
    await seedRows(env, { user: [u('tc2', 'P')] });
    const id = await ready(s, 'tc2');
    for (let i = 0; i < 4; i++) expect((await s.request(`/api/avatars/${id}/test-session`, json('tc2', 'POST'))).status).toBe(200);
  });

  it('test-session: Napster BUSY -> AVATARS_BUSY 503 and no dangling session row', async () => {
    const s = setup(fake({ conn: async () => { throw new NapsterError(409, 'BUSY'); } }));
    await seedRows(env, { user: [u('b7', 'P')] });
    const id = await ready(s, 'b7');
    const res = await s.request(`/api/avatars/${id}/test-session`, json('b7', 'POST'));
    expect(res.status).toBe(503);
    expect(await errCode(res)).toBe('AVATARS_BUSY');
    const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM comfort_session WHERE avatar_id=?').bind(id).first<{ n: number }>();
    expect(c!.n).toBe(0);
  });
  it('photo change requires fresh consent', async () => {
    const s = setup();
    await seedRows(env, { user: [u('c1', 'P')] });
    const id = await ready(s, 'c1');
    const nk = makeMediaKey('avatar', 'c1', 'image/png');
    for (const extra of [{}, { consentName: 'N' }, { consentAccepted: true }, { consentName: 'N', consentAccepted: false }]) {
      const res = await s.request(`/api/avatars/${id}`, json('c1', 'PATCH', { photoKey: nk, ...extra }));
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
    expect(s.f.createCompanion).toHaveBeenCalledTimes(1);
    const ok = await s.request(`/api/avatars/${id}`, json('c1', 'PATCH', { photoKey: nk, consentName: 'Fresh', consentAccepted: true }));
    expect(ok.status).toBe(200);
    expect(await row(id)).toMatchObject({ consent_name: 'Fresh' });
  });

  it('companion ready but createAgent always failing: stays creating, then failed after 30 minutes', async () => {
    const s = setup(fake({ agent: async () => { throw new Error('boom'); } }));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await seedRows(env, { user: [u('c2', 'P')] });
    const { avatar } = await create(s, 'c2');
    const g1 = await s.request(`/api/avatars/${avatar.id}`, { headers: authAs('c2') });
    expect(((await g1.json()) as { status: string }).status).toBe('creating');
    await env.DB.prepare('UPDATE avatar SET created_at=? WHERE id=?').bind(Date.now() - 31 * 60_000, avatar.id).run();
    const g2 = await s.request(`/api/avatars/${avatar.id}`, { headers: authAs('c2') });
    expect(((await g2.json()) as { status: string }).status).toBe('failed');
    err.mockRestore();
  });

  it('voice changed while the agent was being created: patched to the current voice', async () => {
    const f = fake();
    f.createAgent.mockImplementation(async () => {
      await env.DB.prepare("UPDATE avatar SET voice_id='sage' WHERE user_id='c3'").run();
      return { id: 'agent1' };
    });
    const s = setup(f);
    await seedRows(env, { user: [u('c3', 'P')] });
    const id = await ready(s, 'c3');
    expect(f.patchAgent).toHaveBeenCalledWith('agent1', { voiceId: 'sage' });
    expect(await row(id)).toMatchObject({ status: 'ready', napster_agent_id: 'agent1', voice_id: 'sage' });
    expect(f.deleteAgent).not.toHaveBeenCalled();
  });

  it('lost createAgent race deletes the losing agent', async () => {
    const f = fake();
    f.createAgent.mockImplementation(async () => {
      await env.DB.prepare("UPDATE avatar SET status='failed' WHERE user_id='c4'").run();
      return { id: 'agent9' };
    });
    const s = setup(f);
    await seedRows(env, { user: [u('c4', 'P')] });
    const id = await ready(s, 'c4');
    expect(f.deleteAgent).toHaveBeenCalledWith('agent9');
    expect((await row(id))!.napster_agent_id).toBeNull();
  });
});

// ---- Task 14: three kinds of avatar ------------------------------------------------------------------------------

/** A finished part-by-part upload owned by `user` (Task 13's upload row), returning its key. */
async function finishedUpload(user: string, purpose: 'avatar-video' | 'avatar-voice', over: Record<string, unknown> = {}) {
  const key = makeUploadKey(purpose, user, purpose === 'avatar-video' ? 'video/mp4' : 'audio/mp4');
  await seedRows(env, {
    upload: [{ id: `up-${key.slice(-26, -4)}`, user_id: user, key, r2_upload_id: 'r2', purpose, created_at: NOW, completed_at: NOW, ...over }],
  });
  return key;
}
const consent = { consentName: 'Pat Doe', consentAccepted: true, parentTitle: 'Mommy' };
const twin = { gender: 'female', ethnicity: 'south asian' };
async function post(s: ReturnType<typeof setup>, user: string, b: Record<string, unknown>) {
  const res = await s.request('/api/avatars', json(user, 'POST', b));
  return { res, out: (await res.json()) as Record<string, any> };
}
const createStock = async (s: ReturnType<typeof setup>, user: string) => {
  const { out } = await post(s, user, { photoKey: makeMediaKey('avatar', user, 'image/jpeg'), voiceId: 'coral', ...consent });
  return out.id as string;
};

describe('avatar kinds (Task 14)', () => {
  it('video kind calls createDigitalTwin with version v2 and a signed videoUrl, no voiceUrl', async () => {
    const s = setup();
    await seedRows(env, { user: [u('k1', 'Pat Doe')] });
    const videoKey = await finishedUpload('k1', 'avatar-video');
    const { res, out } = await post(s, 'k1', { kind: 'video', videoKey, ...twin, ...consent });
    expect(res.status).toBe(200);
    expect(s.f.createCompanion).not.toHaveBeenCalled();
    const arg = s.f.createDigitalTwin.mock.calls[0]![0] as Record<string, unknown>;
    expect(arg).toMatchObject({ version: 'v2', firstName: 'Pat', lastName: 'Doe', gender: 'female', ethnicity: 'south asian' });
    expect(arg.videoUrl).toContain(`/m/${encodeURIComponent(videoKey)}`);
    expect(arg).not.toHaveProperty('voiceUrl');
    expect(arg).not.toHaveProperty('pictureUrl');
    expect(arg.description).toContain('Mommy');
    expect(arg.externalClientId).toBe(await twinClientId(out.id));
    expect(arg.externalClientId).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    expect(out).toMatchObject({ kind: 'video', status: 'creating', voiceId: 'custom:twin1' });
    expect(await row(out.id)).toMatchObject({
      kind: 'video',
      source_video_key: videoKey,
      napster_companion_id: 'twin1',
      voice_id: 'custom:twin1',
      gender: 'female',
      ethnicity: 'south asian',
      photo_key: null,
      consent_name: 'Pat Doe',
    });
  });

  it('video kind keeps an optional still photo for the app, never sent to Napster', async () => {
    const s = setup();
    await seedRows(env, { user: [u('k1p', 'Pat Doe')] });
    const videoKey = await finishedUpload('k1p', 'avatar-video');
    const photoKey = makeMediaKey('avatar', 'k1p', 'image/jpeg');
    const { res, out } = await post(s, 'k1p', { kind: 'video', videoKey, photoKey, ...twin, ...consent });
    expect(res.status).toBe(200);
    expect(s.f.createDigitalTwin.mock.calls[0]![0]).not.toHaveProperty('pictureUrl');
    expect((await row(out.id))!.photo_key).toBe(photoKey);
    const bad = await post(s, 'k1p', { kind: 'video', videoKey, photoKey: makeMediaKey('avatar', 'other', 'image/jpeg'), ...twin, ...consent });
    expect(bad.res.status).toBe(400);
  });

  it('photo_voice kind calls createDigitalTwin with version v1, pictureUrl and voiceUrl', async () => {
    const s = setup();
    await seedRows(env, { user: [u('k2', 'Pat Q Doe')] });
    const voiceKey = await finishedUpload('k2', 'avatar-voice');
    const photoKey = makeMediaKey('avatar', 'k2', 'image/jpeg');
    const { res, out } = await post(s, 'k2', { kind: 'photo_voice', photoKey, voiceKey, gender: 'nonBinary', ethnicity: 'white', ...consent });
    expect(res.status).toBe(200);
    const arg = s.f.createDigitalTwin.mock.calls[0]![0] as Record<string, unknown>;
    expect(arg).toMatchObject({ version: 'v1', firstName: 'Pat', lastName: 'Q Doe', gender: 'nonBinary', ethnicity: 'white' });
    expect(arg.pictureUrl).toContain(`/m/${encodeURIComponent(photoKey)}`);
    expect(arg.voiceUrl).toContain(`/m/${encodeURIComponent(voiceKey)}`);
    expect(arg).not.toHaveProperty('videoUrl');
    expect(await row(out.id)).toMatchObject({ kind: 'photo_voice', photo_key: photoKey, source_voice_key: voiceKey, voice_id: 'custom:twin1' });
    // The twin's own voice: its agent gets no stock voiceId.
    await s.request(`/api/avatars/${out.id}`, { headers: authAs('k2') });
    expect(s.f.createAgent.mock.calls[0]![0]).not.toHaveProperty('voiceId');
  });

  it('photo_stock still calls createCompanion, with or without kind (1.2 builds send none)', async () => {
    const s = setup();
    await seedRows(env, { user: [u('k3', 'Pat')] });
    const a = await post(s, 'k3', { kind: 'photo_stock', photoKey: makeMediaKey('avatar', 'k3', 'image/jpeg'), voiceId: 'coral', ...consent });
    const b = await post(s, 'k3', { photoKey: makeMediaKey('avatar', 'k3', 'image/jpeg'), voiceId: 'sage', ...consent });
    expect([a.res.status, b.res.status]).toEqual([200, 200]);
    expect(s.f.createCompanion).toHaveBeenCalledTimes(2);
    expect(s.f.createDigitalTwin).not.toHaveBeenCalled();
    expect(a.out.kind).toBe('photo_stock');
    expect((await row(b.out.id))!.kind).toBe('photo_stock');
  });

  it('twin kinds need gender and ethnicity; a stock voice is not accepted for them', async () => {
    const s = setup();
    await seedRows(env, { user: [u('k4', 'Pat')] });
    const videoKey = await finishedUpload('k4', 'avatar-video');
    for (const b of [
      { kind: 'video', videoKey, ethnicity: 'white', ...consent },
      { kind: 'video', videoKey, gender: 'female', ...consent },
      { kind: 'video', videoKey, gender: 'robot', ethnicity: 'white', ...consent },
      { kind: 'video', ...twin, ...consent },
      { kind: 'nope', videoKey, ...twin, ...consent },
    ]) {
      const { res } = await post(s, 'k4', b);
      expect(res.status, JSON.stringify(b)).toBe(400);
    }
    expect(s.f.createDigitalTwin).not.toHaveBeenCalled();
  });

  it('video key must be owned by the caller', async () => {
    const s = setup();
    await seedRows(env, { user: [u('k5', 'Pat'), u('k5x', 'Eve')] });
    const foreign = await finishedUpload('k5x', 'avatar-video');
    const noRow = makeUploadKey('avatar-video', 'k5', 'video/mp4');
    const unfinished = await finishedUpload('k5', 'avatar-video', { completed_at: null });
    const voiceAsVideo = await finishedUpload('k5', 'avatar-voice');
    // Someone else's row under the caller's key shape.
    const hijack = makeUploadKey('avatar-video', 'k5', 'video/mp4');
    await seedRows(env, { upload: [{ id: 'up-hijack', user_id: 'k5x', key: hijack, purpose: 'avatar-video', created_at: NOW, completed_at: NOW }] });
    for (const videoKey of [foreign, noRow, unfinished, voiceAsVideo, hijack, 'avatar-video/k5/../x.mp4']) {
      const { res, out } = await post(s, 'k5', { kind: 'video', videoKey, ...twin, ...consent });
      expect([res.status, out.error?.code], videoKey).toEqual([400, 'INVALID']);
    }
    const voiceForeign = await finishedUpload('k5x', 'avatar-voice');
    const { res } = await post(s, 'k5', { kind: 'photo_voice', photoKey: makeMediaKey('avatar', 'k5', 'image/png'), voiceKey: voiceForeign, ...twin, ...consent });
    expect(res.status).toBe(400);
    expect(s.f.createDigitalTwin).not.toHaveBeenCalled();
  });

  it('Napster video and face errors become INVALID with plain retry messages', async () => {
    const s = setup();
    await seedRows(env, { user: [u('k6', 'Pat')] });
    const videoKey = await finishedUpload('k6', 'avatar-video');
    const cases: [string, RegExp][] = [
      ['VideoTooShort', /at least 90 seconds/],
      ['VideoMissingAudio', /hear/i],
      ['VideoUnsupportedFormat', /record/i],
      ['ImageValidationNoFaceDetected', /couldn't see your face clearly\. Try again near a window/],
      ['ImageValidationMultipleFaceDetected', /one face|only you/i],
      ['VideoValidationFailed', /record/i],
    ];
    for (const [code, msg] of cases) {
      s.f.createDigitalTwin.mockRejectedValueOnce(new NapsterError(400, code));
      const { res, out } = await post(s, 'k6', { kind: 'video', videoKey, ...twin, ...consent });
      expect([res.status, out.error.code], code).toEqual([400, 'INVALID']);
      expect(out.error.message, code).toMatch(msg);
    }
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM avatar WHERE user_id = ?').bind('k6').first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it('CompanionV2NotEnabled / DigitalTwinConsentRequired are an ops problem: INTERNAL, logged, plain copy', async () => {
    const s = setup();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await seedRows(env, { user: [u('k7', 'Pat')] });
    const videoKey = await finishedUpload('k7', 'avatar-video');
    for (const [status, code] of [[400, 'CompanionV2NotEnabled'], [403, 'DigitalTwinConsentRequired']] as const) {
      s.f.createDigitalTwin.mockRejectedValueOnce(new NapsterError(status, code));
      const { res, out } = await post(s, 'k7', { kind: 'video', videoKey, ...twin, ...consent });
      expect([res.status, out.error.code]).toEqual([502, 'INTERNAL']);
      expect(out.error.message).toBe("We couldn't start your avatar right now. Please try again later.");
      expect(err.mock.calls.flat().map(String).join(' ')).toContain(code);
    }
    err.mockRestore();
  });

  it('a 4th avatar creation in one calendar month is refused (INVALID, "You can redo your avatar 3 times a month")', async () => {
    const s = setup();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await seedRows(env, { user: [u('k8', 'Pat')] });
    // A creation Napster refused does not count.
    s.f.createCompanion.mockRejectedValueOnce(new Error('napster down'));
    expect((await post(s, 'k8', { photoKey: makeMediaKey('avatar', 'k8', 'image/jpeg'), voiceId: 'coral', ...consent })).res.status).toBe(502);
    // Three accepted ones count, even after an approved redo deletes the older rows.
    const first = await createStock(s, 'k8');
    await s.request(`/api/avatars/${first}`, { headers: authAs('k8') });
    await s.request(`/api/avatars/${first}/approve`, json('k8', 'POST'));
    const second = await createStock(s, 'k8');
    await s.request(`/api/avatars/${second}`, { headers: authAs('k8') });
    await s.request(`/api/avatars/${second}/approve`, json('k8', 'POST'));
    expect(await row(first)).toBeNull();
    await createStock(s, 'k8');
    const { res, out } = await post(s, 'k8', { photoKey: makeMediaKey('avatar', 'k8', 'image/jpeg'), voiceId: 'coral', ...consent });
    expect([res.status, out.error.code, out.error.message]).toEqual([400, 'INVALID', 'You can redo your avatar 3 times a month']);
    expect(s.f.createCompanion).toHaveBeenCalledTimes(4); // 1 refused by Napster + 3 accepted; the 4th never reaches it
    err.mockRestore();
  });

  it('a second avatar replaces the first only after approval; the first\'s Napster agent and companion are deleted then', async () => {
    const s = setup();
    await seedRows(env, { user: [u('k9', 'Pat Doe')], family: [{ id: 'k9.fam', created_at: NOW }], child: [{ id: 'k9.kid', family_id: 'k9.fam', name: 'Mia', timezone: 'UTC' }] });
    const first = await createStock(s, 'k9');
    await s.request(`/api/avatars/${first}`, { headers: authAs('k9') });
    await s.request(`/api/avatars/${first}/approve`, json('k9', 'POST'));
    const firstRow = (await row(first))!;
    await env.MEDIA.put(firstRow.photo_key as string, new Uint8Array([1]));
    await seedRows(env, {
      comfort_plan: [{ child_id: 'k9.kid', avatar_id: first, parent_title: 'Mama', nicknames: '["bug"]' }],
      comfort_session: [{ id: 'k9.s1', child_id: 'k9.kid', avatar_id: first, caregiver_user_id: 'k9', started_at: NOW, status: 'closed' }],
    });

    // The redo: a video twin. The first stays live while the second is made and tested.
    const videoKey = await finishedUpload('k9', 'avatar-video');
    const { out } = await post(s, 'k9', { kind: 'video', videoKey, ...twin, ...consent });
    const second = out.id as string;
    await s.request(`/api/avatars/${second}`, { headers: authAs('k9') });
    expect(await row(first)).toMatchObject({ status: 'approved' });
    expect((await row(second))!.status).toBe('ready');
    expect(s.f.deleteAgent).not.toHaveBeenCalled();
    expect(s.f.deleteCompanion).not.toHaveBeenCalled();

    const ok = await s.request(`/api/avatars/${second}/approve`, json('k9', 'POST'));
    expect(ok.status).toBe(200);
    expect(await row(first)).toBeNull();
    expect(s.f.deleteAgent).toHaveBeenCalledWith('agent1');
    expect(s.f.deleteCompanion).toHaveBeenCalledWith('comp1');
    expect(s.f.deleteAgent).not.toHaveBeenCalledWith('agent2');
    expect(await env.MEDIA.get(firstRow.photo_key as string)).toBeNull();
    // The parent's plan and the call history move to the new avatar.
    const plan = await env.DB.prepare('SELECT avatar_id, parent_title, nicknames FROM comfort_plan WHERE child_id = ?').bind('k9.kid').all();
    expect(plan.results).toEqual([{ avatar_id: second, parent_title: 'Mama', nicknames: '["bug"]' }]);
    expect((await env.DB.prepare('SELECT avatar_id FROM comfort_session WHERE id = ?').bind('k9.s1').first())!.avatar_id).toBe(second);
    const r = (await row(second))!;
    expect(r.status).toBe('approved');
    const week = 7 * 24 * 3_600_000;
    expect(r.raw_delete_after as number).toBeGreaterThanOrEqual(Date.now() - 5_000 + week - 60_000);
    expect(r.raw_delete_after as number).toBeLessThanOrEqual(Date.now() + week);
    const mine = (await (await s.request('/api/avatars/mine', { headers: authAs('k9') })).json()) as { id: string }[];
    expect(mine.map((a) => a.id)).toEqual([second]);
  });

  it('a failing Napster delete of the old avatar never blocks approving the new one', async () => {
    const s = setup();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await seedRows(env, { user: [u('k10', 'Pat')] });
    const first = await createStock(s, 'k10');
    await s.request(`/api/avatars/${first}`, { headers: authAs('k10') });
    await s.request(`/api/avatars/${first}/approve`, json('k10', 'POST'));
    const second = await createStock(s, 'k10');
    await s.request(`/api/avatars/${second}`, { headers: authAs('k10') });
    s.f.deleteAgent.mockRejectedValue(new NapsterError(500, 'HTTP_500'));
    s.f.deleteCompanion.mockRejectedValue(new NapsterError(400, 'CompanionNotCompleted'));
    const ok = await s.request(`/api/avatars/${second}/approve`, json('k10', 'POST'));
    expect(ok.status).toBe(200);
    expect(await row(first)).toBeNull();
    expect((await row(second))!.status).toBe('approved');
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('when AVATAR_NEEDS_TRIAL is \'1\' and the family has no trial or subscription, creation returns NO_SUBSCRIPTION', async () => {
    const s = setup(fake(), { NAPSTER_FLAG_FUNCTION_ID: 'fn1', AVATAR_NEEDS_TRIAL: '1' });
    await seedRows(env, {
      user: [u('k11', 'Pat'), u('k11b', 'Pat'), u('k11c', 'Pat')],
      family: [{ id: 'k11.fam', created_at: NOW }, { id: 'k11b.fam', created_at: NOW }, { id: 'k11c.fam', created_at: NOW }],
      family_member: [{ family_id: 'k11.fam', user_id: 'k11' }, { family_id: 'k11b.fam', user_id: 'k11b' }, { family_id: 'k11c.fam', user_id: 'k11c' }],
      family_subscription: [
        { family_id: 'k11b.fam', status: 'expired', updated_at: NOW },
        { family_id: 'k11c.fam', status: 'trial', is_trial: 1, updated_at: NOW },
      ],
    });
    for (const user of ['k11', 'k11b']) {
      const { res, out } = await post(s, user, { photoKey: makeMediaKey('avatar', user, 'image/jpeg'), voiceId: 'coral', ...consent });
      expect([res.status, out.error?.code], user).toEqual([402, 'NO_SUBSCRIPTION']);
    }
    expect(s.f.createCompanion).not.toHaveBeenCalled();
    const ok = await post(s, 'k11c', { photoKey: makeMediaKey('avatar', 'k11c', 'image/jpeg'), voiceId: 'coral', ...consent });
    expect(ok.res.status).toBe(200);
    // Without the flag, no plan is needed.
    const free = setup();
    expect((await post(free, 'k11', { photoKey: makeMediaKey('avatar', 'k11', 'image/jpeg'), voiceId: 'coral', ...consent })).res.status).toBe(200);
  });

  it("a twin's likeness can't be swapped by PATCH photoKey; a stock photo change counts toward the monthly limit", async () => {
    const s = setup();
    await seedRows(env, { user: [u('k13', 'Pat')] });
    const videoKey = await finishedUpload('k13', 'avatar-video');
    const { out } = await post(s, 'k13', { kind: 'video', videoKey, ...twin, ...consent });
    const res = await s.request(`/api/avatars/${out.id}`, json('k13', 'PATCH', { photoKey: makeMediaKey('avatar', 'k13', 'image/png'), consentName: 'P', consentAccepted: true }));
    expect(res.status).toBe(400);
    expect(s.f.createCompanion).not.toHaveBeenCalled();
    const stock = await createStock(s, 'k13'); // 2nd creation
    const p1 = await s.request(`/api/avatars/${stock}`, json('k13', 'PATCH', { photoKey: makeMediaKey('avatar', 'k13', 'image/png'), consentName: 'P', consentAccepted: true }));
    expect(p1.status).toBe(200); // 3rd
    const p2 = await s.request(`/api/avatars/${stock}`, json('k13', 'PATCH', { photoKey: makeMediaKey('avatar', 'k13', 'image/png'), consentName: 'P', consentAccepted: true }));
    expect([p2.status, ((await p2.json()) as any).error.message]).toEqual([400, 'You can redo your avatar 3 times a month']);
  });

  it('a video twin takes hours: still creating after 31 minutes, failed only after 24 hours', async () => {
    const s = setup(fake({ companion: async () => ({ id: 'twin1', status: 'pending' }) }));
    await seedRows(env, { user: [u('k14', 'Pat')] });
    const videoKey = await finishedUpload('k14', 'avatar-video');
    const { out } = await post(s, 'k14', { kind: 'video', videoKey, ...twin, ...consent });
    await env.DB.prepare('UPDATE avatar SET created_at=? WHERE id=?').bind(Date.now() - 31 * 60_000, out.id).run();
    const g1 = await s.request(`/api/avatars/${out.id}`, { headers: authAs('k14') });
    expect(((await g1.json()) as { status: string }).status).toBe('creating');
    await env.DB.prepare('UPDATE avatar SET created_at=? WHERE id=?').bind(Date.now() - 25 * 3_600_000, out.id).run();
    const g2 = await s.request(`/api/avatars/${out.id}`, { headers: authAs('k14') });
    expect(((await g2.json()) as { status: string }).status).toBe('failed');
  });

  it('links handed to Napster for a twin live at least 23 hours (it may fetch a video late); app links keep the short TTL', async () => {
    const s = setup();
    await seedRows(env, { user: [u('k15', 'Pat')] });
    const exp = (url: unknown) => Number(new URL(String(url)).searchParams.get('exp'));
    const videoKey = await finishedUpload('k15', 'avatar-video');
    const photoKey = makeMediaKey('avatar', 'k15', 'image/jpeg');
    const v = await post(s, 'k15', { kind: 'video', videoKey, photoKey, ...twin, ...consent });
    const voiceKey = await finishedUpload('k15', 'avatar-voice');
    await post(s, 'k15', { kind: 'photo_voice', photoKey, voiceKey, ...twin, ...consent });
    const [videoArg, voiceArg] = s.f.createDigitalTwin.mock.calls.map((c) => c[0] as Record<string, string>);
    const min = Date.now() + 23 * 3_600_000;
    for (const url of [videoArg!.videoUrl, voiceArg!.pictureUrl, voiceArg!.voiceUrl]) expect(exp(url), url).toBeGreaterThanOrEqual(min);
    // The app's display link is unchanged (1 hour).
    expect(exp(v.out.photoUrl)).toBeLessThan(Date.now() + 3 * 3_600_000);
  });

  it('a redo that reuses the old selfie keeps it: approval deletes only files no avatar still uses', async () => {
    const s = setup();
    await seedRows(env, { user: [u('r1', 'Pat')] });
    const photoKey = makeMediaKey('avatar', 'r1', 'image/jpeg');
    const { out: first } = await post(s, 'r1', { photoKey, voiceId: 'coral', ...consent });
    await s.request(`/api/avatars/${first.id}`, { headers: authAs('r1') });
    await s.request(`/api/avatars/${first.id}/approve`, json('r1', 'POST'));
    await env.MEDIA.put(photoKey, new Uint8Array([1]));
    // "Keep my selfie, use my own voice."
    const voiceKey = await finishedUpload('r1', 'avatar-voice');
    const { out: second } = await post(s, 'r1', { kind: 'photo_voice', photoKey, voiceKey, ...twin, ...consent });
    await s.request(`/api/avatars/${second.id}`, { headers: authAs('r1') });
    expect((await s.request(`/api/avatars/${second.id}/approve`, json('r1', 'POST'))).status).toBe(200);
    expect(await row(first.id)).toBeNull();
    expect(await env.MEDIA.get(photoKey)).not.toBeNull();
    expect((await row(second.id))!.photo_key).toBe(photoKey);
  });

  it('approving an older avatar does not delete a newer one', async () => {
    const s = setup();
    await seedRows(env, { user: [u('r2', 'Pat')] });
    const older = await createStock(s, 'r2');
    await s.request(`/api/avatars/${older}`, { headers: authAs('r2') });
    await env.DB.prepare('UPDATE avatar SET created_at = created_at - 60000 WHERE id = ?').bind(older).run();
    const newer = await createStock(s, 'r2');
    await s.request(`/api/avatars/${newer}`, { headers: authAs('r2') });
    expect((await s.request(`/api/avatars/${older}/approve`, json('r2', 'POST'))).status).toBe(200);
    expect((await row(newer))!.status).toBe('ready');
    expect(s.f.deleteAgent).not.toHaveBeenCalled();
    // Approving the newer one then retires the older.
    expect((await s.request(`/api/avatars/${newer}/approve`, json('r2', 'POST'))).status).toBe(200);
    expect(await row(older)).toBeNull();
  });

  it("approving a redo while a child is on a call with the old avatar defers deleting the old agent until that call ends", async () => {
    const s = setup();
    await seedRows(env, { user: [u('r3', 'Pat')], family: [{ id: 'r3.fam', created_at: NOW }], child: [{ id: 'r3.kid', family_id: 'r3.fam', name: 'Mia', timezone: 'UTC' }] });
    const first = await createStock(s, 'r3');
    await s.request(`/api/avatars/${first}`, { headers: authAs('r3') });
    await s.request(`/api/avatars/${first}/approve`, json('r3', 'POST'));
    await env.DB.prepare('UPDATE avatar SET created_at = created_at - 60000 WHERE id = ?').bind(first).run();
    await seedRows(env, {
      comfort_session: [{ id: 'r3.live', child_id: 'r3.kid', avatar_id: first, caregiver_user_id: 'r3', started_at: Date.now(), status: 'active' }],
      comfort_plan: [{ child_id: 'r3.kid', avatar_id: first, parent_title: 'Mama' }],
    });
    const second = await createStock(s, 'r3');
    await s.request(`/api/avatars/${second}`, { headers: authAs('r3') });
    expect((await s.request(`/api/avatars/${second}/approve`, json('r3', 'POST'))).status).toBe(200);
    expect(s.f.deleteAgent).not.toHaveBeenCalled();
    expect(s.f.deleteCompanion).not.toHaveBeenCalled();
    // The old one is out of sight (no new calls, not listed) but its row stays for the live call.
    expect((await row(first))!.status).toBe('retired');
    const mine = (await (await s.request('/api/avatars/mine', { headers: authAs('r3') })).json()) as { id: string }[];
    expect(mine.map((a) => a.id)).toEqual([second]);
    expect((await s.request(`/api/avatars/${first}`, { headers: authAs('r3') })).status).toBe(404);
    expect((await env.DB.prepare('SELECT avatar_id FROM comfort_plan WHERE child_id = ?').bind('r3.kid').first())!.avatar_id).toBe(second);
    // The sweep while the call is live: still nothing deleted.
    await finishDeferredRetirements(env as Env, s.f as never);
    expect(s.f.deleteAgent).not.toHaveBeenCalled();
    // The call ends: the next sweep deletes the old agent and companion and the row; the session moves over.
    await env.DB.prepare(`UPDATE comfort_session SET status = 'closed', ended_at = ? WHERE id = 'r3.live'`).bind(Date.now()).run();
    await finishDeferredRetirements(env as Env, s.f as never);
    expect(s.f.deleteAgent).toHaveBeenCalledWith('agent1');
    expect(s.f.deleteCompanion).toHaveBeenCalledWith('comp1');
    expect(await row(first)).toBeNull();
    expect((await env.DB.prepare('SELECT avatar_id FROM comfort_session WHERE id = ?').bind('r3.live').first())!.avatar_id).toBe(second);
  });

  it('an unfinished recording gets plain copy, no tech words', async () => {
    const s = setup();
    await seedRows(env, { user: [u('r4', 'Pat')] });
    const videoKey = await finishedUpload('r4', 'avatar-video', { completed_at: null });
    const { out } = await post(s, 'r4', { kind: 'video', videoKey, ...twin, ...consent });
    expect(out.error.message).toBe("That recording didn't finish uploading. Please try again.");
  });

  it('GET /avatars/ethnicities proxies Napster and caches the list', async () => {
    const s = setup();
    await seedRows(env, { user: [u('k12', 'Pat')] });
    const r1 = await s.request('/api/avatars/ethnicities', { headers: authAs('k12') });
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ ethnicities: ['asian', 'black', 'south asian', 'white'] });
    const r2 = await s.request('/api/avatars/ethnicities', { headers: authAs('k12') });
    expect(await r2.json()).toEqual({ ethnicities: ['asian', 'black', 'south asian', 'white'] });
    expect(s.f.listEthnicities).toHaveBeenCalledTimes(1);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const s2 = setup();
    s2.f.listEthnicities.mockRejectedValueOnce(new NapsterError(500, 'HTTP_500'));
    const bad = await s2.request('/api/avatars/ethnicities', { headers: authAs('k12') });
    expect(bad.status).toBe(502);
    err.mockRestore();
  });
});

// ---- Fix wave (final review I1, I2, I3) --------------------------------------------------------------------------

describe('test calls and edits (final review)', () => {
  const billingOn = { NAPSTER_FLAG_FUNCTION_ID: 'fn1', BILLING_ENABLED: '1' } as Partial<Env>;
  const testCall = (s: ReturnType<typeof setup>, user: string, id: string) => s.request(`/api/avatars/${id}/test-session`, json(user, 'POST'));

  it('I1: with billing on, the test-session answer tells the app the 2-minute limit; off, it carries none', async () => {
    const s = setup(fake(), billingOn);
    await seedRows(env, { user: [u('fw1', 'P')] });
    const id = await ready(s, 'fw1');
    const out = (await (await testCall(s, 'fw1', id)).json()) as { maxCallMs?: number };
    expect(out.maxCallMs).toBe(120_000);
    const off = setup();
    await seedRows(env, { user: [u('fw1b', 'P')] });
    const id2 = await ready(off, 'fw1b');
    const out2 = (await (await testCall(off, 'fw1b', id2)).json()) as Record<string, unknown>;
    expect(out2).not.toHaveProperty('maxCallMs');
  });

  it('I2: the 4th test call is refused with its own code and honest copy', async () => {
    const s = setup(fake(), billingOn);
    await seedRows(env, { user: [u('fw2', 'P')] });
    const id = await ready(s, 'fw2');
    for (let i = 0; i < 3; i++) expect((await testCall(s, 'fw2', id)).status).toBe(200);
    const fourth = await testCall(s, 'fw2', id);
    const out = (await fourth.json()) as { error: { code: string; message: string } };
    expect(fourth.status).toBe(409);
    expect(out.error).toEqual({ code: 'TEST_CALLS_USED', message: "You've used your 3 test calls for this avatar. You can approve it now." });
  });

  it('I2: a new avatar (redo) gets its own 3 test calls', async () => {
    const s = setup(fake(), billingOn);
    await seedRows(env, { user: [u('fw3', 'P')] });
    const first = await ready(s, 'fw3');
    for (let i = 0; i < 3; i++) await testCall(s, 'fw3', first);
    expect((await testCall(s, 'fw3', first)).status).toBe(409);
    const second = await ready(s, 'fw3');
    for (let i = 0; i < 3; i++) expect((await testCall(s, 'fw3', second)).status).toBe(200);
  });

  it('I2: a new photo (a new build, counted toward the monthly limit) gets fresh test calls; a voice change does not', async () => {
    const s = setup(fake(), billingOn);
    await seedRows(env, { user: [u('fw4', 'P')] });
    const id = await ready(s, 'fw4');
    for (let i = 0; i < 3; i++) await testCall(s, 'fw4', id);
    // Same row, new voice: still the same build, so the 3 calls stay used.
    await s.request(`/api/avatars/${id}`, json('fw4', 'PATCH', { voiceId: 'sage' }));
    expect((await testCall(s, 'fw4', id)).status).toBe(409);
    // Make the earlier calls clearly older than the rebuild, then change the photo.
    await env.DB.prepare('UPDATE comfort_session SET started_at = started_at - 10000 WHERE avatar_id = ?').bind(id).run();
    const nk = makeMediaKey('avatar', 'fw4', 'image/png');
    expect((await s.request(`/api/avatars/${id}`, json('fw4', 'PATCH', { photoKey: nk, consentName: 'Pat Doe', consentAccepted: true }))).status).toBe(200);
    await s.request(`/api/avatars/${id}`, { headers: authAs('fw4') }); // agent made again -> ready
    for (let i = 0; i < 3; i++) expect((await testCall(s, 'fw4', id)).status).toBe(200);
    expect((await testCall(s, 'fw4', id)).status).toBe(409);
  });

  it('I3: a twin keeps its own voice: a voiceId PATCH is refused and Napster is never patched', async () => {
    const s = setup();
    await seedRows(env, { user: [u('fw5', 'Pat Doe')] });
    const videoKey = await finishedUpload('fw5', 'avatar-video');
    const { out } = await post(s, 'fw5', { kind: 'video', videoKey, ...twin, ...consent });
    await s.request(`/api/avatars/${out.id}`, { headers: authAs('fw5') });
    await s.request(`/api/avatars/${out.id}/approve`, json('fw5', 'POST'));
    const res = await s.request(`/api/avatars/${out.id}`, json('fw5', 'PATCH', { voiceId: 'sage' }));
    const b = (await res.json()) as { error: { code: string; message: string } };
    expect([res.status, b.error.code]).toEqual([400, 'INVALID']);
    expect(b.error.message).toBe('To change this avatar, make a new one');
    expect(s.f.patchAgent).not.toHaveBeenCalled();
    expect(await row(out.id)).toMatchObject({ status: 'approved', voice_id: 'custom:twin1' });

    const voiceKey = await finishedUpload('fw5', 'avatar-voice');
    const pv = await post(s, 'fw5', { kind: 'photo_voice', photoKey: makeMediaKey('avatar', 'fw5', 'image/jpeg'), voiceKey, ...twin, ...consent });
    const res2 = await s.request(`/api/avatars/${pv.out.id}`, json('fw5', 'PATCH', { voiceId: 'sage' }));
    expect(res2.status).toBe(400);
    expect((await row(pv.out.id))!.voice_id).toBe('custom:twin2');
  });
});
