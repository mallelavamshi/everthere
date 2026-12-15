import { describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { createOwnerApp } from '../src/owner/app';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { sha256Hex } from '../src/lib/crypto';
import { findCleanupCandidates } from '../src/services/cleanup';
import { buildFamilyExport } from '../src/services/exports';
import { authAs, seedRows, testFetchProfile, testVerify } from './helpers';

const DAY = 86_400_000;
const NOW = Date.now();

const deleteSession = vi.fn(async (_id: string) => undefined);
const deleteAuthUser = vi.fn(async (_id: string) => undefined);
const napster = {
  deleteAgent: vi.fn(async (_id: string) => undefined),
  deleteCompanion: vi.fn(async (_id: string) => undefined),
};
const clerk = {
  createUser: vi.fn(async () => ({ id: 'unused' })),
  revokeSessions: vi.fn(async (_id: string) => {}),
  deleteUser: vi.fn(async (_id: string) => {}),
};
const deps = { napster: napster as never, napsterDeleteSession: deleteSession, deleteAuthUser, clerkAdmin: clerk };
const ownerApp = createOwnerApp({ verify: async (t) => ({ email: t }), ...deps });
const publicApp = createApp({ verify: testVerify, fetchProfile: testFetchProfile, ...deps });
const e: Env = { ...env, OWNER_EMAILS: 'boss@x.com' };

type Json = Record<string, any>;
const call = (method: string, path: string, who: string, body?: unknown, over: Env = e) =>
  ownerApp.request(
    path,
    {
      method,
      headers: { 'Cf-Access-Jwt-Assertion': who, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    over,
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
const put = (key: string, body = 'x') => env.MEDIA.put(key, body);
const has = async (key: string) => (await env.MEDIA.head(key)) !== null;

await seedRows(e, { owner_staff: [{ email: SAM, role: 'support', added_by: BOSS, added_at: 1 }] });

const user = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `User ${id}`, email: `${id}@x.com`, created_at: NOW, ...extra });

describe('family export', () => {
  const seed = async (p: string) => {
    await seedRows(e, {
      user: [user(`${p}.parent`, { parent_consent_at: NOW - 1000 }), user(`${p}.nanny`, { email: '' })],
      family: [{ id: `${p}.fam`, created_at: NOW }],
      family_member: [{ family_id: `${p}.fam`, user_id: `${p}.parent`, role: 'parent' }],
      nanny_login: [
        { user_id: `${p}.nanny`, family_id: `${p}.fam`, username: 'Nan', username_lc: `nan.${p}`, password_hash: 'SECRET-PASSWORD-HASH', created_by: `${p}.parent`, created_at: NOW },
      ],
      child: [{ id: `${p}.kid`, family_id: `${p}.fam`, name: 'Mia', photo_key: `child/${p}.fam/kid.jpg`, timezone: 'UTC' }],
      child_rules: [{ child_id: `${p}.kid`, max_call_min: 7 }],
      avatar: [
        {
          id: `${p}.av`, user_id: `${p}.parent`, napster_agent_id: `${p}.agent`, napster_companion_id: `${p}.comp`,
          photo_key: `avatar/${p}/a.jpg`, status: 'approved', consent_name: 'Pat Parent', consent_at: NOW - 500, created_at: NOW,
        },
      ],
      comfort_session: [
        {
          id: `${p}.s1`, napster_session_id: `${p}.ns1`, child_id: `${p}.kid`, avatar_id: `${p}.av`, caregiver_user_id: `${p}.parent`,
          started_at: NOW - 5000, ended_at: NOW - 1000, duration_s: 4, summary: 'A calm chat about the day',
          transcript_json: JSON.stringify([{ role: 'child', text: 'I had a bad dream' }]), status: 'closed', kind: 'child',
        },
      ],
      session_flag: [{ id: `${p}.f1`, session_id: `${p}.s1`, source: 'post', category: 'fear', severity: 'low', created_at: NOW }],
      family_subscription: [{ family_id: `${p}.fam`, status: 'active', is_trial: 0, updated_at: NOW }],
      revenuecat_event: [{ event_id: `${p}.ev`, received_at: NOW, family_id: `${p}.fam`, type: 'INITIAL_PURCHASE', product_id: 'plan_monthly' }],
    });
  };

  it('export contains transcripts and no napster secrets', async () => {
    await seed('x1');
    const path = '/owner/families/x1.fam/export';
    const good = { reason: 'parent asked for a copy', confirm: ' X1.PARENT@x.com ' };
    expect((await call('POST', path, SAM, good)).status).toBe(403);
    expect(await code(await call('POST', path, BOSS, { reason: 'parent asked for a copy', confirm: 'wrong@x.com' }))).toBe('CONFIRM_REQUIRED');
    expect((await call('POST', '/owner/families/nope/export', BOSS, good)).status).toBe(404);
    expect(await audits('family.export')).toHaveLength(0);

    const res = await call('POST', path, BOSS, good);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="everthere-family-x1.fam.json"');
    const text = await res.text();
    const body = JSON.parse(text) as Json;
    expect(body.calls).toHaveLength(1);
    expect(body.calls[0].summary).toBe('A calm chat about the day');
    expect(body.calls[0].transcript).toEqual([{ role: 'child', text: 'I had a bad dream' }]);
    expect(body.users[0].parentConsentAt).toBe(NOW - 1000);
    expect(body.avatars[0]).toMatchObject({ consentName: 'Pat Parent', napsterAgentId: 'x1.agent' });
    expect(body.children[0].rules.maxCallMin).toBe(7);
    expect(body.flags).toHaveLength(1);
    expect(body.subscription.status).toBe('active');
    expect(body.billingEvents[0].type).toBe('INITIAL_PURCHASE');
    expect(body.nannies[0]).toEqual(expect.objectContaining({ username: 'Nan' }));
    // Never a password hash or a Napster key.
    expect(text).not.toContain('SECRET-PASSWORD-HASH');
    expect(text).not.toContain(env.NAPSTER_API_KEY);
    expect(text).not.toMatch(/password/i);
    // Media: signed links, valid for at least 7 days.
    const link = body.media.find((m: Json) => m.key === 'child/x1.fam/kid.jpg');
    const exp = Number(new URL(link.url, 'http://x').searchParams.get('exp'));
    expect(exp).toBeGreaterThanOrEqual(Date.now() + 7 * DAY);
    expect(exp).toBeLessThan(Date.now() + 7 * DAY + 2 * 3_600_000);
    // Audited without any email or name.
    const row = (await audits('family.export'))[0]!;
    expect(row).toMatchObject({ target_type: 'family', target_id: 'x1.fam', actor_email: BOSS });
    expect(row.details_json ?? '').not.toContain('@');
  });

  it("leaves out another family's calls when a parent is in two families", async () => {
    await seed('x3');
    await seedRows(e, {
      family: [{ id: 'x3.other', created_at: NOW }],
      family_member: [{ family_id: 'x3.other', user_id: 'x3.parent', role: 'parent' }],
      child: [{ id: 'x3.otherkid', family_id: 'x3.other', name: 'Zed', timezone: 'UTC' }],
      comfort_session: [
        { id: 'x3.s2', child_id: 'x3.otherkid', avatar_id: 'x3.av', caregiver_user_id: 'x3.parent', started_at: NOW - 4000, summary: 'OTHER FAMILY', status: 'closed', kind: 'child' },
        { id: 'x3.s3', child_id: null, avatar_id: 'x3.av', caregiver_user_id: 'x3.parent', started_at: NOW - 3000, summary: 'own test call', status: 'closed', kind: 'test' },
      ],
    });
    const out = await buildFamilyExport(e, 'x3.fam', NOW);
    expect(out.calls.map((c) => c.id).sort()).toEqual(['x3.s1', 'x3.s3']);
    expect(JSON.stringify(out)).not.toContain('OTHER FAMILY');
  });

  it("leaves out alerts about another family's children when a parent is in two families", async () => {
    await seed('x4');
    await seedRows(e, {
      family: [{ id: 'x4.other', created_at: NOW }],
      family_member: [{ family_id: 'x4.other', user_id: 'x4.parent', role: 'parent' }],
      child: [{ id: 'x4.otherkid', family_id: 'x4.other', name: 'Zed', timezone: 'UTC' }],
      comfort_session: [{ id: 'x4.s2', child_id: 'x4.otherkid', avatar_id: 'x4.av', caregiver_user_id: 'x4.parent', started_at: NOW - 4000, status: 'closed', kind: 'child' }],
      session_flag: [{ id: 'x4.f2', session_id: 'x4.s2', source: 'live', category: 'injury', quote: 'zed fell', severity: 'high', created_at: NOW - 3500 }],
      alert: [
        // This family's: a call summary, a flag on its call, and a usage alert for its plan.
        { id: 'x4.a1', user_id: 'x4.parent', kind: 'summary', ref_id: 'x4.s1', title: 'This family call', body: 'ok', created_at: NOW - 100 },
        { id: 'x4.a2', user_id: 'x4.parent', kind: 'usage', ref_id: 'x4.fam:123', title: 'Minutes used', body: 'ok', created_at: NOW - 90 },
        // The other family's, addressed to the same parent.
        { id: 'x4.b1', user_id: 'x4.parent', kind: 'flag', ref_id: 'x4.s2', title: 'Heads up about Zed', body: 'OTHER FAMILY QUOTE', created_at: NOW - 80 },
        { id: 'x4.b2', user_id: 'x4.parent', kind: 'flag', ref_id: 'x4.f2', title: 'Heads up about Zed', body: 'OTHER FAMILY FLAG', created_at: NOW - 70 },
        { id: 'x4.b3', user_id: 'x4.parent', kind: 'usage', ref_id: 'x4.other:123', title: 'Minutes used', body: 'OTHER FAMILY PLAN', created_at: NOW - 60 },
        // An id that only starts like this family's id is not this family's.
        { id: 'x4.b4', user_id: 'x4.parent', kind: 'usage', ref_id: 'x4.family:1', title: 'Minutes used', body: 'LOOKALIKE', created_at: NOW - 50 },
      ],
    });
    const out = await buildFamilyExport(e, 'x4.fam', NOW);
    expect((out.alerts as Json[]).map((a) => a.id).sort()).toEqual(['x4.a1', 'x4.a2']);
    const text = JSON.stringify(out);
    for (const s of ['OTHER FAMILY', 'Zed', 'LOOKALIKE']) expect(text).not.toContain(s);
  });

  it('builds the same export directly', async () => {
    await seed('x2');
    const out = await buildFamilyExport(e, 'x2.fam', NOW);
    expect(out.family.id).toBe('x2.fam');
    expect(out.calls[0]!.transcript).toEqual([{ role: 'child', text: 'I had a bad dream' }]);
  });
});

describe('deletion requests', () => {
  const seedParent = async (p: string, email = `${p}@x.com`) => {
    await seedRows(e, {
      user: [user(p, { email })],
      family: [{ id: `${p}.fam`, created_at: NOW }],
      family_member: [{ family_id: `${p}.fam`, user_id: p, role: 'parent' }],
      child: [{ id: `${p}.kid`, family_id: `${p}.fam`, name: 'Mia', timezone: 'UTC' }],
    });
  };
  const create = (body: Json) => call('POST', '/owner/deletion-requests', BOSS, { channel: 'email', receivedAt: NOW - DAY, reason: 'parent emailed us', ...body });

  it('logs a request due in 30 days and lists it', async () => {
    const bad = { requesterEmail: 'a@x.com' };
    expect((await call('POST', '/owner/deletion-requests', SAM, { channel: 'email', receivedAt: NOW, reason: 'parent emailed us', ...bad })).status).toBe(403);
    expect(await code(await create({ ...bad, channel: 'in_app' }))).toBe('INVALID');
    expect(await code(await create({ requesterEmail: 'not-an-email' }))).toBe('INVALID');
    expect(await code(await create({ ...bad, familyId: 'no-such-family' }))).toBe('INVALID');
    const res = await create({ requesterEmail: '  Log.Me@X.com ', note: 'by email' });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as Json;
    const row = (await q<Json>('SELECT * FROM deletion_request WHERE id = ?', id))[0]!;
    expect(row).toMatchObject({ requester_email: 'log.me@x.com', status: 'open', channel: 'email', due_at: NOW - DAY + 30 * DAY });
    const list = (await (await call('GET', '/owner/deletion-requests?status=open', BOSS)).json()) as Json;
    const mine = list.requests.find((r: Json) => r.id === id);
    expect(mine).toMatchObject({ requesterEmail: 'log.me@x.com', overdue: false, status: 'open' });
    expect(await code(await call('GET', '/owner/deletion-requests?status=nope', BOSS))).toBe('INVALID');
    expect((await audits('deletion_request.create')).at(-1)!.details_json).toBe(JSON.stringify({ channel: 'email' }));
  });

  it('marks an old open request overdue', async () => {
    const { id } = (await (await create({ requesterEmail: 'old@x.com', receivedAt: NOW - 40 * DAY })).json()) as Json;
    const list = (await (await call('GET', '/owner/deletion-requests', BOSS)).json()) as Json;
    expect(list.requests.find((r: Json) => r.id === id).overdue).toBe(true);
  });

  it('carry-out erases the family and marks done', async () => {
    await seedParent('co1', 'Carry.Out@x.com');
    const { id } = (await (await create({ requesterEmail: 'Carry.Out@x.com' })).json()) as Json;
    const path = `/owner/deletion-requests/${id}/carry-out`;
    expect((await call('POST', path, SAM, { reason: 'as requested', confirm: 'DELETE carry.out@x.com' })).status).toBe(403);
    expect(await code(await call('POST', path, BOSS, { reason: 'as requested', confirm: 'DELETE someone@else.com' }))).toBe('CONFIRM_REQUIRED');
    expect(await q('SELECT 1 FROM user WHERE id = ?', 'co1')).toHaveLength(1);

    const res = await call('POST', path, BOSS, { reason: 'as requested', confirm: ' delete CARRY.out@x.com ' });
    expect(res.status).toBe(200);
    expect(await q('SELECT 1 FROM user WHERE id = ?', 'co1')).toHaveLength(0);
    expect(await q('SELECT 1 FROM family WHERE id = ?', 'co1.fam')).toHaveLength(0);
    expect(await q('SELECT 1 FROM child WHERE id = ?', 'co1.kid')).toHaveLength(0);
    expect(deleteAuthUser).toHaveBeenCalledWith('co1');
    const row = (await q<Json>('SELECT * FROM deletion_request WHERE id = ?', id))[0]!;
    expect(row.status).toBe('done');
    expect(row.completed_at).toBeGreaterThan(0);
    expect(row.requester_email).toBe(await sha256Hex('carry.out@x.com'));
    const a = (await audits('deletion_request.carry_out'))[0]!;
    expect(a.details_json).toBe(JSON.stringify({ parents: 1 }));
    expect(a.target_id).toBe(id);
    // Done is done: it can't be carried out or refused again.
    expect(await code(await call('POST', path, BOSS, { reason: 'as requested', confirm: 'DELETE carry.out@x.com' }))).toBe('INVALID');
    expect(await code(await call('POST', `/owner/deletion-requests/${id}/refuse`, BOSS, { reason: 'nothing to do', note: 'x' }))).toBe('INVALID');
  });

  it('erases every parent of a named family', async () => {
    await seedParent('co2');
    await seedRows(e, { user: [user('co2b')], family_member: [{ family_id: 'co2.fam', user_id: 'co2b', role: 'parent' }] });
    const { id } = (await (await create({ requesterEmail: 'co2@x.com', familyId: 'co2.fam' })).json()) as Json;
    const res = await call('POST', `/owner/deletion-requests/${id}/carry-out`, BOSS, { reason: 'as requested', confirm: 'DELETE co2@x.com' });
    expect(res.status).toBe(200);
    expect(await q('SELECT 1 FROM user WHERE id IN (?, ?)', 'co2', 'co2b')).toHaveLength(0);
    expect(await q('SELECT 1 FROM family WHERE id = ?', 'co2.fam')).toHaveLength(0);
    expect((await audits('deletion_request.carry_out')).at(-1)!.details_json).toBe(JSON.stringify({ parents: 2 }));
  });

  it('leaves the request open when there is no such account', async () => {
    const { id } = (await (await create({ requesterEmail: 'ghost@x.com' })).json()) as Json;
    const res = await call('POST', `/owner/deletion-requests/${id}/carry-out`, BOSS, { reason: 'as requested', confirm: 'DELETE ghost@x.com' });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Json;
    expect(body.error.code).toBe('INVALID');
    expect(body.error.message).toBe("We couldn't find an account for that email.");
    expect((await q<Json>('SELECT status FROM deletion_request WHERE id = ?', id))[0]!.status).toBe('open');
    expect((await call('POST', '/owner/deletion-requests/none/carry-out', BOSS, { reason: 'as requested', confirm: 'DELETE x' })).status).toBe(404);
  });

  it('keeps the request open when the sign-in account delete fails, and a retry finishes it', async () => {
    await seedParent('co3');
    let failing = true;
    const flaky = vi.fn(async (_id: string) => {
      if (failing) throw new Error('clerk down');
    });
    const app = createOwnerApp({ verify: async (t) => ({ email: t }), ...deps, deleteAuthUser: flaky });
    const { id } = (await (await create({ requesterEmail: 'co3@x.com' })).json()) as Json;
    const send = () =>
      app.request(
        `/owner/deletion-requests/${id}/carry-out`,
        { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': BOSS, 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'as requested', confirm: 'DELETE co3@x.com' }) },
        e,
      );
    expect((await send()).status).toBeGreaterThanOrEqual(500);
    const row = (await q<Json>('SELECT status, requester_email, erase_user_ids, family_id FROM deletion_request WHERE id = ?', id))[0]!;
    expect(row).toEqual({ status: 'open', requester_email: 'co3@x.com', erase_user_ids: JSON.stringify(['co3']), family_id: 'co3.fam' });
    expect(await q('SELECT 1 FROM user WHERE id = ?', 'co3')).toHaveLength(0); // the data is gone already
    const started = (await audits('deletion_request.carry_out_started')).filter((r) => r.target_id === id);
    expect(started).toHaveLength(1);
    expect(started[0]!.details_json).toBe(JSON.stringify({ parents: 1 }));
    expect(await audits('deletion_request.carry_out').then((r) => r.filter((x) => x.target_id === id))).toHaveLength(0);

    failing = false;
    flaky.mockClear();
    expect((await send()).status).toBe(200);
    expect(flaky).toHaveBeenCalledWith('co3');
    expect((await q<Json>('SELECT status, requester_email FROM deletion_request WHERE id = ?', id))[0]).toEqual({
      status: 'done',
      requester_email: await sha256Hex('co3@x.com'),
    });
    expect((await audits('deletion_request.carry_out')).filter((r) => r.target_id === id)).toHaveLength(1);
    expect((await audits('deletion_request.carry_out_started')).filter((r) => r.target_id === id)).toHaveLength(1);
  });

  it("refuses a named family when the email isn't one of its parents", async () => {
    await seedParent('co4');
    const { id } = (await (await create({ requesterEmail: 'stranger@x.com', familyId: 'co4.fam' })).json()) as Json;
    const res = await call('POST', `/owner/deletion-requests/${id}/carry-out`, BOSS, { reason: 'as requested', confirm: 'DELETE stranger@x.com' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as Json).error.message).toBe("That email isn't a parent in this family.");
    expect(await q('SELECT 1 FROM user WHERE id = ?', 'co4')).toHaveLength(1);
    expect((await q<Json>('SELECT status, erase_user_ids FROM deletion_request WHERE id = ?', id))[0]).toEqual({ status: 'open', erase_user_ids: null });
  });

  it("won't carry out a request with no email, or one that would erase a demo account", async () => {
    await env.DB
      .prepare(`INSERT INTO deletion_request (id, received_at, channel, requester_email, status, due_at) VALUES ('co5.noemail', ?, 'other', NULL, 'open', ?)`)
      .bind(NOW, NOW + DAY)
      .run();
    expect(await code(await call('POST', '/owner/deletion-requests/co5.noemail/carry-out', BOSS, { reason: 'as requested', confirm: 'DELETE ' }))).toBe('INVALID');
    await seedRows(e, {
      user: [user('co6', { is_demo: 1 })],
      family: [{ id: 'co6.fam', created_at: NOW }],
      family_member: [{ family_id: 'co6.fam', user_id: 'co6', role: 'parent' }],
    });
    const { id } = (await (await create({ requesterEmail: 'co6@x.com' })).json()) as Json;
    const res = await call('POST', `/owner/deletion-requests/${id}/carry-out`, BOSS, { reason: 'as requested', confirm: 'DELETE co6@x.com' });
    expect(((await res.json()) as Json).error.message).toBe("Demo accounts can't be erased.");
    expect(await q('SELECT 1 FROM user WHERE id = ?', 'co6')).toHaveLength(1);
  });

  it('accepts a long confirmation for a long address', async () => {
    const long = `${'a'.repeat(60)}@${'b'.repeat(60)}.com`;
    const { id } = (await (await create({ requesterEmail: long })).json()) as Json;
    const res = await call('POST', `/owner/deletion-requests/${id}/carry-out`, BOSS, { reason: 'as requested', confirm: `DELETE ${long}${' '.repeat(150)}` });
    expect(res.status).toBe(400); // past the field limit would be INVALID too; here the account is simply missing
    expect(((await res.json()) as Json).error.message).toBe("We couldn't find an account for that email.");
  });

  it('refuses a request and hashes the address', async () => {
    const { id } = (await (await create({ requesterEmail: 'No.Thanks@x.com' })).json()) as Json;
    const path = `/owner/deletion-requests/${id}/refuse`;
    expect(await code(await call('POST', path, BOSS, { reason: 'abc', note: 'we cannot verify them' }))).toBe('INVALID');
    expect((await call('POST', path, SAM, { reason: 'could not verify', note: 'we cannot verify them' })).status).toBe(403);
    const res = await call('POST', path, BOSS, { reason: 'could not verify', note: 'we cannot verify them' });
    expect(res.status).toBe(200);
    const row = (await q<Json>('SELECT * FROM deletion_request WHERE id = ?', id))[0]!;
    expect(row).toMatchObject({ status: 'refused', note: 'we cannot verify them', requester_email: await sha256Hex('no.thanks@x.com') });
    expect(row.completed_at).toBeGreaterThan(0);
    expect((await audits('deletion_request.refuse')).at(-1)!.details_json).toBe(JSON.stringify({}));
    const refused = (await (await call('GET', '/owner/deletion-requests?status=refused', BOSS)).json()) as Json;
    expect(refused.requests.find((r: Json) => r.id === id)).toMatchObject({ status: 'refused', requesterEmail: null });
  });

  it('in-app delete logs a done request with a hashed email', async () => {
    await seedParent('ia1', 'In.App@x.com');
    const res = await publicApp.request(
      '/api/me',
      { method: 'DELETE', headers: { ...authAs('ia1'), 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'DELETE' }) },
      e,
    );
    expect(res.status).toBe(200);
    const hash = await sha256Hex('in.app@x.com');
    const rows = await q<Json>('SELECT * FROM deletion_request WHERE requester_email = ?', hash);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: 'in_app', status: 'done', due_at: null });
    expect(rows[0]!.completed_at).toBe(rows[0]!.received_at);
    expect(JSON.stringify(await q('SELECT * FROM deletion_request'))).not.toContain('in.app@x.com');
  });
});

describe('consent records', () => {
  it('lists families with a child and no consent, only where consent is required', async () => {
    await seedRows(e, {
      user: [user('cn1', { parent_consent_at: null }), user('cn2', { parent_consent_at: NOW }), user('cn3')],
      family: [{ id: 'cn1.fam', created_at: NOW }, { id: 'cn2.fam', created_at: NOW }, { id: 'cn3.fam', created_at: NOW }],
      family_member: [
        { family_id: 'cn1.fam', user_id: 'cn1', role: 'parent' },
        { family_id: 'cn2.fam', user_id: 'cn2', role: 'parent' },
        { family_id: 'cn3.fam', user_id: 'cn3', role: 'parent' },
      ],
      child: [
        { id: 'cn1.kid', family_id: 'cn1.fam', name: 'A', timezone: 'UTC' },
        { id: 'cn2.kid', family_id: 'cn2.fam', name: 'B', timezone: 'UTC' },
      ],
      avatar: [{ id: 'cn1.av', user_id: 'cn1', status: 'approved', consent_name: 'Pat Parent', consent_at: NOW, created_at: NOW }],
    });
    const off = (await (await call('GET', '/owner/privacy/consent', BOSS)).json()) as Json;
    expect(off).toMatchObject({ required: false, families: [] });
    const on: Env = { ...e, REQUIRE_PARENT_CONSENT: '1' };
    const res = await call('GET', '/owner/privacy/consent', BOSS, undefined, on);
    const body = (await res.json()) as Json;
    expect(body.required).toBe(true);
    const ids = body.families.map((f: Json) => f.familyId);
    expect(ids).toContain('cn1.fam');
    expect(ids).not.toContain('cn2.fam'); // consented
    expect(ids).not.toContain('cn3.fam'); // no child yet
    const f = body.families.find((x: Json) => x.familyId === 'cn1.fam');
    expect(f.parents[0]).toMatchObject({ id: 'cn1', parentConsentAt: null });
    expect(f.avatars[0]).toMatchObject({ id: 'cn1.av', consentName: 'Pat Parent' });
    expect((await call('GET', '/owner/privacy/consent', SAM, undefined, on)).status).toBe(403);
  });
});

describe('recording cleanup', () => {
  const OLD = NOW - 10 * DAY;
  const up = (id: string, key: string, over: Record<string, unknown> = {}) => ({
    id, user_id: 'cl.user', key, purpose: 'avatar-video', created_at: OLD - DAY, completed_at: OLD, ...over,
  });
  const avatar = (id: string, over: Record<string, unknown> = {}) => ({ id, user_id: 'cl.user', status: 'approved', created_at: OLD, ...over });
  const candidates = async () => (await q<{ r2_key: string; reason: string; size: number | null; deleted_at: number | null }>('SELECT * FROM cleanup_candidate ORDER BY r2_key'));

  it('candidates skip a key a retired avatar still uses, an incomplete upload and a 3-day-old upload', async () => {
    const keys = {
      orphan: 'avatar-video/cl.user/orphan-aaaaaaaaaaaaaaaaaaaaaaa.mp4',
      retiredUses: 'avatar-video/cl.user/retired-aaaaaaaaaaaaaaaaaaaaaa.mp4',
      demoUses: 'avatar/cl.user/demo.jpg',
      incomplete: 'avatar-video/cl.user/incomplete-aaaaaaaaaaaaaaaaaaa.mp4',
      young: 'avatar-video/cl.user/young-aaaaaaaaaaaaaaaaaaaaaaaa.mp4',
      missing: 'avatar-video/cl.user/missing-aaaaaaaaaaaaaaaaaaaaaa.mp4',
      failedVideo: 'avatar-video/cl.user/failed-aaaaaaaaaaaaaaaaaaaaaaa.mp4',
      failedPhoto: 'avatar/cl.user/failed.jpg',
      failedShared: 'avatar/cl.user/shared.jpg',
      neverApproved: 'avatar-voice/cl.user/never-aaaaaaaaaaaaaaaaaaaaaaaa.m4a',
      failedYoung: 'avatar-video/cl.user/fyoung-aaaaaaaaaaaaaaaaaaaaaaa.mp4',
    };
    for (const k of Object.values(keys)) if (k !== keys.missing) await put(k, 'abcd');
    await seedRows(e, {
      upload: [
        up('cl.u1', keys.orphan),
        up('cl.u2', keys.retiredUses),
        up('cl.u3', keys.demoUses, { purpose: 'avatar' }),
        up('cl.u4', keys.incomplete, { completed_at: null, r2_upload_id: 'mp' }),
        up('cl.u5', keys.young, { created_at: NOW - 3 * DAY, completed_at: NOW - 3 * DAY }),
        up('cl.u6', keys.missing),
      ],
      avatar: [
        avatar('cl.a1', { status: 'retired', approved_at: OLD, photo_key: 'x', source_video_key: keys.retiredUses }),
        avatar('cl.a2', { status: 'failed', source_video_key: keys.failedVideo, photo_key: keys.failedPhoto }),
        avatar('cl.a3', { status: 'retired', approved_at: null, source_voice_key: keys.neverApproved }),
        // A newer avatar reuses the failed one's selfie (a redo): that photo is not a candidate.
        avatar('cl.a4', { status: 'creating', retry_of: 'cl.a2', photo_key: keys.failedPhoto }),
        avatar('cl.a5', { status: 'failed', created_at: NOW - 2 * DAY, source_video_key: keys.failedYoung }),
        avatar('cl.a6', { status: 'failed', photo_key: keys.failedShared }),
        avatar('cl.a7', { status: 'approved', source_video_key: keys.failedShared }),
      ],
      demo_avatar: [{ id: 'cl.d1', photo_key: keys.demoUses, parent_title: 'Mom', added_at: OLD, removed_at: null }],
    });
    const { found } = await findCleanupCandidates(e, NOW);
    const rows = await candidates();
    const byKey = Object.fromEntries(rows.map((r) => [r.r2_key, r]));
    expect(byKey[keys.orphan]).toMatchObject({ reason: 'upload never used', size: 4, deleted_at: null });
    expect(byKey[keys.failedVideo]).toMatchObject({ reason: 'avatar failed' });
    expect(byKey[keys.neverApproved]).toMatchObject({ reason: 'avatar never approved' });
    for (const k of [keys.retiredUses, keys.demoUses, keys.incomplete, keys.young, keys.missing, keys.failedPhoto, keys.failedYoung, keys.failedShared]) {
      expect(byKey[k], k).toBeUndefined();
    }
    expect(found).toBe(3);
    // A second run adds nothing.
    expect((await findCleanupCandidates(e, NOW)).found).toBe(0);
  });

  it('lists candidates with the overdue count and the last run', async () => {
    await seedRows(e, {
      avatar: [
        avatar('dr.a1', { raw_delete_after: NOW - 1000, source_video_key: 'k1' }),
        avatar('dr.a2', { raw_delete_after: NOW - 3 * DAY, source_voice_key: 'k2' }),
        avatar('dr.a3', { raw_delete_after: NOW + DAY, source_video_key: 'k3' }),
        avatar('dr.a4', { raw_delete_after: NOW - 3 * DAY }), // nothing left to delete
      ],
      cron_run: [{ id: 'dr.run', name: 'findCleanupCandidates', started_at: NOW - 5000, finished_at: NOW - 4000, ok: 1 }],
    });
    expect((await call('GET', '/owner/cleanup', SAM)).status).toBe(403);
    const body = (await (await call('GET', '/owner/cleanup', BOSS)).json()) as Json;
    expect(body.dueRaw).toBeGreaterThanOrEqual(2);
    expect(body.overdueRaw).toBeGreaterThanOrEqual(1);
    expect(body.overdueRaw).toBeLessThan(body.dueRaw);
    expect(body.lastRun).toEqual({ at: NOW - 5000, ok: true });
    expect(body.candidates.every((c: Json) => typeof c.key === 'string' && 'foundAt' in c)).toBe(true);
  });

  it('delete re-checks and skips a key that became referenced', async () => {
    const a = 'avatar-video/dl.user/a-aaaaaaaaaaaaaaaaaaaaaaaaa.mp4';
    const b = 'avatar-video/dl.user/b-aaaaaaaaaaaaaaaaaaaaaaaaa.mp4';
    const c = 'avatar-video/dl.user/c-aaaaaaaaaaaaaaaaaaaaaaaaa.mp4';
    for (const k of [a, b, c]) await put(k);
    await seedRows(e, {
      upload: [up('dl.1', a, { user_id: 'dl.user' }), up('dl.2', b, { user_id: 'dl.user' }), up('dl.3', c, { user_id: 'dl.user' })],
      cleanup_candidate: [a, b, c, 'not-listed'].map((r2_key) => ({ r2_key, reason: 'upload never used', size: 1, found_at: NOW })),
      avatar: [avatar('dl.av', { user_id: 'dl.user', source_video_key: b })], // b was reused after it was listed
    });
    const path = '/owner/cleanup/delete';
    const keys = [a, b, 'unknown-key'];
    expect(await code(await call('POST', path, BOSS, { keys, reason: 'clean up' }))).toBe('CONFIRM_REQUIRED');
    expect((await call('POST', path, SAM, { keys, reason: 'clean up', confirm: 'DELETE' })).status).toBe(403);
    expect(await code(await call('POST', path, BOSS, { keys: [], reason: 'clean up', confirm: 'DELETE' }))).toBe('INVALID');
    expect(await code(await call('POST', path, BOSS, { keys: Array(501).fill('k'), reason: 'clean up', confirm: 'DELETE' }))).toBe('INVALID');
    expect(await has(a)).toBe(true);

    const res = await call('POST', path, BOSS, { keys, reason: 'clean up', confirm: ' delete ' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1, skipped: 2 });
    expect(await has(a)).toBe(false);
    expect(await has(b)).toBe(true);
    expect(await has(c)).toBe(true);
    const rows = Object.fromEntries((await candidates()).map((r) => [r.r2_key, r.deleted_at]));
    expect(rows[a]).toBeGreaterThan(0);
    expect(rows[b]).toBeNull();
    expect(await q('SELECT 1 FROM upload WHERE key = ?', a)).toHaveLength(0);
    expect((await audits('cleanup.delete')).at(-1)!.details_json).toBe(JSON.stringify({ deleted: 1, skipped: 2 }));
    const listed = (await (await call('GET', '/owner/cleanup', BOSS)).json()) as Json;
    expect(listed.candidates.map((x: Json) => x.key)).not.toContain(a);
  });

  it('hides a listed file that has been used again', async () => {
    const k = 'avatar-video/st.user/a-aaaaaaaaaaaaaaaaaaaaaaaaa.mp4';
    await put(k);
    await seedRows(e, {
      upload: [up('st.1', k, { user_id: 'st.user' })],
      cleanup_candidate: [{ r2_key: k, reason: 'upload never used', size: 1, found_at: NOW }],
    });
    const keysNow = async () => ((await (await call('GET', '/owner/cleanup', BOSS)).json()) as Json).candidates.map((x: Json) => x.key);
    expect(await keysNow()).toContain(k);
    await seedRows(e, { avatar: [avatar('st.av', { user_id: 'st.user', source_video_key: k })] });
    expect(await keysNow()).not.toContain(k);
  });

  it('counts a failed R2 delete as skipped', async () => {
    const k = 'avatar-video/dl2.user/a-aaaaaaaaaaaaaaaaaaaaaaaaa.mp4';
    await put(k);
    await seedRows(e, {
      upload: [up('dl2.1', k, { user_id: 'dl2.user' })],
      cleanup_candidate: [{ r2_key: k, reason: 'upload never used', size: 1, found_at: NOW }],
    });
    const bucket = new Proxy(env.MEDIA, {
      get(t, p) {
        if (p === 'delete') return async () => { throw new Error('r2 down'); };
        const v = Reflect.get(t, p);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    const res = await call('POST', '/owner/cleanup/delete', BOSS, { keys: [k], reason: 'clean up', confirm: 'DELETE' }, { ...e, MEDIA: bucket } as Env);
    expect(await res.json()).toEqual({ deleted: 0, skipped: 1 });
    expect((await candidates()).find((r) => r.r2_key === k)!.deleted_at).toBeNull();
    expect(await has(k)).toBe(true);
  });
});

describe('erasing a library avatar', () => {
  it("erasing a staff source account of a library avatar keeps its Napster agent", async () => {
    napster.deleteAgent.mockClear();
    napster.deleteCompanion.mockClear();
    await seedRows(e, {
      user: [user('lib1', { email: SAM })], // the owner's own test account (support staff)
      family: [{ id: 'lib1.fam', created_at: NOW }],
      family_member: [{ family_id: 'lib1.fam', user_id: 'lib1', role: 'parent' }],
      avatar: [
        { id: 'lib1.av', user_id: 'lib1', status: 'approved', napster_agent_id: 'lib1.agent', napster_companion_id: 'lib1.comp', photo_key: 'avatar/lib1/p.jpg', created_at: NOW },
        { id: 'lib1.own', user_id: 'lib1', status: 'approved', napster_agent_id: 'lib1.agent2', napster_companion_id: 'lib1.comp2', created_at: NOW },
      ],
      demo_avatar: [
        { id: 'lib1.d', source_avatar_id: 'lib1.av', napster_agent_id: 'lib1.agent', napster_companion_id: 'lib1.comp', photo_key: 'avatar/lib1/p.jpg', parent_title: 'Mom', added_at: NOW },
      ],
    });
    await put('avatar/lib1/p.jpg');
    const res = await publicApp.request(
      '/api/me',
      { method: 'DELETE', headers: { ...authAs('lib1'), 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'DELETE' }) },
      e,
    );
    expect(res.status).toBe(200);
    expect(napster.deleteAgent.mock.calls.map((c) => c[0])).toEqual(['lib1.agent2']);
    expect(napster.deleteCompanion.mock.calls.map((c) => c[0])).toEqual(['lib1.comp2']);
    // The library still shows that avatar's face.
    expect(await has('avatar/lib1/p.jpg')).toBe(true);
  });

  it("a customer deleting their account takes their avatar out of the library, with its face and agent", async () => {
    napster.deleteAgent.mockClear();
    napster.deleteCompanion.mockClear();
    await seedRows(e, {
      user: [user('lib2')],
      family: [{ id: 'lib2.fam', created_at: NOW }],
      family_member: [{ family_id: 'lib2.fam', user_id: 'lib2', role: 'parent' }],
      avatar: [{ id: 'lib2.av', user_id: 'lib2', status: 'approved', napster_agent_id: 'lib2.agent', napster_companion_id: 'lib2.comp', photo_key: 'avatar/lib2/p.jpg', created_at: NOW }],
      demo_avatar: [{ id: 'lib2.d', source_avatar_id: 'lib2.av', napster_agent_id: 'lib2.agent', napster_companion_id: 'lib2.comp', photo_key: 'avatar/lib2/p.jpg', parent_title: 'Mom', added_at: NOW }],
    });
    await put('avatar/lib2/p.jpg');
    const res = await publicApp.request(
      '/api/me',
      { method: 'DELETE', headers: { ...authAs('lib2'), 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'DELETE' }) },
      e,
    );
    expect(res.status).toBe(200);
    expect(await e.DB.prepare('SELECT id FROM demo_avatar WHERE id = ?').bind('lib2.d').all().then((r) => r.results)).toEqual([]);
    expect(napster.deleteAgent.mock.calls.map((c) => c[0])).toEqual(['lib2.agent']);
    expect(napster.deleteCompanion.mock.calls.map((c) => c[0])).toEqual(['lib2.comp']);
    expect(await has('avatar/lib2/p.jpg')).toBe(false);
  });
});
