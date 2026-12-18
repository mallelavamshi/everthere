import { describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import type { Env } from '../src/env';
import { sha256Hex } from '../src/lib/crypto';
import { createInvite } from '../src/lib/invites';
import { maskEmail, newInviteToken, MAX_RESENDS } from '../src/services/familyInvites';
import type { EmailMessage, EmailSender } from '../src/services/email';
import { authAs, makeAppFor, seedRows } from './helpers';

const NOW = Date.now();
let n = 0;
const FP = 'AA:BB:CC';
const prod: Env = { ...env, DEMO_ENABLED: '0', APP_LINK_HOST: 'app.everthere.test', ANDROID_CERT_SHA256: FP };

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
const failingEmail: EmailSender = {
  send: async () => {
    throw new Error('provider down for pat@example.com');
  },
};
/** Verified emails by user id; a user missing here has no verified email. */
const verified: Record<string, string | null> = {};
const fetchVerifiedEmail = async (userId: string) => verified[userId] ?? null;

const api = (method: string, path: string, user: string, body?: unknown, e: Env = prod, email: EmailSender = fakeEmail) =>
  makeAppFor(
    e,
    path,
    { method, headers: { ...authAs(user), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) },
    { email, fetchVerifiedEmail },
  );
const page = (path: string, ua = 'Mozilla/5.0 (Windows NT 10.0)', e: Env = prod) => makeAppFor(e, path, { headers: { 'User-Agent': ua } });
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36';
const TOKEN_IN_TEXT = /\/i\/([A-Za-z0-9_-]{43})(?=\s|$)/;

const users = (...ids: string[]) => seedRows(env, { user: ids.map((id) => ({ id, name: `N ${id}`, email: `${id}@x`, created_at: NOW })) });
/** An approved daycare `<p>org` with an admin `<p>adm` and a classroom `<p>cl`. */
async function seedOrg(p: string, over: Record<string, unknown> = {}) {
  await users(`${p}adm`);
  await seedRows(env, {
    org: [{ id: `${p}org`, name: `Little ${p} Daycare`, timezone: 'America/Chicago', status: 'approved', ...over }],
    org_member: [{ org_id: `${p}org`, user_id: `${p}adm`, role: 'admin' }],
    classroom: [{ id: `${p}cl`, org_id: `${p}org`, name: 'Bees' }],
  });
  return { org: `${p}org`, admin: `${p}adm`, cl: `${p}cl` };
}
type Org = Awaited<ReturnType<typeof seedOrg>>;
/** Sends an invite as the daycare admin and returns its id and the token read from the fake email. */
async function invite(o: Org, email: string, childName = 'Mia') {
  sent.length = 0;
  const res = await api('POST', `/api/orgs/${o.org}/family-invites`, o.admin, { email, childName, classroomId: o.cl });
  expect(res.status).toBe(201);
  const { invite: inv } = await json(res);
  return { id: inv.id as string, token: TOKEN_IN_TEXT.exec(sent[0]!.text)![1]!, mail: sent[0]! };
}
const accept = (user: string, body: Record<string, unknown>) => api('POST', '/api/family-invites/accept', user, body);
const expire = (id: string) => env.DB.prepare('UPDATE family_invite SET expires_at = ? WHERE id = ?').bind(Date.now() - 1, id).run();

describe('tokens and masking', () => {
  it('a token is 32 random bytes in base64url with a SHA-256 hex hash', async () => {
    const a = await newInviteToken();
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.hash).toBe(await sha256Hex(a.token));
    expect((await newInviteToken()).token).not.toBe(a.token);
  });
  it('masks the address', () => {
    expect(maskEmail('parent@gmail.com')).toBe('p•••@gmail.com');
  });
});

describe('daycare side', () => {
  it('daycare creates an invite and the fake email holds the link', async () => {
    const o = await seedOrg('fi1');
    const { id, token, mail } = await invite(o, 'Pat@Example.com', 'Mia <b>');
    expect(mail.to).toBe('pat@example.com');
    expect(mail.subject).toBe('Little fi1 Daycare invited you to EverThere');
    expect(mail.text).toContain('Little fi1 Daycare invited you to connect Mia <b>');
    expect(mail.text).toContain(`https://app.everthere.test/i/${token}\n`);
    expect(mail.text).toContain(`https://app.everthere.test/n/${token}`);
    expect(mail.text).not.toContain('not-me');
    expect(mail.html).toContain('Mia &lt;b&gt;');
    expect(mail.html).not.toContain('Mia <b>');
    // Only the hash is stored, with a 30-day expiry.
    const row = (await q<Json>('SELECT * FROM family_invite WHERE id = ?', id))[0]!;
    expect(row).toMatchObject({ token_hash: await sha256Hex(token), email_lc: 'pat@example.com', status: 'sent', org_id: o.org, classroom_id: o.cl, resend_count: 0 });
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.expires_at - row.sent_at).toBe(30 * 86_400_000);

    const list = await json(await api('GET', `/api/orgs/${o.org}/family-invites`, o.admin));
    expect(list).toEqual([{ id, emailMasked: 'p•••@example.com', childName: 'Mia <b>', classroomId: o.cl, status: 'sent', sentAt: row.sent_at, expiresAt: row.expires_at }]);
  });

  it('pending daycare cannot invite', async () => {
    const o = await seedOrg('fi2', { status: 'pending' });
    const res = await api('POST', `/api/orgs/${o.org}/family-invites`, o.admin, { email: 'a@b.co', childName: 'Mia', classroomId: o.cl });
    expect(await code(res)).toBe('DAYCARE_NOT_APPROVED');
    expect(await q('SELECT 1 FROM family_invite WHERE org_id = ?', o.org)).toHaveLength(0);
  });

  it('only an admin of the daycare, with a classroom of that daycare and a real email', async () => {
    const o = await seedOrg('fi3');
    const other = await seedOrg('fi3b');
    const post = (user: string, body: unknown) => api('POST', `/api/orgs/${o.org}/family-invites`, user, body);
    expect(await code(await post(other.admin, { email: 'a@b.co', childName: 'Mia', classroomId: o.cl }))).toBe('FORBIDDEN');
    const wrongRoom = await post(o.admin, { email: 'a@b.co', childName: 'Mia', classroomId: other.cl });
    expect(await code(wrongRoom.clone())).toBe('INVALID');
    expect((await json(wrongRoom)).error.message).toBe("That classroom isn't part of this daycare.");
    expect(await code(await post(o.admin, { email: 'nope', childName: 'Mia', classroomId: o.cl }))).toBe('INVALID');
    expect(await code(await api('GET', `/api/orgs/${o.org}/family-invites`, other.admin))).toBe('FORBIDDEN');
  });

  it('a failed email cancels the invite and says so without the address', async () => {
    const o = await seedOrg('fi4');
    const res = await api('POST', `/api/orgs/${o.org}/family-invites`, o.admin, { email: 'pat@example.com', childName: 'Mia', classroomId: o.cl }, prod, failingEmail);
    expect(res.status).toBe(502);
    expect(JSON.stringify(await json(res))).not.toContain('pat@example.com');
    expect(await q('SELECT status FROM family_invite WHERE org_id = ?', o.org)).toEqual([{ status: 'cancelled' }]);
    expect(await json(await api('GET', `/api/orgs/${o.org}/family-invites`, o.admin))).toEqual([]);
  });

  it('at most 50 new invites a day', async () => {
    const o = await seedOrg('fi5');
    await seedRows(env, {
      family_invite: Array.from({ length: 50 }, (_, i) => ({
        id: `fi5_${i}`, org_id: o.org, classroom_id: o.cl, child_name: 'K', email_lc: `k${i}@x.co`, token_hash: `h5_${i}`, status: 'sent', sent_at: Date.now() - 1000, expires_at: Date.now() + 1e9,
      })),
    });
    const res = await api('POST', `/api/orgs/${o.org}/family-invites`, o.admin, { email: 'a@b.co', childName: 'Mia', classroomId: o.cl });
    expect(await code(res)).toBe('RATE_LIMITED');
  });

  it('resend makes the old token invalid', async () => {
    const o = await seedOrg('fi6');
    const { id, token: oldToken } = await invite(o, 'p@x.co');
    await env.DB.prepare('UPDATE family_invite SET expires_at = ? WHERE id = ?').bind(Date.now() + 1000, id).run();
    sent.length = 0;
    const res = await api('POST', `/api/family-invites/${id}/resend`, o.admin);
    expect(res.status).toBe(200);
    const newToken = TOKEN_IN_TEXT.exec(sent[0]!.text)![1]!;
    expect(newToken).not.toBe(oldToken);
    const row = (await q<Json>('SELECT resend_count, expires_at FROM family_invite WHERE id = ?', id))[0]!;
    expect(row.resend_count).toBe(1);
    expect(row.expires_at).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    expect((await page(`/i/${oldToken}`, ANDROID)).status).toBe(410);
    expect((await page(`/i/${newToken}`, ANDROID)).status).toBe(302);
    await users('fi6p');
    verified.fi6p = 'p@x.co';
    expect(await code(await accept('fi6p', { token: oldToken }))).toBe('INVITE_INVALID');
    expect((await accept('fi6p', { token: newToken })).status).toBe(200);
  });

  it('a sixth resend is refused with a hint to change the email', async () => {
    const o = await seedOrg('fi7');
    const { id } = await invite(o, 'p@x.co');
    for (let i = 0; i < MAX_RESENDS; i++) expect((await api('POST', `/api/family-invites/${id}/resend`, o.admin)).status).toBe(200);
    const res = await api('POST', `/api/family-invites/${id}/resend`, o.admin);
    const body = await json(res);
    expect(body.error.code).toBe('INVALID');
    expect(body.error.message).toBe("That's enough resends for this invite. Try changing the email instead.");
  });

  it('changing the email cancels the old invite and sends a new one', async () => {
    const o = await seedOrg('fi8');
    const { id, token: oldToken } = await invite(o, 'typo@x.co', 'Zed');
    sent.length = 0;
    const res = await api('PUT', `/api/family-invites/${id}/email`, o.admin, { email: 'right@x.co' });
    expect(res.status).toBe(200);
    const fresh = (await json(res)).invite;
    expect(fresh.id).not.toBe(id);
    expect(sent[0]).toMatchObject({ to: 'right@x.co' });
    expect(await q('SELECT status FROM family_invite WHERE id = ?', id)).toEqual([{ status: 'cancelled' }]);
    expect(await q('SELECT child_name, classroom_id, email_lc FROM family_invite WHERE id = ?', fresh.id)).toEqual([{ child_name: 'Zed', classroom_id: o.cl, email_lc: 'right@x.co' }]);
    expect((await page(`/i/${oldToken}`)).status).toBe(410);
    // The cancelled one no longer shows in the list.
    expect((await json(await api('GET', `/api/orgs/${o.org}/family-invites`, o.admin))).map((i: Json) => i.id)).toEqual([fresh.id]);
  });

  it('a failed send on change leaves the old invite working', async () => {
    const o = await seedOrg('fi9');
    const { id } = await invite(o, 'typo@x.co');
    const res = await api('PUT', `/api/family-invites/${id}/email`, o.admin, { email: 'right@x.co' }, prod, failingEmail);
    expect(res.status).toBe(502);
    expect(await q('SELECT status FROM family_invite WHERE id = ?', id)).toEqual([{ status: 'sent' }]);
  });

  it('cancel; other daycares and strangers get NOT_FOUND on resend, change and cancel', async () => {
    const o = await seedOrg('fi10');
    const other = await seedOrg('fi10b');
    const { id } = await invite(o, 'p@x.co');
    await users('fi10t');
    for (const [m, p, b] of [['POST', 'resend', undefined], ['PUT', 'email', { email: 'n@x.co' }], ['POST', 'cancel', undefined]] as const) {
      expect(await code(await api(m, `/api/family-invites/${id}/${p}`, other.admin, b))).toBe('NOT_FOUND');
      expect(await code(await api(m, `/api/family-invites/${id}/${p}`, 'fi10t', b))).toBe('NOT_FOUND');
    }
    expect(await code(await api('POST', '/api/family-invites/nope/cancel', o.admin))).toBe('NOT_FOUND');
    const res = await api('POST', `/api/family-invites/${id}/cancel`, o.admin);
    expect((await json(res)).invite.status).toBe('cancelled');
    expect(await code(await api('POST', `/api/family-invites/${id}/resend`, o.admin))).toBe('INVALID');
  });

  it('a suspended daycare cannot manage invites', async () => {
    const o = await seedOrg('fi11');
    const { id } = await invite(o, 'p@x.co');
    await env.DB.prepare(`UPDATE org SET status = 'suspended' WHERE id = ?`).bind(o.org).run();
    expect(await code(await api('POST', `/api/family-invites/${id}/resend`, o.admin))).toBe('NOT_FOUND');
    expect(await code(await api('POST', `/api/orgs/${o.org}/family-invites`, o.admin, { email: 'a@b.co', childName: 'M', classroomId: o.cl }))).toBe('FORBIDDEN');
  });
});

describe('parent accepts', () => {
  it('accept with matching verified email links the child and makes a referral', async () => {
    const o = await seedOrg('fa1');
    const { id, token } = await invite(o, 'mum@x.co', 'Mia');
    await users('fa1p');
    verified.fa1p = 'mum@x.co';
    const res = await accept('fa1p', { token });
    expect(res.status).toBe(200);
    const out = await json(res);
    expect(out).toMatchObject({ ok: true, orgId: o.org });
    const [child] = await q<Json>('SELECT id, family_id, name, timezone FROM child WHERE id = ?', out.childId);
    expect(child).toMatchObject({ family_id: out.familyId, name: 'Mia', timezone: 'America/Chicago' });
    expect(await q('SELECT 1 FROM family_member WHERE family_id = ? AND user_id = ?', out.familyId, 'fa1p')).toHaveLength(1);
    expect(await q('SELECT kind, org_id FROM connection WHERE child_id = ?', out.childId)).toEqual([{ kind: 'daycare', org_id: o.org }]);
    expect(await q('SELECT classroom_id FROM classroom_child WHERE child_id = ?', out.childId)).toEqual([{ classroom_id: o.cl }]);
    expect(await q('SELECT status, family_id, child_id FROM family_invite WHERE id = ?', id)).toEqual([{ status: 'joined', family_id: out.familyId, child_id: out.childId }]);
    expect((await q<Json>('SELECT joined_at FROM family_invite WHERE id = ?', id))[0]!.joined_at).toBeGreaterThan(0);
    expect(await q('SELECT org_id, invite_id, eligible, ineligible_reason, status FROM daycare_referral WHERE family_id = ?', out.familyId)).toEqual([
      { org_id: o.org, invite_id: id, eligible: 1, ineligible_reason: null, status: 'waiting' },
    ]);
    // The list now says joined; a second accept is refused.
    expect((await json(await api('GET', `/api/orgs/${o.org}/family-invites`, o.admin)))[0].status).toBe('joined');
    expect(await code(await accept('fa1p', { token }))).toBe('INVITE_INVALID');
    expect(await q('SELECT 1 FROM child WHERE family_id = ?', out.familyId)).toHaveLength(1);
  });

  it('where consent is required, a new parent confirms first; the invite stays open and works after /me/consent', async () => {
    const o = await seedOrg('fa9q');
    const { id, token } = await invite(o, 'mum@x.co', 'Mia');
    await users('fa9qp');
    verified.fa9qp = 'mum@x.co';
    const strict: Env = { ...prod, REQUIRE_PARENT_CONSENT: '1' };
    const refused = await api('POST', '/api/family-invites/accept', 'fa9qp', { token }, strict);
    expect(await code(refused)).toBe('INVALID');
    expect(await q('SELECT status FROM family_invite WHERE id = ?', id)).toEqual([{ status: 'sent' }]);
    expect(await q('SELECT 1 FROM child WHERE name = ? AND family_id IN (SELECT family_id FROM family_member WHERE user_id = ?)', 'Mia', 'fa9qp')).toHaveLength(0);
    await env.DB.prepare('UPDATE user SET parent_consent_at = ? WHERE id = ?').bind(NOW, 'fa9qp').run();
    expect((await api('POST', '/api/family-invites/accept', 'fa9qp', { token }, strict)).status).toBe(200);
  });

  it('the list says whether a joined family is paying', async () => {
    const o = await seedOrg('fa1b');
    const { token } = await invite(o, 'mum@x.co', 'Mia');
    await invite(o, 'dad@x.co', 'Leo');
    await users('fa1bp');
    verified.fa1bp = 'mum@x.co';
    const out = await json(await accept('fa1bp', { token }));
    const list = async () => (await json(await api('GET', `/api/orgs/${o.org}/family-invites`, o.admin))) as unknown as Json[];
    const joined = async () => (await list()).find((i) => i.status === 'joined')!;
    // Joined, no plan yet; the open invite carries no flag.
    expect((await joined()).paying).toBe(false);
    expect((await list()).find((i) => i.status === 'sent')!.paying).toBeUndefined();
    // A trial is not paying.
    await seedRows(env, { family_subscription: [{ family_id: out.familyId, status: 'active', is_trial: 1, updated_at: NOW }] });
    expect((await joined()).paying).toBe(false);
    // A paid plan is.
    await env.DB.prepare('UPDATE family_subscription SET is_trial = 0 WHERE family_id = ?').bind(out.familyId).run();
    expect((await joined()).paying).toBe(true);
  });

  it('paying is true for a current comp, false for an ended plan, and other daycares are not listed', async () => {
    const o = await seedOrg('fa1c');
    const other = await seedOrg('fa1d');
    const join = async (key: string, mail: string) => {
      const { token } = await invite(o, mail, key);
      await users(`fa1c${key}`);
      verified[`fa1c${key}`] = mail;
      return (await json(await accept(`fa1c${key}`, { token }))).familyId as string;
    };
    const comp = await join('Comp', 'comp@x.co');
    const ended = await join('Ended', 'ended@x.co');
    await invite(other, 'else@x.co', 'Elsewhere');
    await seedRows(env, {
      plan_grant: [{ id: 'fa1cg', family_id: comp, starts_at: NOW - 1000, ends_at: NOW + 86_400_000, reason: 'test comp', created_by: 'owner', created_at: NOW }],
      family_subscription: [{ family_id: ended, status: 'expired', is_trial: 0, updated_at: NOW }],
    });
    const list = (await json(await api('GET', `/api/orgs/${o.org}/family-invites`, o.admin))) as unknown as Json[];
    expect(list.find((i) => i.childName === 'Comp')!.paying).toBe(true);
    expect(list.find((i) => i.childName === 'Ended')!.paying).toBe(false);
    expect(list.map((i) => i.childName).sort()).toEqual(['Comp', 'Ended']);
  });

  it('unverified matching email is refused', async () => {
    const o = await seedOrg('fa2');
    const { token, id } = await invite(o, 'mum@x.co');
    await users('fa2p');
    verified.fa2p = null; // Clerk has the address but it is not verified
    expect(await code(await accept('fa2p', { token }))).toBe('INVITE_WRONG_EMAIL');
    expect(await code(await accept('fa2p', { inviteId: id }))).toBe('INVITE_INVALID');
    expect(await q('SELECT status FROM family_invite WHERE id = ?', id)).toEqual([{ status: 'sent' }]);
    expect(await q('SELECT 1 FROM family_member WHERE user_id = ?', 'fa2p')).toHaveLength(0);
  });

  it('different email is INVITE_WRONG_EMAIL with a masked address', async () => {
    const o = await seedOrg('fa3');
    const { token } = await invite(o, 'parent@gmail.com');
    await users('fa3p');
    verified.fa3p = 'someone@else.com';
    const res = await accept('fa3p', { token });
    expect(res.status).toBe(403);
    expect((await json(res)).error).toEqual({ code: 'INVITE_WRONG_EMAIL', message: 'This invite was sent to p•••@gmail.com. Sign in with that email to accept it.' });
    expect(await q('SELECT 1 FROM family_member WHERE user_id = ?', 'fa3p')).toHaveLength(0);
  });

  it('accepting by invite id (the safety net) needs the same verified email', async () => {
    const o = await seedOrg('fa4');
    const { id } = await invite(o, 'mum@x.co');
    await users('fa4p', 'fa4q');
    verified.fa4p = 'mum@x.co';
    verified.fa4q = 'other@x.co';
    expect(await code(await accept('fa4q', { inviteId: id }))).toBe('INVITE_INVALID');
    expect(await code(await accept('fa4p', { inviteId: 'nope' }))).toBe('INVITE_INVALID');
    expect(await code(await accept('fa4p', {}))).toBe('INVALID');
    expect(await code(await accept('fa4p', { token: 'a'.repeat(20), inviteId: id }))).toBe('INVALID');
    expect((await accept('fa4p', { inviteId: id })).status).toBe(200);
  });

  it('expired, cancelled and unknown invites are INVITE_INVALID', async () => {
    const o = await seedOrg('fa5');
    const exp = await invite(o, 'mum@x.co');
    const gone = await invite(o, 'mum@x.co');
    await users('fa5p');
    verified.fa5p = 'mum@x.co';
    await expire(exp.id);
    await env.DB.prepare(`UPDATE family_invite SET status = 'cancelled' WHERE id = ?`).bind(gone.id).run();
    expect(await code(await accept('fa5p', { token: exp.token }))).toBe('INVITE_INVALID');
    expect(await code(await accept('fa5p', { token: gone.token }))).toBe('INVITE_INVALID');
    expect(await code(await accept('fa5p', { token: 'z'.repeat(43) }))).toBe('INVITE_INVALID');
    // The daycare sees the timed-out one as expired.
    const list = await json(await api('GET', `/api/orgs/${o.org}/family-invites`, o.admin));
    expect(list.find((i: Json) => i.id === exp.id).status).toBe('expired');
  });

  it('a suspended daycare cannot be joined', async () => {
    const o = await seedOrg('fa6');
    const { token } = await invite(o, 'mum@x.co');
    await users('fa6p');
    verified.fa6p = 'mum@x.co';
    await env.DB.prepare(`UPDATE org SET status = 'suspended' WHERE id = ?`).bind(o.org).run();
    expect(await code(await accept('fa6p', { token }))).toBe('INVITE_INVALID');
  });

  it('an existing family picks one of its own children, or is refused', async () => {
    const o = await seedOrg('fa7');
    const { token } = await invite(o, 'mum@x.co', 'Mia');
    await users('fa7p', 'fa7z');
    verified.fa7p = 'mum@x.co';
    await seedRows(env, {
      family: [{ id: 'fa7f', created_at: NOW }, { id: 'fa7g', created_at: NOW }],
      family_member: [{ family_id: 'fa7f', user_id: 'fa7p', role: 'parent' }, { family_id: 'fa7g', user_id: 'fa7z', role: 'parent' }],
      child: [{ id: 'fa7c', family_id: 'fa7f', name: 'Mia B', timezone: 'UTC' }, { id: 'fa7x', family_id: 'fa7g', name: 'Other', timezone: 'UTC' }],
    });
    expect(await code(await accept('fa7p', { token, existingChildId: 'fa7x' }))).toBe('INVALID');
    const res = await accept('fa7p', { token, existingChildId: 'fa7c' });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ familyId: 'fa7f', childId: 'fa7c' });
    expect(await q('SELECT org_id FROM connection WHERE child_id = ?', 'fa7c')).toEqual([{ org_id: o.org }]);
    expect(await q('SELECT 1 FROM child WHERE family_id = ?', 'fa7f')).toHaveLength(1);
  });

  it.each([
    ['a lapsed subscriber', { family_subscription: { status: 'expired', is_trial: 0, product_id: 'everthere_family:monthly', updated_at: NOW } }, false],
    ['a cancelled subscriber', { family_subscription: { status: 'cancelled', is_trial: 0, product_id: 'everthere_family:monthly', updated_at: NOW } }, false],
    ['a minute pack buyer with no subscription', { minute_pack: { id: 'mp', minutes: 60, purchased_at: NOW, store_txn_id: 'GPA.1' } }, false],
    ['a family with only a granted pack', { minute_pack: { id: 'mp', minutes: 60, purchased_at: NOW, store_txn_id: 'grant:abc' } }, true],
  ])('%s: eligible is %s', async (_name, rows, eligible) => {
    const p = `fb${++n}`;
    const o = await seedOrg(p);
    const { token } = await invite(o, `${p}@x.co`);
    await users(`${p}p`);
    verified[`${p}p`] = `${p}@x.co`;
    const [table, row] = Object.entries(rows)[0]!;
    await seedRows(env, {
      family: [{ id: `${p}f`, created_at: NOW }],
      family_member: [{ family_id: `${p}f`, user_id: `${p}p`, role: 'parent' }],
      [table]: [{ ...row, family_id: `${p}f`, ...(table === 'minute_pack' ? { id: `mp${p}`, store_txn_id: `${(row as any).store_txn_id}${p}` } : {}) }],
    });
    expect((await accept(`${p}p`, { token })).status).toBe(200);
    expect(await q('SELECT eligible, ineligible_reason, status FROM daycare_referral WHERE family_id = ?', `${p}f`)).toEqual([
      eligible ? { eligible: 1, ineligible_reason: null, status: 'waiting' } : { eligible: 0, ineligible_reason: 'already a customer', status: 'ineligible' },
    ]);
  });

  it('a comp alone does not make a family a customer, and a brand-new family is eligible', async () => {
    const o = await seedOrg('fc1');
    const { token } = await invite(o, 'fc1@x.co');
    await users('fc1p');
    verified.fc1p = 'fc1@x.co';
    await seedRows(env, {
      family: [{ id: 'fc1f', created_at: NOW }],
      family_member: [{ family_id: 'fc1f', user_id: 'fc1p', role: 'parent' }],
    });
    await seedRows(env, { plan_grant: [{ id: 'fc1g', family_id: 'fc1f', starts_at: NOW - 1000, ends_at: NOW + 86_400_000, reason: 'test comp', created_by: 'owner', created_at: NOW }] });
    expect((await accept('fc1p', { token })).status).toBe(200);
    expect(await q('SELECT eligible, status FROM daycare_referral WHERE family_id = ?', 'fc1f')).toEqual([{ eligible: 1, status: 'waiting' }]);
    // (the brand-new family case is covered by 'accept with matching verified email ...')
  });

  it('with an existing child, that child family is the one that joins and is checked', async () => {
    const o = await seedOrg('fd1');
    const { token } = await invite(o, 'fd1@x.co', 'Mia');
    await users('fd1p', 'fd1q');
    verified.fd1p = 'fd1@x.co';
    // fd1p is in two families; the child lives in the later one, which is a customer.
    await seedRows(env, {
      family: [{ id: 'fd1a', created_at: NOW }, { id: 'fd1b', created_at: NOW }],
      family_member: [{ family_id: 'fd1a', user_id: 'fd1p', role: 'parent' }, { family_id: 'fd1b', user_id: 'fd1p', role: 'parent' }],
      child: [{ id: 'fd1c', family_id: 'fd1b', name: 'Mia', timezone: 'UTC' }],
      family_subscription: [{ family_id: 'fd1b', status: 'active', is_trial: 0, product_id: 'everthere_family:monthly', updated_at: NOW }],
    });
    const out = await json(await accept('fd1p', { token, existingChildId: 'fd1c' }));
    expect(out.familyId).toBe('fd1b');
    expect(await q('SELECT family_id, eligible FROM daycare_referral WHERE invite_id IN (SELECT id FROM family_invite WHERE token_hash = ?)', await sha256Hex(token))).toEqual([{ family_id: 'fd1b', eligible: 0 }]);
  });

  it('second daycare does not take an already referred family', async () => {
    const a = await seedOrg('fa9');
    const b = await seedOrg('fa9b');
    const first = await invite(a, 'mum@x.co', 'Mia');
    const second = await invite(b, 'mum@x.co', 'Mia');
    await users('fa9p');
    verified.fa9p = 'mum@x.co';
    const r1 = await json(await accept('fa9p', { token: first.token }));
    const r2 = await json(await accept('fa9p', { token: second.token }));
    expect(r2.familyId).toBe(r1.familyId);
    expect(await q('SELECT org_id, invite_id FROM daycare_referral WHERE family_id = ?', r1.familyId)).toEqual([{ org_id: a.org, invite_id: first.id }]);
    expect(await q('SELECT status FROM family_invite WHERE id = ?', second.id)).toEqual([{ status: 'joined' }]);
  });

  it('two invites for one email: accepting one leaves the other as is', async () => {
    const o = await seedOrg('fa10');
    const one = await invite(o, 'mum@x.co', 'Mia');
    const two = await invite(o, 'mum@x.co', 'Zed');
    await users('fa10p');
    verified.fa10p = 'mum@x.co';
    expect((await accept('fa10p', { token: one.token })).status).toBe(200);
    expect(await q('SELECT status FROM family_invite WHERE id = ?', two.id)).toEqual([{ status: 'sent' }]);
  });

  it('two taps at once join once', async () => {
    const o = await seedOrg('fa11');
    const { token } = await invite(o, 'mum@x.co', 'Mia');
    await users('fa11p');
    verified.fa11p = 'mum@x.co';
    const rs = await Promise.all([accept('fa11p', { token }), accept('fa11p', { token })]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await q(`SELECT 1 FROM child WHERE name = 'Mia' AND family_id IN (SELECT family_id FROM family_member WHERE user_id = 'fa11p')`)).toHaveLength(1);
    expect(await q('SELECT 1 FROM connection WHERE org_id = ?', o.org)).toHaveLength(1);
  });

  it('a failed email lookup is a plain error, not a refusal', async () => {
    const o = await seedOrg('fa12');
    const { token } = await invite(o, 'mum@x.co');
    await users('fa12p');
    const res = await makeAppFor(
      prod,
      '/api/family-invites/accept',
      { method: 'POST', headers: { ...authAs('fa12p'), 'content-type': 'application/json' }, body: JSON.stringify({ token }) },
      {
        fetchVerifiedEmail: async () => {
          throw new Error('down');
        },
      },
    );
    expect(res.status).toBe(502);
  });
});

describe('the safety net and peek', () => {
  it('mine lists invites for my email only', async () => {
    const o = await seedOrg('fm1');
    const mine = await invite(o, 'fm1mum@x.co', 'Mia');
    await invite(o, 'other@x.co', 'Zed');
    const old = await invite(o, 'fm1mum@x.co', 'Old');
    await expire(old.id);
    await users('fm1p', 'fm1n');
    verified.fm1p = 'fm1mum@x.co';
    expect(await json(await api('GET', '/api/family-invites/mine', 'fm1p'))).toEqual([{ id: mine.id, orgName: 'Little fm1 Daycare', childName: 'Mia' }]);
    expect(await json(await api('GET', '/api/family-invites/mine', 'fm1n'))).toEqual([]);
    // Once joined it no longer shows.
    expect((await accept('fm1p', { inviteId: mine.id })).status).toBe(200);
    expect(await json(await api('GET', '/api/family-invites/mine', 'fm1p'))).toEqual([]);
  });

  it('mine reuses a verified email for 5 minutes per user; accept always asks afresh', async () => {
    const o = await seedOrg('fm9');
    const inv = await invite(o, 'fm9mum@x.co', 'Mia');
    await users('fm9p', 'fm9q');
    verified.fm9p = 'fm9mum@x.co';
    verified.fm9q = null;
    const lookups: string[] = [];
    const fetchVerifiedEmail = async (id: string) => (lookups.push(id), verified[id] ?? null);
    const { createApp } = await import('../src/index');
    const { testVerify, testFetchProfile } = await import('./helpers');
    const app = createApp({ verify: testVerify, fetchProfile: testFetchProfile, email: fakeEmail, fetchVerifiedEmail });
    const get = async (user: string) => json(await app.request('/api/family-invites/mine', { headers: authAs(user) }, prod));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(NOW);
      expect(await get('fm9p')).toEqual([{ id: inv.id, orgName: 'Little fm9 Daycare', childName: 'Mia' }]);
      expect(await get('fm9p')).toHaveLength(1);
      expect(await get('fm9q')).toEqual([]);
      expect(lookups).toEqual(['fm9p', 'fm9q']); // one lookup each
      // Five minutes on, it asks again.
      vi.setSystemTime(NOW + 5 * 60_000 + 1);
      await get('fm9p');
      expect(lookups).toEqual(['fm9p', 'fm9q', 'fm9p']);
      // Accepting never uses the remembered email.
      const res = await app.request('/api/family-invites/accept', { method: 'POST', headers: { ...authAs('fm9p'), 'content-type': 'application/json' }, body: JSON.stringify({ inviteId: inv.id }) }, prod);
      expect(res.status).toBe(200);
      expect(lookups).toEqual(['fm9p', 'fm9q', 'fm9p', 'fm9p']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('peek tells a token holder who invited them, without signing in', async () => {
    const o = await seedOrg('fm2');
    const { token, id } = await invite(o, 'parent@gmail.com', 'Mia');
    const peek = () => makeAppFor(prod, '/api/family-invites/peek', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    expect(await json(await peek())).toEqual({ orgName: 'Little fm2 Daycare', childName: 'Mia', emailMasked: 'p•••@gmail.com' });
    await env.DB.prepare(`UPDATE family_invite SET status = 'cancelled' WHERE id = ?`).bind(id).run();
    expect(await code(await peek())).toBe('INVITE_INVALID');
  });
});

describe('the emailed link', () => {
  it('expired token shows the expired page', async () => {
    const o = await seedOrg('fl1');
    const { id, token } = await invite(o, 'mum@x.co');
    await expire(id);
    for (const t of [token, 'unknown'.repeat(8)]) {
      const res = await page(`/i/${t}`, ANDROID);
      expect(res.status).toBe(410);
      expect(await res.text()).toContain('This invite has expired. Ask the daycare to send a new one.');
    }
    expect(await q('SELECT status FROM family_invite WHERE id = ?', id)).toEqual([{ status: 'sent' }]);
  });

  it('android user agent is redirected to Play with the token in referrer', async () => {
    const o = await seedOrg('fl2');
    const { id, token } = await invite(o, 'mum@x.co');
    const res = await page(`/i/${token}`, ANDROID);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`https://play.google.com/store/apps/details?id=app.everthere&referrer=invite%3D${token}`);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    const row = (await q<Json>('SELECT status, opened_at FROM family_invite WHERE id = ?', id))[0]!;
    expect(row.status).toBe('opened');
    expect(row.opened_at).toBeGreaterThan(0);
    // Opening again keeps the first time.
    await page(`/i/${token}`, ANDROID);
    expect((await q<Json>('SELECT opened_at FROM family_invite WHERE id = ?', id))[0]!.opened_at).toBe(row.opened_at);
  });

  it('a desktop browser is told to open the email on an Android phone', async () => {
    const o = await seedOrg('fl3');
    const { token } = await invite(o, 'mum@x.co');
    const res = await page(`/i/${token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const html = await res.text();
    expect(html).toContain('Open this email on your Android phone to join.');
    expect(html).not.toContain('<script');
    expect(html).not.toContain(token);
  });

  it('not-me asks first: GET and HEAD leave the invite open, POST declines it', async () => {
    const o = await seedOrg('fl4');
    const { id, token } = await invite(o, 'mum@x.co');
    const res = await page(`/n/${token}`, ANDROID);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Was this invite not meant for you?');
    expect(html).toContain(`<form method="post" action="/n/${token}">`);
    // The older link shape still asks, and the older POST still declines (same behaviour).
    expect(await (await page(`/i/${token}?not-me=1`, ANDROID)).text()).toContain('Was this invite not meant for you?');
    expect(html).not.toContain('<script');
    const head = await makeAppFor(prod, `/n/${token}`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await q('SELECT status FROM family_invite WHERE id = ?', id)).toEqual([{ status: 'sent' }]);

    const post = await makeAppFor(prod, `/n/${token}`, { method: 'POST' });
    expect(post.status).toBe(200);
    expect(await post.text()).toContain('Thanks. We won&#39;t use this email again for this invite.');
    expect(await q('SELECT status FROM family_invite WHERE id = ?', id)).toEqual([{ status: 'declined' }]);
    expect((await page(`/i/${token}`, ANDROID)).status).toBe(410);
    // The daycare still sees it, as declined; and the confirm page for a dead invite is the expired page.
    const list = await json(await api('GET', `/api/orgs/${o.org}/family-invites`, o.admin));
    expect(list.map((i: Json) => [i.id, i.status])).toEqual([[id, 'declined']]);
    expect((await page(`/n/${token}`)).status).toBe(410);
    expect((await page(`/i/${token}?not-me=1`)).status).toBe(410);
    expect((await makeAppFor(prod, `/n/${token}`, { method: 'POST' })).status).toBe(410);
    expect((await makeAppFor(prod, `/i/${token}/not-me`, { method: 'POST' })).status).toBe(410);
    expect(await code(await api('POST', `/api/family-invites/${id}/resend`, o.admin))).toBe('INVALID');

    // Not-me on a joined invite changes nothing.
    const j = await invite(o, 'mum@x.co');
    await users('fl4p');
    verified.fl4p = 'mum@x.co';
    await accept('fl4p', { token: j.token });
    expect((await makeAppFor(prod, `/i/${j.token}/not-me`, { method: 'POST' })).status).toBe(410);
    expect(await q('SELECT status FROM family_invite WHERE id = ?', j.id)).toEqual([{ status: 'joined' }]);
  });

  it('the director link goes to Play on Android and to the phone page elsewhere', async () => {
    const token = 'd'.repeat(64);
    await env.DB.prepare(`INSERT INTO invite_code (code, type, payload, created_by, expires_at) VALUES (?, 'director', '{}', 'owner', ?)`)
      .bind(await sha256Hex(token), Date.now() + 1e9)
      .run();
    const a = await page(`/i/d/${token}`, ANDROID);
    expect(a.status).toBe(302);
    expect(a.headers.get('Location')).toBe(`https://play.google.com/store/apps/details?id=app.everthere&referrer=director%3D${token}`);
    expect(await (await page(`/i/d/${token}`)).text()).toContain('Open this email on your Android phone');
    expect((await page(`/i/d/${'e'.repeat(64)}`, ANDROID)).status).toBe(410);
    await env.DB.prepare('UPDATE invite_code SET expires_at = ? WHERE code = ?').bind(Date.now() - 1, await sha256Hex(token)).run();
    expect((await page(`/i/d/${token}`, ANDROID)).status).toBe(410);
  });

  it('assetlinks.json lists the Android app, or is 404 without a fingerprint', async () => {
    const res = await page('/.well-known/assetlinks.json');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'app.everthere', sha256_cert_fingerprints: [FP] } },
    ]);
    expect((await page('/.well-known/assetlinks.json', 'x', { ...prod, ANDROID_CERT_SHA256: '' })).status).toBe(404);
    expect((await page('/.well-known/assetlinks.json', 'x', { ...prod, ANDROID_CERT_SHA256: undefined })).status).toBe(404);
  });
});

describe('enrollment codes by stack', () => {
  it('production refuses a parent_enrollment code; hackathon still accepts it', async () => {
    const o = await seedOrg('fe1');
    await users('fe1p');
    await seedRows(env, { enrollment: [{ id: 'fe1en', org_id: o.org, classroom_id: o.cl, child_name: 'Kit', invite_code: 'X', status: 'invited', created_at: NOW }] });
    const { code: c } = await createInvite(env, { type: 'parent_enrollment', payload: { orgId: o.org, enrollmentId: 'fe1en' }, createdBy: o.admin });
    const refused = await api('POST', '/api/invites/redeem', 'fe1p', { code: c });
    expect(await code(refused)).toBe('INVITE_INVALID');
    expect(await q('SELECT status FROM enrollment WHERE id = ?', 'fe1en')).toEqual([{ status: 'invited' }]);
    // The same code on the hackathon stack (DEMO_ENABLED unset) links the child.
    const ok = await api('POST', '/api/invites/redeem', 'fe1p', { code: c }, env);
    expect(ok.status).toBe(200);
    expect(await q('SELECT status FROM enrollment WHERE id = ?', 'fe1en')).toEqual([{ status: 'linked' }]);
  });
});
