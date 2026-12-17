import { describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { createOwnerApp } from '../src/owner/app';
import { canReadTranscript, canSeeSummary, canViewChild } from '../src/auth/access';
import { resolveActing, signActingToken } from '../src/auth/acting';
import { clerkVerifiedEmail } from '../src/auth/clerkAdmin';
import { cloudflareSender, type EmailMessage, type EmailSender } from '../src/services/email';
import { sha256Hex } from '../src/lib/crypto';
import type { Env } from '../src/env';
import { authAs, makeApp, makeAppFor, seedRows } from './helpers';

const NOW = Date.now();
const BOSS = 'boss@x.com';
const SAM = 'sam@x.com';
const prod: Env = { ...env, DEMO_ENABLED: '0', APP_LINK_HOST: 'app.everthere.test', SUPPORT_EMAIL: 'help@everthere.test' };
const ownerEnv: Env = { ...prod, OWNER_EMAILS: BOSS };
const { request } = makeApp();

type Json = Record<string, any>;
const json = async (res: Response) => (await res.json()) as Json;
const code = async (res: Response) => (await json(res)).error?.code;
const q = <T>(sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .all<T>()
    .then((r) => r.results);

const sent: EmailMessage[] = [];
const fakeEmail: EmailSender = { send: vi.fn(async (m: EmailMessage) => void sent.push(m)) };
const pushes: { ids: string[]; title: string }[] = [];
const fakePush = vi.fn(async (_e: unknown, ids: string[], m: { title: string }) => void pushes.push({ ids, title: m.title }));
const demo = vi.fn(async (_orgId: string) => {});
/** Verified sign-in emails by user id (a missing user has none); stands in for Clerk. */
const verifiedEmails: Record<string, string | null> = {};
const fetchVerifiedEmail = async (id: string) => verifiedEmails[id] ?? null;
const ownerApp = createOwnerApp({ verify: async (t) => ({ email: t }), email: fakeEmail, push: fakePush as never, fetchVerifiedEmail });
const owner = (method: string, path: string, who: string, body?: unknown, app = ownerApp) =>
  app.request(
    path,
    {
      method,
      headers: { 'Cf-Access-Jwt-Assertion': who, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    ownerEnv,
  );
const asParent = (method: string, path: string, user: string, body?: unknown, e: Env = prod, extra: Parameters<typeof makeApp>[0] = {}) =>
  makeAppFor(e, path, { method, headers: { ...authAs(user), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, extra);

await seedRows(env, { owner_staff: [{ email: SAM, role: 'support', added_by: BOSS, added_at: 1 }] });

const users = (...ids: string[]) => seedRows(env, { user: ids.map((id) => ({ id, name: `N ${id}`, email: `${id}@x`, created_at: NOW })) });
/** An org row plus an admin (`<p>_adm`) and a teacher (`<p>_tch`) in it. */
async function seedOrg(p: string, over: Record<string, unknown> = {}) {
  await users(`${p}_adm`, `${p}_tch`);
  await seedRows(env, {
    org: [{ id: `${p}_org`, name: `Daycare ${p}`, address: '1 Oak St', timezone: 'UTC', status: 'pending', director_name: 'Dee Director', director_email: 'dee@school.test', ...over }],
    org_member: [
      { org_id: `${p}_org`, user_id: `${p}_adm`, role: 'admin' },
      { org_id: `${p}_org`, user_id: `${p}_tch`, role: 'teacher' },
    ],
  });
  return `${p}_org`;
}
const REG = { name: 'Little Oaks', address: '1 Oak St', timezone: 'UTC', licenceNumber: 'L-123', state: 'tx', phone: '555-0100', directorName: 'Dee Director' };

describe('self-signup', () => {
  it('production self-signup starts pending and cannot enroll', async () => {
    await users('sg1');
    const res = await asParent('POST', '/api/orgs', 'sg1', REG);
    expect(res.status).toBe(201);
    const org = await json(res);
    expect(org).toMatchObject({ status: 'pending', rejectedReason: null, inviteMode: 'email' });
    expect(await q('SELECT licence_number, state, phone, director_name FROM org WHERE id = ?', org.id)).toEqual([
      { licence_number: 'L-123', state: 'TX', phone: '555-0100', director_name: 'Dee Director' },
    ]);
    // Setting up rooms is fine while waiting; inviting families is not.
    const room = await asParent('POST', `/api/orgs/${org.id}/classrooms`, 'sg1', { name: 'Sunflowers', emoji: 'x' });
    expect(room.status).toBe(201);
    const enroll = await asParent('POST', `/api/orgs/${org.id}/enrollments`, 'sg1', { childName: 'Kit', classroomId: (await json(room)).id });
    expect(enroll.status).toBe(403);
    expect(await code(enroll)).toBe('DAYCARE_NOT_APPROVED');
  });

  it('hackathon self-signup is approved', async () => {
    await users('sg2');
    const res = await request('/api/orgs', {
      method: 'POST',
      headers: { ...authAs('sg2'), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Demo Daycare', address: '', timezone: 'UTC' }),
    });
    expect(await json(res)).toMatchObject({ status: 'approved', inviteMode: 'code' });
  });

  it('production POST /orgs without licence is INVALID', async () => {
    await users('sg3');
    const { licenceNumber: _l, ...noLicence } = REG;
    const res = await asParent('POST', '/api/orgs', 'sg3', noLicence);
    expect(res.status).toBe(400);
    expect(await code(res)).toBe('INVALID');
    expect(await q('SELECT 1 FROM org_member WHERE user_id = ?', 'sg3')).toEqual([]);
  });

  it('a state that is not two letters is INVALID', async () => {
    await users('sg4');
    expect(await code(await asParent('POST', '/api/orgs', 'sg4', { ...REG, state: 'Texas' }))).toBe('INVALID');
  });
});

describe('owner approval', () => {
  it('approve notifies and calls the demo hook', async () => {
    const orgId = await seedOrg('ap1');
    // The route's demo hook is a no-op until Task 18 wires it; the hook itself is covered in the next test.
    sent.length = pushes.length = 0;
    const res = await owner('POST', `/owner/daycares/${orgId}/approve`, BOSS, { reason: 'Licence checked' });
    expect(res.status).toBe(200);
    expect(await q('SELECT status, approved_by, approved_at FROM org WHERE id = ?', orgId)).toEqual([{ status: 'approved', approved_by: BOSS, approved_at: expect.any(Number) }]);
    expect(pushes).toEqual([{ ids: ['ap1_adm'], title: 'Your daycare is approved' }]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'dee@school.test', subject: 'Daycare ap1 is approved on EverThere' });
    expect(await q('SELECT action, target_id, details_json, actor_email FROM audit_log WHERE target_id = ?', orgId)).toEqual([
      { action: 'daycare.approve', target_id: orgId, details_json: '{}', actor_email: BOSS },
    ]);
  });

  it("a self-signup (no director email) is approved with an email to the admin's account", async () => {
    await users('ap7');
    const reg = await json(await asParent('POST', '/api/orgs', 'ap7', REG));
    expect(await q('SELECT director_email FROM org WHERE id = ?', reg.id)).toEqual([{ director_email: null }]);
    sent.length = 0;
    verifiedEmails.ap7 = 'AP7@x';
    expect((await owner('POST', `/owner/daycares/${reg.id}/approve`, BOSS, { reason: 'Licence checked' })).status).toBe(200);
    expect(sent.map((m) => m.to)).toEqual(['ap7@x']);
    expect(sent[0]!.subject).toBe('Little Oaks is approved on EverThere');
    expect(sent[0]!.text.startsWith('Hello Dee Director,')).toBe(true);
  });

  it("the approved email goes only to admins' verified sign-in addresses, never the profile one", async () => {
    await users('ap8', 'ap8b');
    const reg = await json(await asParent('POST', '/api/orgs', 'ap8', REG));
    await seedRows(env, { org_member: [{ org_id: reg.id, user_id: 'ap8b', role: 'admin' }] });
    // ap8's profile says ap8@x but the sign-in address is not verified; ap8b has a verified one that differs.
    verifiedEmails.ap8 = null;
    verifiedEmails.ap8b = 'verified.ap8b@school.test';
    sent.length = 0;
    expect((await owner('POST', `/owner/daycares/${reg.id}/approve`, BOSS, { reason: 'Licence checked' })).status).toBe(200);
    expect(sent.map((m) => m.to)).toEqual(['verified.ap8b@school.test']);
  });

  it('approve calls deps.demo, and a failing demo hook never undoes the approval', async () => {
    const { approveDaycare } = await import('../src/services/daycares');
    const a = await seedOrg('ap2');
    const b = await seedOrg('ap3');
    const deps = { email: fakeEmail, push: fakePush as never, demo, verifiedEmail: fetchVerifiedEmail };
    await approveDaycare(env, a, { email: BOSS, role: 'owner' }, 'Looks good', NOW, deps);
    expect(demo).toHaveBeenCalledWith(a);
    demo.mockRejectedValueOnce(new Error('napster down'));
    await approveDaycare(env, b, { email: BOSS, role: 'owner' }, 'Looks good', NOW, deps);
    expect(await q('SELECT status FROM org WHERE id = ?', b)).toEqual([{ status: 'approved' }]);
    expect(await q('SELECT source, kind FROM ops_event WHERE kind = ?', 'demo_setup_failed')).toEqual([{ source: 'api', kind: 'demo_setup_failed' }]);
  });

  it('a failing email or push is recorded and the approval stands', async () => {
    const { approveDaycare } = await import('../src/services/daycares');
    const orgId = await seedOrg('ap4');
    const badEmail: EmailSender = { send: async () => { throw new Error("Email isn't set up"); } };
    const badPush = async () => { throw new Error('fcm down'); };
    await approveDaycare(env, orgId, { email: BOSS, role: 'owner' }, 'Looks good', NOW, { email: badEmail, push: badPush, demo, verifiedEmail: fetchVerifiedEmail });
    expect(await q('SELECT status FROM org WHERE id = ?', orgId)).toEqual([{ status: 'approved' }]);
    const ops = await q<{ source: string }>(`SELECT source FROM ops_event WHERE detail LIKE 'daycare approved%'`);
    expect(ops.map((o) => o.source).sort()).toEqual(['email', 'fcm']);
  });

  it('approving an approved daycare is INVALID; support cannot approve; a reason is required', async () => {
    const orgId = await seedOrg('ap5', { status: 'approved' });
    const again = await owner('POST', `/owner/daycares/${orgId}/approve`, BOSS, { reason: 'Licence checked' });
    expect(again.status).toBe(400);
    expect((await json(again)).error.message).toBe('This daycare is already approved.');
    const pending = await seedOrg('ap6');
    expect((await owner('POST', `/owner/daycares/${pending}/approve`, SAM, { reason: 'Licence checked' })).status).toBe(403);
    expect(await code(await owner('POST', `/owner/daycares/${pending}/approve`, BOSS, { reason: 'ok' }))).toBe('INVALID');
    expect((await owner('POST', `/owner/daycares/nope/approve`, BOSS, { reason: 'Licence checked' })).status).toBe(404);
    expect(await q('SELECT status FROM org WHERE id = ?', pending)).toEqual([{ status: 'pending' }]);
  });

  it('reject shows the public reason in orgView', async () => {
    const orgId = await seedOrg('rj1', { name: 'Rejectable Kids' });
    const body = { reason: 'Licence not found', publicReason: 'We could not find your licence. Please check the number.' };
    expect(await code(await owner('POST', `/owner/daycares/${orgId}/reject`, BOSS, body))).toBe('CONFIRM_REQUIRED');
    expect(await code(await owner('POST', `/owner/daycares/${orgId}/reject`, BOSS, { ...body, confirm: 'Other' }))).toBe('CONFIRM_REQUIRED');
    expect((await owner('POST', `/owner/daycares/${orgId}/reject`, SAM, { ...body, confirm: 'Rejectable Kids' })).status).toBe(403);
    expect((await owner('POST', `/owner/daycares/${orgId}/reject`, BOSS, { ...body, confirm: ' rejectable kids ' })).status).toBe(200);
    const view = await json(await asParent('GET', `/api/orgs/${orgId}`, 'rj1_adm'));
    expect(view).toMatchObject({ status: 'rejected', rejectedReason: body.publicReason });
    // The public reason is on the org, not in the audit details.
    expect(await q('SELECT details_json, reason FROM audit_log WHERE target_id = ?', orgId)).toEqual([{ details_json: '{}', reason: 'Licence not found' }]);
    // A rejected daycare is gated like a pending one.
    expect(await code(await owner('POST', `/owner/daycares/${orgId}/reject`, BOSS, { ...body, confirm: 'Rejectable Kids' }))).toBe('INVALID');
  });

  it('a rejected daycare can be approved later and the reason clears', async () => {
    const orgId = await seedOrg('rj2', { status: 'rejected', rejected_reason: 'Not yet' });
    expect((await owner('POST', `/owner/daycares/${orgId}/approve`, BOSS, { reason: 'Fixed the licence' })).status).toBe(200);
    expect(await q('SELECT status, rejected_reason FROM org WHERE id = ?', orgId)).toEqual([{ status: 'approved', rejected_reason: null }]);
  });

  it('terms update the commission and demo settings and audit amounts only', async () => {
    const orgId = await seedOrg('tm1', { status: 'approved' });
    const body = { commissionCents: 2000, demoEnabled: false, demoMinutesMonthly: 50, reason: 'Negotiated' };
    expect((await owner('PUT', `/owner/daycares/${orgId}/terms`, SAM, body)).status).toBe(403);
    expect((await owner('PUT', `/owner/daycares/${orgId}/terms`, BOSS, body)).status).toBe(200);
    expect(await q('SELECT commission_cents, demo_enabled, demo_minutes_monthly FROM org WHERE id = ?', orgId)).toEqual([
      { commission_cents: 2000, demo_enabled: 0, demo_minutes_monthly: 50 },
    ]);
    expect(await q('SELECT details_json FROM audit_log WHERE target_id = ?', orgId)).toEqual([
      { details_json: JSON.stringify({ commissionCents: 2000, demoEnabled: false, demoMinutesMonthly: 50 }) },
    ]);
    expect((await owner('PUT', `/owner/daycares/${orgId}/terms`, BOSS, { ...body, commissionCents: null, demoMinutesMonthly: null, demoEnabled: true })).status).toBe(200);
    expect(await q('SELECT commission_cents, demo_minutes_monthly FROM org WHERE id = ?', orgId)).toEqual([{ commission_cents: null, demo_minutes_monthly: null }]);
    expect(await code(await owner('PUT', `/owner/daycares/${orgId}/terms`, BOSS, { ...body, commissionCents: -1 }))).toBe('INVALID');
  });
});

describe('owner lists and details', () => {
  it('lists by status (support can read) and shows a detail page', async () => {
    const orgId = await seedOrg('ls1', { name: 'Listed Kids' });
    await seedRows(env, {
      classroom: [{ id: 'ls1_cl', org_id: orgId, name: 'Room A', emoji: null }],
      daycare_referral: [{ family_id: 'ls1_f', org_id: orgId, joined_at: 1, status: 'pending' }],
      daycare_ledger: [{ id: 'ls1_l', org_id: orgId, kind: 'accrual', amount_cents: 1500, created_at: 1 }],
    });
    const list = await json(await owner('GET', '/owner/daycares?status=pending', SAM));
    expect(list.daycares.map((d: Json) => d.id)).toContain(orgId);
    expect(list.daycares.every((d: Json) => d.status === 'pending')).toBe(true);
    expect(list.daycares.find((d: Json) => d.id === orgId)).toMatchObject({ approvedAt: null, families: 1 });
    expect(await code(await owner('GET', '/owner/daycares?status=weird', SAM))).toBe('INVALID');
    expect(await code(await owner('GET', '/owner/daycares?order=sideways', SAM))).toBe('INVALID');
    const oldest = (await json(await owner('GET', '/owner/daycares', SAM))).daycares.map((d: Json) => d.id);
    const newest = (await json(await owner('GET', '/owner/daycares?order=newest', SAM))).daycares.map((d: Json) => d.id);
    expect(oldest.length).toBeGreaterThan(1);
    expect(newest).toEqual([...oldest].reverse());
    const detail = await json(await owner('GET', `/owner/daycares/${orgId}`, SAM));
    expect(detail).toMatchObject({
      name: 'Listed Kids',
      status: 'pending',
      directorEmail: 'dee@school.test',
      classrooms: [{ id: 'ls1_cl', name: 'Room A', children: 0 }],
      referrals: { pending: 1 },
      ledgerTotalCents: 1500,
      demo: { enabled: true },
      directorInvite: null,
    });
    expect(detail.staff.map((s: Json) => s.role).sort()).toEqual(['admin', 'teacher']);
    expect((await owner('GET', '/owner/daycares/nope', SAM)).status).toBe(404);
  });
});

describe('owner-created daycare and director invite', () => {
  const NEW = { ...REG, state: 'TX', directorEmail: 'Dee@School.test', commissionCents: 1200, reason: 'Signed on the phone' };

  it('owner-created daycare is approved and emails the director', async () => {
    sent.length = 0;
    const res = await owner('POST', '/owner/daycares', BOSS, NEW);
    expect(res.status).toBe(201);
    const { id, emailSent } = await json(res);
    expect(emailSent).toBe(true);
    expect(await q('SELECT status, created_by_owner, approved_by, commission_cents, director_email FROM org WHERE id = ?', id)).toEqual([
      { status: 'approved', created_by_owner: 1, approved_by: BOSS, commission_cents: 1200, director_email: 'dee@school.test' },
    ]);
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.to).toBe('dee@school.test');
    expect(mail.subject).toBe("You're invited to run Little Oaks on EverThere");
    const token = /https:\/\/app\.everthere\.test\/i\/d\/([0-9a-f]{64})/.exec(mail.text)?.[1];
    expect(token).toBeTruthy();
    expect(mail.html).toContain(`/i/d/${token}`);
    // Only the hash is stored, with the invite's email and a 30-day expiry.
    const [inv] = await q<{ code: string; type: string; payload: string; expires_at: number }>(`SELECT code, type, payload, expires_at FROM invite_code WHERE type = 'director' AND payload LIKE ?`, `%${id}%`);
    expect(inv!.code).toBe(await sha256Hex(token!));
    expect(inv!.code).not.toBe(token);
    expect(JSON.parse(inv!.payload)).toEqual({ orgId: id, emailLc: 'dee@school.test' });
    expect(inv!.expires_at - Date.now()).toBeGreaterThan(29 * 86_400_000);
    expect(await q('SELECT action, details_json FROM audit_log WHERE target_id = ?', id)).toEqual([{ action: 'daycare.create', details_json: '{"createdByOwner":true}' }]);
    expect(await json(await owner('GET', `/owner/daycares/${id}`, BOSS))).toMatchObject({ directorInvite: 'sent' });
  });

  it('a failed email still creates the daycare, answers 200 with emailSent false and logs no address or token', async () => {
    const failing = createOwnerApp({ verify: async (t) => ({ email: t }), email: { send: async () => { throw new Error("Email isn't set up"); } }, fetchVerifiedEmail });
    const res = await owner('POST', '/owner/daycares', BOSS, { ...NEW, directorEmail: 'secret.person@school.test' }, failing);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.emailSent).toBe(false);
    expect(await q('SELECT status FROM org WHERE id = ?', body.id)).toEqual([{ status: 'approved' }]);
    const ops = await q<{ source: string; detail: string }>(`SELECT source, detail FROM ops_event WHERE detail LIKE 'director invite%'`);
    expect(ops).toEqual([{ source: 'email', detail: "director invite: Email isn't set up" }]);
  });

  it('support cannot create, and the required fields are enforced', async () => {
    expect((await owner('POST', '/owner/daycares', SAM, NEW)).status).toBe(403);
    expect(await code(await owner('POST', '/owner/daycares', BOSS, { ...NEW, directorEmail: 'nope' }))).toBe('INVALID');
    const { licenceNumber: _l, ...noLicence } = NEW;
    expect(await code(await owner('POST', '/owner/daycares', BOSS, noLicence))).toBe('INVALID');
  });

  async function invite(directorEmail = 'dee@school.test') {
    sent.length = 0;
    const { id } = await json(await owner('POST', '/owner/daycares', BOSS, { ...NEW, directorEmail }));
    return { orgId: id as string, token: /\/i\/d\/([0-9a-f]{64})/.exec(sent[0]!.text)![1]! };
  }
  const accept = (user: string, token: string, verified: string | null) =>
    asParent('POST', '/api/invites/director/accept', user, { token }, prod, { fetchVerifiedEmail: async () => verified });

  it('director accept with the wrong email is INVITE_WRONG_EMAIL', async () => {
    const { orgId, token } = await invite();
    await users('dr1');
    const wrong = await accept('dr1', token, 'someone.else@school.test');
    expect(wrong.status).toBe(403);
    expect(await code(wrong)).toBe('INVITE_WRONG_EMAIL');
    expect(await code(await accept('dr1', token, null))).toBe('INVITE_WRONG_EMAIL');
    expect(await q('SELECT 1 FROM org_member WHERE org_id = ?', orgId)).toEqual([]);
    // The wrong email did not spend it: the right person can still accept.
    const ok = await accept('dr1', token, 'DEE@school.test');
    expect(ok.status).toBe(200);
    expect(await json(ok)).toEqual({ ok: true, orgId });
    expect(await q('SELECT role FROM org_member WHERE org_id = ? AND user_id = ?', orgId, 'dr1')).toEqual([{ role: 'admin' }]);
    expect(await q('SELECT used_by FROM invite_code WHERE code = ?', await sha256Hex(token))).toEqual([{ used_by: 'dr1' }]);
    // Spent: a second accept fails.
    await users('dr2');
    expect(await code(await accept('dr2', token, 'dee@school.test'))).toBe('INVITE_INVALID');
  });

  it('an expired or unknown token is INVITE_INVALID', async () => {
    const { token } = await invite();
    await env.DB.prepare('UPDATE invite_code SET expires_at = ? WHERE code = ?').bind(Date.now() - 1, await sha256Hex(token)).run();
    await users('dr3');
    expect(await code(await accept('dr3', token, 'dee@school.test'))).toBe('INVITE_INVALID');
    expect(await code(await accept('dr3', 'a'.repeat(64), 'dee@school.test'))).toBe('INVITE_INVALID');
    // The stored hash is not itself a token.
    expect(await code(await accept('dr3', await sha256Hex(token), 'dee@school.test'))).toBe('INVITE_INVALID');
  });

  it('an existing teacher who accepts becomes the admin', async () => {
    const { orgId, token } = await invite();
    await users('dr4');
    await seedRows(env, { org_member: [{ org_id: orgId, user_id: 'dr4', role: 'teacher' }] });
    expect((await accept('dr4', token, 'dee@school.test')).status).toBe(200);
    expect(await q('SELECT role FROM org_member WHERE org_id = ? AND user_id = ?', orgId, 'dr4')).toEqual([{ role: 'admin' }]);
  });
});

describe('suspend', () => {
  it("suspended daycare's teacher gets FORBIDDEN on roster", async () => {
    const orgId = await seedOrg('sp1', { status: 'approved', name: 'Suspend Me' });
    const roster = () => asParent('GET', `/api/orgs/${orgId}/roster`, 'sp1_tch', undefined, prod);
    expect((await roster()).status).toBe(200);
    expect(await code(await owner('POST', `/owner/daycares/${orgId}/suspend`, BOSS, { reason: 'Complaint filed' }))).toBe('CONFIRM_REQUIRED');
    expect((await owner('POST', `/owner/daycares/${orgId}/suspend`, SAM, { reason: 'Complaint filed', confirm: 'Suspend Me' })).status).toBe(403);
    expect((await owner('POST', `/owner/daycares/${orgId}/suspend`, BOSS, { reason: 'Complaint filed', confirm: 'suspend me' })).status).toBe(200);

    const res = await roster();
    expect(res.status).toBe(403);
    expect(await code(res)).toBe('FORBIDDEN');
    expect((await asParent('GET', `/api/orgs/${orgId}/staff`, 'sp1_adm')).status).toBe(403);
    expect((await asParent('PATCH', `/api/orgs/${orgId}`, 'sp1_adm', { name: 'New' })).status).toBe(403);
    // The status call stays open so the app can say why.
    const view = await asParent('GET', `/api/orgs/${orgId}`, 'sp1_adm');
    expect(view.status).toBe(200);
    expect(await json(view)).toMatchObject({ status: 'suspended' });
    // Classroom routes close too.
    await seedRows(env, { classroom: [{ id: 'sp1_cl', org_id: orgId, name: 'R', emoji: null }] });
    expect((await asParent('PATCH', '/api/classrooms/sp1_cl', 'sp1_adm', { name: 'S' })).status).toBe(403);
    // Another daycare is unaffected, and approved ones stay open.
    const other = await seedOrg('sp2', { status: 'approved' });
    expect((await asParent('GET', `/api/orgs/${other}/roster`, 'sp2_tch')).status).toBe(200);

    expect(await code(await owner('POST', `/owner/daycares/${orgId}/suspend`, BOSS, { reason: 'Complaint filed', confirm: 'Suspend Me' }))).toBe('INVALID');
    expect((await owner('POST', `/owner/daycares/${orgId}/unsuspend`, BOSS, { reason: 'Resolved' })).status).toBe(200);
    expect((await roster()).status).toBe(200);
    expect(await q('SELECT action, details_json FROM audit_log WHERE target_id = ? ORDER BY at, rowid', orgId)).toEqual([
      { action: 'daycare.suspend', details_json: '{}' },
      { action: 'daycare.unsuspend', details_json: '{}' },
    ]);
  });

  it("a suspended daycare's acting token is refused", async () => {
    const orgId = await seedOrg('sp3', { status: 'approved' });
    await seedRows(env, { device: [{ id: 'sp3_dev', org_id: orgId, registered_by: 'sp3_adm', created_at: NOW }] });
    const token = await signActingToken(env, { deviceId: 'sp3_dev', orgId, teacherUserId: 'sp3_tch', exp: Date.now() + 60_000 });
    expect(await resolveActing(env, token, 'sp3_adm', `/api/orgs/${orgId}/roster`)).toEqual({ teacherUserId: 'sp3_tch', orgId });
    await env.DB.prepare(`UPDATE org SET status = 'suspended' WHERE id = ?`).bind(orgId).run();
    expect(await resolveActing(env, token, 'sp3_adm', `/api/orgs/${orgId}/roster`)).toBeNull();
  });

  it('only an approved daycare can be suspended', async () => {
    const orgId = await seedOrg('sp4', { name: 'Waiting' });
    expect(await code(await owner('POST', `/owner/daycares/${orgId}/suspend`, BOSS, { reason: 'Complaint filed', confirm: 'Waiting' }))).toBe('INVALID');
    expect(await code(await owner('POST', `/owner/daycares/${orgId}/unsuspend`, BOSS, { reason: 'Resolved' }))).toBe('INVALID');
  });
});

describe('email sender', () => {
  const msg: EmailMessage = { to: 'a@b.test', subject: 'Hi', text: 't', html: '<p>t</p>' };
  it('sends through the Cloudflare email binding with the named from-address', async () => {
    const send = vi.fn(async () => ({ messageId: 'm1' }));
    await cloudflareSender({ EMAIL: { send }, EMAIL_FROM: 'EverThere <hi@everthere.test>' } as never).send(msg);
    expect(send).toHaveBeenCalledWith({ from: { name: 'EverThere', email: 'hi@everthere.test' }, to: 'a@b.test', subject: 'Hi', text: 't', html: '<p>t</p>' });
  });
  it('a bare from-address is sent as is', async () => {
    const send = vi.fn(async (_m: unknown) => ({ messageId: 'm1' }));
    await cloudflareSender({ EMAIL: { send }, EMAIL_FROM: 'hi@everthere.test' } as never).send(msg);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ from: 'hi@everthere.test' });
  });
  it("throws \"Email isn't set up\" without the binding or a from-address, and only the error code on a failed send", async () => {
    await expect(cloudflareSender({ EMAIL_FROM: 'f@x.test' } as never).send(msg)).rejects.toThrow("Email isn't set up");
    await expect(cloudflareSender({ EMAIL: { send: vi.fn() } } as never).send(msg)).rejects.toThrow("Email isn't set up");
    const failing = { send: vi.fn(async () => { throw Object.assign(new Error('a@b.test is not allowed'), { code: 'E_RECIPIENT_NOT_ALLOWED' }); }) };
    await expect(cloudflareSender({ EMAIL: failing, EMAIL_FROM: 'f@x.test' } as never).send(msg)).rejects.toThrow(/^Email send failed \(E_RECIPIENT_NOT_ALLOWED\)$/);
  });
});

describe('verified email from Clerk', () => {
  const user = (verification: unknown, primary = 'e2') => ({
    primary_email_address_id: primary,
    email_addresses: [
      { id: 'e1', email_address: 'old@x.test', verification: { status: 'verified' } },
      { id: 'e2', email_address: 'Dee@School.test', verification },
    ],
  });
  const fetchOf = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as never;
  it('returns the primary email lowercased only when verified', async () => {
    expect(await clerkVerifiedEmail(env, fetchOf(user({ status: 'verified' })))('u1')).toBe('dee@school.test');
    expect(await clerkVerifiedEmail(env, fetchOf(user({ status: 'unverified' })))('u1')).toBeNull();
    expect(await clerkVerifiedEmail(env, fetchOf(user(null)))('u1')).toBeNull();
    expect(await clerkVerifiedEmail(env, fetchOf(user({ status: 'verified' }, 'zzz')))('u1')).toBeNull();
  });
  it('throws on a failed lookup', async () => {
    await expect(clerkVerifiedEmail(env, fetchOf({ errors: [{ code: 'x' }] }, 500))('u1')).rejects.toThrow(/Clerk get user failed \(500/);
  });
});

describe('suspension is enforced at the source', () => {
  it('a suspended daycare\'s staff cannot read a child, a transcript or a summary, or ack a flag; unsuspend restores it', async () => {
    const orgId = await seedOrg('src1', { status: 'approved', name: 'Source Kids' });
    await seedRows(env, {
      user: [{ id: 'src1_par', name: 'P', email: 'src1_par@x', created_at: NOW }],
      family: [{ id: 'src1_fam', created_at: NOW }],
      family_member: [{ family_id: 'src1_fam', user_id: 'src1_par' }],
      child: [{ id: 'src1_c', family_id: 'src1_fam', name: 'Kid', timezone: 'UTC' }],
      connection: [{ id: 'src1_cn', child_id: 'src1_c', kind: 'daycare', org_id: orgId, transcript_access: 1 }],
      classroom: [{ id: 'src1_cl', org_id: orgId, name: 'R', emoji: null }],
      classroom_child: [{ classroom_id: 'src1_cl', child_id: 'src1_c' }],
      classroom_staff: [{ classroom_id: 'src1_cl', user_id: 'src1_tch' }],
      avatar: [{ id: 'src1_av', user_id: 'src1_par', status: 'approved' }],
      comfort_session: [{ id: 'src1_s', child_id: 'src1_c', avatar_id: 'src1_av', caregiver_user_id: 'src1_tch', org_id: orgId, started_at: NOW, ended_at: NOW, status: 'ended' }],
      session_flag: [{ id: 'src1_f', session_id: 'src1_s', source: 'napster', category: 'distress', severity: 'high', created_at: NOW }],
    });
    const reads = async () => [
      await canViewChild(env, 'src1_tch', 'src1_c'),
      await canViewChild(env, 'src1_adm', 'src1_c'),
      await canReadTranscript(env, 'src1_tch', 'src1_s'),
      await canSeeSummary(env, 'src1_tch', 'src1_s'),
    ];
    expect(await reads()).toEqual([true, true, true, true]);

    await owner('POST', `/owner/daycares/${orgId}/suspend`, BOSS, { reason: 'Complaint filed', confirm: 'Source Kids' });
    expect(await reads()).toEqual([false, false, false, false]);
    const ack = await asParent('POST', '/api/flags/src1_f/ack', 'src1_adm');
    expect(ack.status).toBe(403);
    expect(await q('SELECT acknowledged_by FROM session_flag WHERE id = ?', 'src1_f')).toEqual([{ acknowledged_by: null }]);

    await owner('POST', `/owner/daycares/${orgId}/unsuspend`, BOSS, { reason: 'Resolved' });
    expect(await reads()).toEqual([true, true, true, true]);
    expect((await asParent('POST', '/api/flags/src1_f/ack', 'src1_adm')).status).toBe(200);
  });
});

describe('gating copy and state codes', () => {
  it('requireApproved words each state differently', async () => {
    const msg = async (status: string, p: string) => {
      const orgId = await seedOrg(p, { status });
      await seedRows(env, { classroom: [{ id: `${p}_cl`, org_id: orgId, name: 'R', emoji: null }] });
      const res = await asParent('POST', `/api/orgs/${orgId}/enrollments`, `${p}_adm`, { childName: 'Kit', classroomId: `${p}_cl` });
      return { status: res.status, message: (await json(res)).error?.message };
    };
    expect((await msg('pending', 'gc1')).message).toMatch(/waiting for approval/);
    expect(await msg('rejected', 'gc2')).toEqual({ status: 403, message: "This daycare wasn't approved." });
  });

  it('state must be a real US state code', async () => {
    await users('st1');
    expect(await code(await asParent('POST', '/api/orgs', 'st1', { ...REG, state: 'ZZ' }))).toBe('INVALID');
    expect((await asParent('POST', '/api/orgs', 'st1', { ...REG, state: 'dc' })).status).toBe(201);
  });
});

describe('director invite resend', () => {
  it('expires old links, issues a fresh one, audits and emails', async () => {
    sent.length = 0;
    const { id } = await json(await owner('POST', '/owner/daycares', BOSS, { ...REG, state: 'TX', directorEmail: 'dee@school.test', reason: 'Signed on the phone' }));
    const oldToken = /\/i\/d\/([0-9a-f]{64})/.exec(sent[0]!.text)![1]!;
    sent.length = 0;
    expect((await owner('POST', `/owner/daycares/${id}/director-invite`, SAM, { reason: 'They lost it' })).status).toBe(403);
    const res = await owner('POST', `/owner/daycares/${id}/director-invite`, BOSS, { reason: 'They lost it', directorEmail: 'new@school.test' });
    expect(await json(res)).toEqual({ emailSent: true });
    const newToken = /\/i\/d\/([0-9a-f]{64})/.exec(sent[0]!.text)![1]!;
    expect(sent[0]!.to).toBe('new@school.test');
    expect(newToken).not.toBe(oldToken);
    await users('rs1');
    const accept = (t: string, email: string) => asParent('POST', '/api/invites/director/accept', 'rs1', { token: t }, prod, { fetchVerifiedEmail: async () => email });
    expect(await code(await accept(oldToken, 'dee@school.test'))).toBe('INVITE_INVALID');
    expect(await code(await accept(newToken, 'dee@school.test'))).toBe('INVITE_WRONG_EMAIL');
    expect((await accept(newToken, 'new@school.test')).status).toBe(200);
    expect(await q('SELECT action, details_json FROM audit_log WHERE target_id = ? AND action = ?', id, 'daycare.director_invite')).toEqual([{ action: 'daycare.director_invite', details_json: '{}' }]);
    expect(await code(await owner('POST', '/owner/daycares/nope/director-invite', BOSS, { reason: 'They lost it' }))).toBe('NOT_FOUND');
  });
});
