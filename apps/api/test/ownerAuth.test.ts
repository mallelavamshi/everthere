import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { createOwnerApp } from '../src/owner/app';
import { verifyAccessJwt } from '../src/owner/accessJwt';
import type { Env } from '../src/env';
import { authAs, makeApp, seedRows } from './helpers';
import { makeAccessKeys, TEST_AUD, TEST_TEAM, type AccessKeys } from './ownerHelpers';
import wranglerToml from '../wrangler.toml?raw';

let keys: AccessKeys;
beforeAll(async () => {
  keys = await makeAccessKeys();
});

const opts = () => ({ teamDomain: TEST_TEAM, aud: TEST_AUD, now: Date.now(), jwks: async () => keys.jwks });
const ownerApp = () => createOwnerApp({ verify: (t) => verifyAccessJwt(t, opts()) });
const withEnv = (extra: Partial<Env>): Env => ({ ...env, ...extra });
const call = async (path: string, token: string | null, init: RequestInit = {}, e: Env = withEnv({ OWNER_EMAILS: 'boss@x.com' })) => {
  const headers = new Headers(init.headers);
  if (token) headers.set('Cf-Access-Jwt-Assertion', token);
  if (init.body) headers.set('content-type', 'application/json');
  return ownerApp().request(path, { ...init, headers }, e);
};
const count = async (sql: string) => (await env.DB.prepare(sql).first<{ n: number }>())!.n;

describe('owner sign-in', () => {
  it('an OWNER_EMAILS address is an owner (case-insensitive)', async () => {
    const res = await call('/owner/me', await keys.mint({ email: 'Boss@X.com' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: 'boss@x.com', role: 'owner' });
  });

  it('a support staff row is support; a removed row is 403', async () => {
    await seedRows(env, {
      owner_staff: [
        { email: 'sam@x.com', role: 'support', added_by: 'boss@x.com', added_at: 1 },
        { email: 'gone@x.com', role: 'support', added_by: 'boss@x.com', added_at: 1, removed_at: 2 },
      ],
    });
    const ok = await call('/owner/me', await keys.mint({ email: 'sam@x.com' }));
    expect(await ok.json()).toEqual({ email: 'sam@x.com', role: 'support' });
    expect((await call('/owner/me', await keys.mint({ email: 'gone@x.com' }))).status).toBe(403);
    expect((await call('/owner/me', await keys.mint({ email: 'stranger@x.com' }))).status).toBe(403);
  });

  it.each([
    ['expired', { exp: Math.floor(Date.now() / 1000) - 600 }],
    ['wrong aud', { aud: ['other'] }],
    ['wrong iss', { iss: 'https://evil.cloudflareaccess.com' }],
    ['not yet valid', { nbf: Math.floor(Date.now() / 1000) + 3600 }],
  ])('%s token is 401', async (_n, claims) => {
    const token = await keys.mint({ email: 'boss@x.com', ...claims });
    expect((await call('/owner/me', token)).status).toBe(401);
    await expect(verifyAccessJwt(token, opts())).rejects.toThrow();
  });

  it('an unknown kid, a tampered token and a token signed by another key are 401', async () => {
    const unknownKid = await keys.mint({ email: 'boss@x.com' }, { kid: 'nope' });
    expect((await call('/owner/me', unknownKid)).status).toBe(401);
    const good = await keys.mint({ email: 'boss@x.com' });
    const [h, , s] = good.split('.');
    const forgedBody = btoa(JSON.stringify({ iss: `https://${TEST_TEAM}`, aud: [TEST_AUD], email: 'x@x.com', exp: 9999999999 })).replace(/=+$/, '');
    expect((await call('/owner/me', `${h}.${forgedBody}.${s}`)).status).toBe(401);
    const other = await makeAccessKeys('k1');
    expect((await call('/owner/me', await other.mint({ email: 'boss@x.com' }))).status).toBe(401);
  });

  it('a parent bearer token is refused and the refusal is logged', async () => {
    const before = await count("SELECT COUNT(*) AS n FROM ops_event WHERE source = 'access'");
    const res = await ownerApp().request('/owner/me', { headers: authAs('u1') }, withEnv({ OWNER_DEV_EMAIL: '' }));
    expect(res.status).toBe(401);
    expect(await count("SELECT COUNT(*) AS n FROM ops_event WHERE source = 'access'")).toBe(before + 1);
  });

  it('the dev email works only when set and no token is sent', async () => {
    const res = await ownerApp().request('/owner/me', {}, withEnv({ OWNER_DEV_EMAIL: 'Dev@X.com' }));
    expect(await res.json()).toEqual({ email: 'dev@x.com', role: 'owner' });
  });

  it('a configured Access team disables the dev bypass', async () => {
    const res = await ownerApp().request('/owner/me', {}, withEnv({ OWNER_DEV_EMAIL: 'dev@x.com', ACCESS_TEAM_DOMAIN: TEST_TEAM }));
    expect(res.status).toBe(401);
  });

  it('a token is always verified, never bypassed by the dev email', async () => {
    const res = await call('/owner/me', 'not.a.jwt', {}, withEnv({ OWNER_DEV_EMAIL: 'dev@x.com' }));
    expect(res.status).toBe(401);
  });

  it('the default check fails closed when the Access settings are empty', async () => {
    const res = await createOwnerApp().request(
      '/owner/me',
      { headers: { 'Cf-Access-Jwt-Assertion': await keys.mint({ email: 'boss@x.com' }) } },
      withEnv({ ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '', OWNER_DEV_EMAIL: '' }),
    );
    expect(res.status).toBe(401);
  });

  it('a change that is not sent as JSON is refused before anything happens (a form on another site)', async () => {
    await seedRows(env, { family: [{ id: 'csrf_f', created_at: 1 }] });
    const token = await keys.mint({ email: 'boss@x.com' });
    const forged = '{"minutes":1000,"reason":"thank you!","x":"="}';
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', null]) {
      const headers: Record<string, string> = { 'Cf-Access-Jwt-Assertion': token };
      if (type) headers['content-type'] = type;
      const res = await ownerApp().request('/owner/families/csrf_f/grant-minutes', { method: 'POST', headers, body: forged }, withEnv({ OWNER_EMAILS: 'boss@x.com' }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: { code: 'INVALID', message: 'Changes can only be made from the console. Reload the console and try again.' } });
    }
    // Nothing was granted or audited; JSON (with a charset) still goes through to the route's own checks.
    expect(await count(`SELECT COUNT(*) AS n FROM minute_pack WHERE family_id = 'csrf_f'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM audit_log WHERE target_id = 'csrf_f'`)).toBe(0);
    const json = await ownerApp().request(
      '/owner/families/csrf_f/grant-minutes',
      { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': token, 'content-type': 'application/json; charset=utf-8' }, body: forged },
      withEnv({ OWNER_EMAILS: 'boss@x.com' }),
    );
    expect(json.status).toBe(200);
    // Reads need no content type.
    expect((await call('/owner/me', token)).status).toBe(200);
  });

  it('OWNER_EMAILS is never a committed var (it is a Worker secret, which a same-named var would block)', () => {
    expect(wranglerToml).not.toMatch(/^\s*OWNER_EMAILS\s*=/m);
  });

  it('the public app has no /owner routes', async () => {
    const app = makeApp();
    expect((await app.request('/owner/me')).status).toBe(404);
    expect((await app.request('/api/owner/me')).status).toBe(401);
  });
});

describe('staff routes', () => {
  it('support cannot add staff', async () => {
    await seedRows(env, { owner_staff: [{ email: 'sup@x.com', role: 'support', added_by: 'b', added_at: 1 }] });
    const res = await call('/owner/staff', await keys.mint({ email: 'sup@x.com' }), {
      method: 'POST',
      body: JSON.stringify({ email: 'new@x.com', role: 'support', reason: 'Needs access' }),
    });
    expect(res.status).toBe(403);
    expect((await call('/owner/staff', await keys.mint({ email: 'sup@x.com' }))).status).toBe(403);
  });

  it('adding staff writes an audit row with no email in details', async () => {
    const token = await keys.mint({ email: 'boss@x.com' });
    const res = await call('/owner/staff', token, {
      method: 'POST',
      body: JSON.stringify({ email: 'Helper@X.com', role: 'support', reason: 'New support hire' }),
    });
    expect(res.status).toBe(200);
    const row = await env.DB.prepare('SELECT * FROM owner_staff WHERE email = ?').bind('helper@x.com').first<Record<string, unknown>>();
    expect(row).toMatchObject({ role: 'support', added_by: 'boss@x.com', removed_at: null });
    const audit = await env.DB
      .prepare("SELECT * FROM audit_log WHERE action = 'staff.add' ORDER BY at DESC LIMIT 1")
      .first<{ actor_email: string; target_id: string; details_json: string; reason: string }>();
    expect(audit!.actor_email).toBe('boss@x.com');
    expect(audit!.reason).toBe('New support hire');
    expect(JSON.parse(audit!.details_json)).toEqual({ role: 'support' });
    expect(audit!.details_json).not.toContain('@');
    expect(audit!.target_id).not.toContain('@');
    const list = (await (await call('/owner/staff', token)).json()) as { staff: { email: string }[] };
    expect(list.staff.map((s) => s.email)).toContain('helper@x.com');
  });

  it('changes a role, removes a member, refuses removing yourself, and re-adds a removed member', async () => {
    const token = await keys.mint({ email: 'boss@x.com' });
    await seedRows(env, { owner_staff: [{ email: 'mid@x.com', role: 'support', added_by: 'b', added_at: 1 }, { email: 'other@x.com', role: 'owner', added_by: 'b', added_at: 1 }] });
    const patch = await call('/owner/staff/mid%40x.com', token, { method: 'PATCH', body: JSON.stringify({ role: 'owner', reason: 'Promoted' }) });
    expect(patch.status).toBe(200);
    expect((await env.DB.prepare('SELECT role FROM owner_staff WHERE email = ?').bind('mid@x.com').first<{ role: string }>())!.role).toBe('owner');
    const del = await call('/owner/staff/mid%40x.com', token, { method: 'DELETE', body: JSON.stringify({ reason: 'Left the team' }) });
    expect(del.status).toBe(200);
    expect((await call('/owner/me', await keys.mint({ email: 'mid@x.com' }))).status).toBe(403);
    const self = await call('/owner/staff/boss%40x.com', token, { method: 'DELETE', body: JSON.stringify({ reason: 'Remove myself' }) });
    expect(self.status).toBe(400);
    const missing = await call('/owner/staff/ghost%40x.com', token, { method: 'DELETE', body: JSON.stringify({ reason: 'Not there' }) });
    expect(missing.status).toBe(404);
    const readd = await call('/owner/staff', token, { method: 'POST', body: JSON.stringify({ email: 'mid@x.com', role: 'support', reason: 'Came back' }) });
    expect(readd.status).toBe(200);
    expect((await call('/owner/me', await keys.mint({ email: 'mid@x.com' }))).status).toBe(200);
  });

  it('refuses changing your own role and demoting or removing the last owner, with no audit row', async () => {
    const boss = await keys.mint({ email: 'boss@x.com' });
    await seedRows(env, { owner_staff: [{ email: 'lone@x.com', role: 'owner', added_by: 'b', added_at: 1 }] });
    await env.DB.prepare("UPDATE owner_staff SET removed_at = 1 WHERE role = 'owner' AND email <> 'lone@x.com'").run();
    const before = await count('SELECT COUNT(*) AS n FROM audit_log');
    const self = await call('/owner/staff/boss%40x.com', boss, { method: 'PATCH', body: JSON.stringify({ role: 'support', reason: 'Demote me' }) });
    expect(self.status).toBe(400);
    expect(((await self.json()) as { error: { message: string } }).error.message).toBe("You can't change your own role. Ask another owner.");
    // With no OWNER_EMAILS owner (here the local dev sign-in, which isn't in the list), the last owner row stays.
    const noBootstrap = withEnv({ OWNER_EMAILS: '', OWNER_DEV_EMAIL: 'dev@x.com', ACCESS_TEAM_DOMAIN: '' });
    const demote = await call('/owner/staff/lone%40x.com', null, { method: 'PATCH', body: JSON.stringify({ role: 'support', reason: 'Demote last' }) }, noBootstrap);
    expect(demote.status).toBe(400);
    expect(((await demote.json()) as { error: { message: string } }).error.message).toBe('There must be at least one owner.');
    const remove = await call('/owner/staff/lone%40x.com', null, { method: 'DELETE', body: JSON.stringify({ reason: 'Remove last' }) }, noBootstrap);
    expect(remove.status).toBe(400);
    expect(await count('SELECT COUNT(*) AS n FROM audit_log')).toBe(before);
    expect((await env.DB.prepare('SELECT role FROM owner_staff WHERE email = ?').bind('lone@x.com').first<{ role: string }>())!.role).toBe('owner');
  });

  it('an OWNER_EMAILS owner counts as an owner, so the only owner row in the staff list can be demoted', async () => {
    const boss = await keys.mint({ email: 'boss@x.com' });
    await seedRows(env, { owner_staff: [{ email: 'solo@x.com', role: 'owner', added_by: 'b', added_at: 1 }] });
    await env.DB.prepare("UPDATE owner_staff SET removed_at = 1 WHERE role = 'owner' AND email <> 'solo@x.com'").run();
    const demote = await call('/owner/staff/solo%40x.com', boss, { method: 'PATCH', body: JSON.stringify({ role: 'support', reason: 'Demote, boss stays' }) });
    expect(demote.status).toBe(200);
    expect((await env.DB.prepare('SELECT role FROM owner_staff WHERE email = ?').bind('solo@x.com').first<{ role: string }>())!.role).toBe('support');
  });

  it('rejects a bad email or role', async () => {
    const token = await keys.mint({ email: 'boss@x.com' });
    const bad = await call('/owner/staff', token, { method: 'POST', body: JSON.stringify({ email: 'nope', role: 'god', reason: 'Testing' }) });
    expect(bad.status).toBe(400);
  });
});
