import { describe, it, expect, vi } from 'vitest';
import { makeApp, authAs, seedRows } from './helpers';
import { clerkAdmin, type ClerkAdmin } from '../src/auth/clerkAdmin';
import { DUMMY_HASH, REMOVED_HASH } from '../src/services/nannies';
import { hashPassword, unb64, verifyPassword } from '../src/lib/password';
import { hashPin, verifyPin } from '../src/auth/acting';

const NOW = Date.now();
let seq = 0;

function fakeClerk() {
  const created: { username: string; firstName: string; lastName?: string }[] = [];
  const admin = {
    createUser: vi.fn(async (b: { username: string; firstName: string; lastName?: string }) => {
      created.push(b);
      return { id: `user_nanny_${++seq}_${Math.random().toString(36).slice(2, 8)}` };
    }),
    revokeSessions: vi.fn(async (_userId: string) => {}),
    deleteUser: vi.fn(async (_userId: string) => {}),
  } satisfies ClerkAdmin;
  return { admin, created };
}

const clerk = fakeClerk();
const signInToken = vi.fn(async (_env: unknown, userId: string) => `ticket:${userId}`);
const { env, request } = makeApp({ clerkAdmin: clerk.admin, signInToken });

type Json = Record<string, any>;
const send = (method: string, path: string, user: string | null, body?: unknown, headers: Record<string, string> = {}) =>
  request(path, {
    method,
    headers: { ...(user ? authAs(user) : {}), 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const errCode = async (res: Response) => ((await res.json()) as { error?: { code: string } }).error?.code;
const q = <T>(sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .all<T>()
    .then((r) => r.results);

/** A family with one parent and two children, all ids prefixed by `p`. */
async function seedFamily(p: string) {
  await seedRows(env, {
    user: [{ id: `${p}_parent`, name: `Parent ${p}`, email: `${p}@x`, created_at: NOW }],
    family: [{ id: `${p}_fam`, created_at: NOW }],
    family_member: [{ family_id: `${p}_fam`, user_id: `${p}_parent` }],
    child: [
      { id: `${p}_c1`, family_id: `${p}_fam`, name: 'Ava', timezone: 'UTC' },
      { id: `${p}_c2`, family_id: `${p}_fam`, name: 'Ben', timezone: 'UTC' },
    ],
  });
  return { parent: `${p}_parent`, fam: `${p}_fam`, c1: `${p}_c1`, c2: `${p}_c2` };
}

async function createNanny(parent: string, fam: string, body: Json) {
  return send('POST', `/api/families/${fam}/nannies`, parent, body);
}

const signIn = (username: string, password: string, ip: string) =>
  send('POST', '/api/nanny/sign-in', null, { username, password }, { 'CF-Connecting-IP': ip });

describe('password hashing', () => {
  it('same pbkdf2 format as PINs, verifies only the right password, and PINs still verify', async () => {
    const h = await hashPassword('correct horse');
    expect(h).toMatch(/^pbkdf2\$100000\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(await verifyPassword('correct horse', h)).toBe(true);
    expect(await verifyPassword('correct horsf', h)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
    expect(await verifyPassword('x', 'pbkdf2$0$AA==$AA==')).toBe(false);
    // The PIN format is unchanged by the shared derive.
    await seedRows(env, { user: [{ id: 'pw_pin_u', name: 'T', email: 't@x', created_at: NOW }], org: [{ id: 'pw_pin_o', name: 'O', timezone: 'UTC' }] });
    const pinHash = await hashPin('1234');
    expect(pinHash).toMatch(/^pbkdf2\$100000\$/);
    await seedRows(env, { staff_pin: [{ user_id: 'pw_pin_u', org_id: 'pw_pin_o', pin_hash: pinHash }] });
    expect(await verifyPin(env, 'pw_pin_u', 'pw_pin_o', '1234')).toBe(true);
    expect(await verifyPin(env, 'pw_pin_u', 'pw_pin_o', '1235')).toBe(false);
  });
});

describe('nanny logins', () => {
  it('parent creates a nanny: user row, nanny_login row, home connections for each child', async () => {
    const f = await seedFamily('n1');
    const res = await createNanny(f.parent, f.fam, { name: '  Jess Rivera ', username: ' Jess.Rivera1 ', password: 'hunter2hunter2', childIds: [f.c1, f.c2] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body).toEqual({ userId: expect.any(String), username: 'Jess.Rivera1', name: 'Jess Rivera' });
    const id = body.userId as string;
    // Clerk gets '.' mapped to '_' (Clerk may refuse dots; ours never contain '_'). Our own username keeps the dot.
    expect(clerk.admin.createUser).toHaveBeenLastCalledWith({ username: 'jess_rivera1', firstName: 'Jess', lastName: 'Rivera' });

    expect(await q('SELECT name, email FROM user WHERE id = ?', id)).toEqual([{ name: 'Jess Rivera', email: '' }]);
    const [login] = await q<Json>('SELECT * FROM nanny_login WHERE user_id = ?', id);
    expect(login).toMatchObject({ family_id: f.fam, username: 'Jess.Rivera1', username_lc: 'jess.rivera1', created_by: f.parent });
    expect(login!.password_hash).toMatch(/^pbkdf2\$100000\$/);
    expect(login!.password_hash).not.toContain('hunter2');
    const conns = await q<Json>(
      `SELECT child_id, org_id, transcript_access FROM connection WHERE kind = 'home' AND caregiver_user_id = ? ORDER BY child_id`,
      id,
    );
    expect(conns).toEqual([
      { child_id: f.c1, org_id: null, transcript_access: 0 },
      { child_id: f.c2, org_id: null, transcript_access: 0 },
    ]);

    // Listed for the family, and her caregiver view shows both children.
    const list = (await (await send('GET', `/api/families/${f.fam}/nannies`, f.parent)).json()) as Json;
    expect(list).toEqual({ nannies: [{ userId: id, name: 'Jess Rivera', username: 'Jess.Rivera1', childIds: [f.c1, f.c2] }] });
    const kids = (await (await send('GET', '/api/caregiver/children', id)).json()) as Json;
    expect(kids.children.map((k: Json) => k.id).sort()).toEqual([f.c1, f.c2]);
  });

  it('rejects bad bodies and children outside the family, without creating a Clerk user', async () => {
    const f = await seedFamily('n2');
    const other = await seedFamily('n2x');
    const calls = clerk.admin.createUser.mock.calls.length;
    const base = { name: 'Kim', username: 'kim.n2', password: 'longenough', childIds: [f.c1] };
    for (const bad of [
      { ...base, username: 'ab' },
      { ...base, username: 'has space' },
      { ...base, username: 'under_score' },
      { ...base, username: 'a'.repeat(21) },
      { ...base, password: 'short' },
      { ...base, password: 'x'.repeat(129) },
      { ...base, name: '' },
      { ...base, name: 'x'.repeat(61) },
      { ...base, childIds: [] },
      { ...base, childIds: Array.from({ length: 21 }, (_, i) => `c${i}`) },
      { ...base, childIds: [other.c1] },
      { ...base, childIds: ['no-such-child'] },
    ]) {
      const res = await createNanny(f.parent, f.fam, bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(await errCode(res)).toBe('INVALID');
    }
    expect(clerk.admin.createUser.mock.calls.length).toBe(calls);
    expect(await q('SELECT 1 FROM nanny_login WHERE family_id = ?', f.fam)).toHaveLength(0);
  });

  it('a 4th nanny in one family is refused (INVALID, "up to 3 nannies")', async () => {
    const f = await seedFamily('n3');
    for (const u of ['n3.one', 'n3.two', 'n3.three']) {
      expect((await createNanny(f.parent, f.fam, { name: u, username: u, password: 'password123', childIds: [f.c1] })).status).toBe(200);
    }
    const calls = clerk.admin.createUser.mock.calls.length;
    const res = await createNanny(f.parent, f.fam, { name: 'Four', username: 'n3.four', password: 'password123', childIds: [f.c1] });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Json;
    expect(body.error.code).toBe('INVALID');
    expect(body.error.message).toContain('up to 3 nannies');
    expect(clerk.admin.createUser.mock.calls.length).toBe(calls);
    expect(await q('SELECT 1 FROM nanny_login WHERE family_id = ?', f.fam)).toHaveLength(3);
  });

  it('concurrent creates can never pass 3 nannies; the loser\'s Clerk user is deleted', async () => {
    const f = await seedFamily('n3r');
    for (const u of ['n3r.one', 'n3r.two']) {
      expect((await createNanny(f.parent, f.fam, { name: u, username: u, password: 'password123', childIds: [f.c1] })).status).toBe(200);
    }
    clerk.admin.deleteUser.mockClear();
    const before = clerk.admin.createUser.mock.calls.length;
    const rs = await Promise.all(
      ['n3r.three', 'n3r.four', 'n3r.five'].map((u) => createNanny(f.parent, f.fam, { name: u, username: u, password: 'password123', childIds: [f.c1] })),
    );
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await q('SELECT 1 FROM nanny_login WHERE family_id = ?', f.fam)).toHaveLength(3);
    const losers = rs.filter((r) => r.status !== 200);
    for (const r of losers) expect(await errCode(r)).toBe('INVALID');
    // Losers that got as far as Clerk had their Clerk user deleted, and left no user row or connection behind.
    expect(clerk.admin.deleteUser.mock.calls.length).toBe(clerk.admin.createUser.mock.calls.length - before - 1);
    for (const [id] of clerk.admin.deleteUser.mock.calls) {
      expect(await q('SELECT 1 FROM user WHERE id = ?', id)).toHaveLength(0);
      expect(await q('SELECT 1 FROM connection WHERE caregiver_user_id = ?', id)).toHaveLength(0);
    }
  });

  it('username is unique case-insensitively: creating "Jess.Rivera" after "jess.rivera" is refused', async () => {
    const f = await seedFamily('n4');
    const g = await seedFamily('n4b');
    expect((await createNanny(f.parent, f.fam, { name: 'Jess', username: 'jess.rivera', password: 'password123', childIds: [f.c1] })).status).toBe(200);
    const calls = clerk.admin.createUser.mock.calls.length;
    const res = await createNanny(g.parent, g.fam, { name: 'Jess', username: 'Jess.Rivera', password: 'password123', childIds: [g.c1] });
    expect(res.status).toBe(400);
    expect(await errCode(res)).toBe('INVALID');
    expect(clerk.admin.createUser.mock.calls.length).toBe(calls);
    expect(await q('SELECT 1 FROM nanny_login WHERE username_lc = ?', 'jess.rivera')).toHaveLength(1);
  });

  it('if the D1 batch fails after the Clerk user exists, the Clerk user is deleted', async () => {
    const f = await seedFamily('n5');
    // A user row already holding the id Clerk will return makes the batch's user INSERT fail.
    const clash = `user_clash_${Math.random().toString(36).slice(2, 8)}`;
    await seedRows(env, { user: [{ id: clash, name: 'Someone', email: 's@x', created_at: NOW }] });
    clerk.admin.createUser.mockImplementationOnce(async () => ({ id: clash }));
    const res = await createNanny(f.parent, f.fam, { name: 'Lee', username: 'lee.n5', password: 'password123', childIds: [f.c1] });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(clerk.admin.deleteUser).toHaveBeenCalledWith(clash);
    expect(await q('SELECT 1 FROM nanny_login WHERE username_lc = ?', 'lee.n5')).toHaveLength(0);
    expect(await q(`SELECT 1 FROM connection WHERE caregiver_user_id = ?`, clash)).toHaveLength(0);
  });

  it('a Clerk failure on create is INTERNAL and writes nothing', async () => {
    const f = await seedFamily('n6');
    clerk.admin.createUser.mockImplementationOnce(async () => {
      throw new Error('Clerk createUser failed (422)');
    });
    const res = await createNanny(f.parent, f.fam, { name: 'Max', username: 'max.n6', password: 'password123', childIds: [f.c1] });
    expect(await errCode(res)).toBe('INTERNAL');
    expect(await q('SELECT 1 FROM nanny_login WHERE username_lc = ?', 'max.n6')).toHaveLength(0);
  });

  it('sign-in trims and lowercases the username and returns a ticket for the right password', async () => {
    const f = await seedFamily('n7');
    const id = ((await (await createNanny(f.parent, f.fam, { name: 'Ana', username: 'Ana.N7', password: 'Secret-pass-1', childIds: [f.c1] })).json()) as Json)
      .userId as string;
    const res = await signIn('  ANA.n7  ', 'Secret-pass-1', '10.7.0.1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ticket: `ticket:${id}` });
    expect(signInToken).toHaveBeenLastCalledWith(expect.anything(), id);
    // The password is case-sensitive and not trimmed.
    expect(await errCode(await signIn('ana.n7', 'secret-pass-1', '10.7.0.2'))).toBe('UNAUTHENTICATED');
    expect(await errCode(await signIn('ana.n7', ' Secret-pass-1', '10.7.0.3'))).toBe('UNAUTHENTICATED');
    // Public: no Authorization header needed (already shown), and a bad body is INVALID.
    const bad = await send('POST', '/api/nanny/sign-in', null, { username: 'ana.n7' }, { 'CF-Connecting-IP': '10.7.0.4' });
    expect(await errCode(bad)).toBe('INVALID');
  });

  it('a successful sign-in records the time; a wrong password does not', async () => {
    const f = await seedFamily('n7b');
    const id = ((await (await createNanny(f.parent, f.fam, { name: 'Ana', username: 'ana.n7b', password: 'Secret-pass-1', childIds: [f.c1] })).json()) as Json).userId as string;
    const at = (await q<{ t: number | null }>('SELECT last_sign_in_at AS t FROM nanny_login WHERE user_id = ?', id))[0]!.t;
    expect(at).toBeNull();
    await signIn('ana.n7b', 'wrong-password', '10.7.1.1');
    expect((await q<{ t: number | null }>('SELECT last_sign_in_at AS t FROM nanny_login WHERE user_id = ?', id))[0]!.t).toBeNull();
    const before = Date.now();
    expect((await signIn('ana.n7b', 'Secret-pass-1', '10.7.1.2')).status).toBe(200);
    expect((await q<{ t: number | null }>('SELECT last_sign_in_at AS t FROM nanny_login WHERE user_id = ?', id))[0]!.t).toBeGreaterThanOrEqual(before);
  });

  it('wrong password and unknown username look the same', async () => {
    const f = await seedFamily('n8');
    await createNanny(f.parent, f.fam, { name: 'Bo', username: 'bo.n8', password: 'password123', childIds: [f.c1] });
    const wrong = await signIn('bo.n8', 'password124', '10.8.0.1');
    const unknown = await signIn('nobody.n8', 'password123', '10.8.0.2');
    const malformed = await signIn('no', 'password123', '10.8.0.3');
    expect(wrong.status).toBe(401);
    const bodies = await Promise.all([wrong.json(), unknown.json(), malformed.json()]);
    expect(bodies[0]).toEqual({ error: { code: 'UNAUTHENTICATED', message: "That username or password isn't right" } });
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual(bodies[0]);
    expect(unknown.status).toBe(401);
    expect(malformed.status).toBe(401);
  });

  it('wrong password returns UNAUTHENTICATED; the 6th try within 10 minutes for the same username returns RATE_LIMITED', async () => {
    const f = await seedFamily('n9');
    await createNanny(f.parent, f.fam, { name: 'Cy', username: 'cy.n9', password: 'password123', childIds: [f.c1] });
    for (let i = 1; i <= 5; i++) {
      const res = await signIn('cy.n9', 'wrong-password', `10.9.0.${i}`);
      expect(res.status).toBe(401);
      expect(await errCode(res)).toBe('UNAUTHENTICATED');
    }
    // Different IP, right password, any spelling of the same username: still limited.
    const sixth = await signIn(' CY.N9 ', 'password123', '10.9.0.99');
    expect(sixth.status).toBe(429);
    expect(await errCode(sixth)).toBe('RATE_LIMITED');
  });

  it('the 6th sign-in from one IP within 10 minutes is RATE_LIMITED, whatever the username', async () => {
    const f = await seedFamily('n10');
    await createNanny(f.parent, f.fam, { name: 'Di', username: 'di.n10', password: 'password123', childIds: [f.c1] });
    for (let i = 1; i <= 5; i++) expect((await signIn(`guess${i}.n10`, 'password123', '10.10.0.1')).status).toBe(401);
    const sixth = await signIn('di.n10', 'password123', '10.10.0.1');
    expect(await errCode(sixth)).toBe('RATE_LIMITED');
    // Another IP is unaffected.
    expect((await signIn('di.n10', 'password123', '10.10.0.2')).status).toBe(200);
  });

  it('password reset calls clerkAdmin.revokeSessions(nannyUserId) and the old password no longer signs in', async () => {
    const f = await seedFamily('n11');
    const id = ((await (await createNanny(f.parent, f.fam, { name: 'Eve', username: 'eve.n11', password: 'old-password', childIds: [f.c1] })).json()) as Json)
      .userId as string;
    clerk.admin.revokeSessions.mockClear();
    const res = await send('POST', `/api/nannies/${id}/password`, f.parent, { password: 'new-password' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(clerk.admin.revokeSessions).toHaveBeenCalledWith(id);
    const [row] = await q<Json>('SELECT password_changed_at FROM nanny_login WHERE user_id = ?', id);
    expect(row!.password_changed_at).toBeGreaterThanOrEqual(NOW);
    expect(await errCode(await signIn('eve.n11', 'old-password', '10.11.0.1'))).toBe('UNAUTHENTICATED');
    expect((await signIn('eve.n11', 'new-password', '10.11.0.2')).status).toBe(200);
    // A short password is refused.
    expect(await errCode(await send('POST', `/api/nannies/${id}/password`, f.parent, { password: 'short' }))).toBe('INVALID');
  });

  it('a token issued before a password reset is rejected (UNAUTHENTICATED) and one issued after is accepted', async () => {
    const f = await seedFamily('n11t');
    const id = ((await (await createNanny(f.parent, f.fam, { name: 'Tia', username: 'tia.n11t', password: 'old-password', childIds: [f.c1] })).json()) as Json)
      .userId as string;
    const before = Math.floor(Date.now() / 1000) - 5;
    const kids = (iat?: number) => send('GET', '/api/caregiver/children', null, undefined, authAs(id, iat));
    // Before any reset (password_changed_at NULL), her tokens work.
    expect((await kids(before)).status).toBe(200);
    expect((await send('POST', `/api/nannies/${id}/password`, f.parent, { password: 'new-password' })).status).toBe(200);
    const [row] = await q<{ password_changed_at: number }>('SELECT password_changed_at FROM nanny_login WHERE user_id = ?', id);
    const changedS = row!.password_changed_at / 1000;

    const old = await kids(before);
    expect(old.status).toBe(401);
    expect(await errCode(old)).toBe('UNAUTHENTICATED');
    expect(await errCode(await kids(Math.floor(changedS) - 1))).toBe('UNAUTHENTICATED');
    expect(await errCode(await kids())).toBe('UNAUTHENTICATED'); // no iat at all: refused once her password changed
    const fresh = await kids(Math.ceil(changedS) + 1);
    expect(fresh.status).toBe(200);
    expect(((await fresh.json()) as Json).children.map((k: Json) => k.id)).toEqual([f.c1]);
    // Parents are unaffected (no nanny_login): a parent token with an old iat still works.
    expect((await send('GET', `/api/families/${f.fam}/nannies`, null, undefined, authAs(f.parent, before))).status).toBe(200);
  });

  it('PUT children replaces her home connections (family children only), keeping transcript access on kept ones', async () => {
    const f = await seedFamily('n12');
    const other = await seedFamily('n12x');
    const id = ((await (await createNanny(f.parent, f.fam, { name: 'Flo', username: 'flo.n12', password: 'password123', childIds: [f.c1] })).json()) as Json)
      .userId as string;
    await env.DB.prepare(`UPDATE connection SET transcript_access = 1 WHERE caregiver_user_id = ? AND child_id = ?`).bind(id, f.c1).run();

    expect((await send('PUT', `/api/nannies/${id}/children`, f.parent, { childIds: [f.c1, f.c2] })).status).toBe(200);
    expect(await q(`SELECT child_id, transcript_access FROM connection WHERE caregiver_user_id = ? ORDER BY child_id`, id)).toEqual([
      { child_id: f.c1, transcript_access: 1 },
      { child_id: f.c2, transcript_access: 0 },
    ]);
    expect((await send('PUT', `/api/nannies/${id}/children`, f.parent, { childIds: [f.c2] })).status).toBe(200);
    expect(await q(`SELECT child_id FROM connection WHERE caregiver_user_id = ?`, id)).toEqual([{ child_id: f.c2 }]);

    for (const childIds of [[], [other.c1], [f.c1, 'nope']]) {
      expect(await errCode(await send('PUT', `/api/nannies/${id}/children`, f.parent, { childIds }))).toBe('INVALID');
    }
    expect(await q(`SELECT child_id FROM connection WHERE caregiver_user_id = ?`, id)).toEqual([{ child_id: f.c2 }]);
  });

  it('removing a nanny deletes her connections, marks her login removed, calls revokeSessions, and her access is gone', async () => {
    const f = await seedFamily('n13');
    const id = ((await (await createNanny(f.parent, f.fam, { name: 'Gus', username: 'gus.n13', password: 'password123', childIds: [f.c1, f.c2] })).json()) as Json)
      .userId as string;
    const issued = Math.floor(Date.now() / 1000) - 5;
    const asHer = (iat?: number) => authAs(id, iat);
    expect(((await (await send('GET', '/api/caregiver/children', null, undefined, asHer(issued))).json()) as Json).children).toHaveLength(2);
    clerk.admin.revokeSessions.mockClear();
    clerk.admin.deleteUser.mockClear();

    const res = await send('DELETE', `/api/nannies/${id}`, f.parent);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(clerk.admin.revokeSessions).toHaveBeenCalledWith(id);
    expect(clerk.admin.deleteUser).toHaveBeenCalledWith(id);
    expect(await q('SELECT 1 FROM connection WHERE caregiver_user_id = ?', id)).toHaveLength(0);
    // The row stays, marked removed: she stays restricted and pre-removal tokens are refused.
    const [login] = await q<Json>('SELECT password_hash, password_changed_at, username FROM nanny_login WHERE user_id = ?', id);
    expect(login).toMatchObject({ password_hash: REMOVED_HASH, username: 'gus.n13' });
    expect(login!.password_changed_at).toBeGreaterThanOrEqual(NOW);
    expect(await verifyPassword('password123', REMOVED_HASH)).toBe(false);
    expect(await verifyPassword('', REMOVED_HASH)).toBe(false);
    // Removed: no longer manageable.
    expect(await errCode(await send('DELETE', `/api/nannies/${id}`, f.parent))).toBe('NOT_FOUND');
    expect(await errCode(await send('POST', `/api/nannies/${id}/password`, f.parent, { password: 'password999' }))).toBe('NOT_FOUND');
    expect(await errCode(await send('PUT', `/api/nannies/${id}/children`, f.parent, { childIds: [f.c1] }))).toBe('NOT_FOUND');
    expect(await q('SELECT 1 FROM connection WHERE caregiver_user_id = ?', id)).toHaveLength(0);
    // Even a token minted after the removal (she can't get one, but) still sees nothing and is still restricted.
    const later = Math.ceil(login!.password_changed_at / 1000) + 1;
    expect(await (await send('GET', '/api/caregiver/children', null, undefined, asHer(later))).json()).toEqual({ children: [] });
    expect(await errCode(await send('POST', '/api/families', null, {}, asHer(later)))).toBe('FORBIDDEN');
    // The username is free again.
    expect((await createNanny(f.parent, f.fam, { name: 'Gus', username: 'gus.n13', password: 'password123', childIds: [f.c1] })).status).toBe(200);
  });

  it("after removal, a pre-removal token gets UNAUTHENTICATED, sign-in fails, and the removed nanny doesn't count toward the 3-nanny cap or appear in the list", async () => {
    const f = await seedFamily('n13c');
    const ids: string[] = [];
    for (const u of ['n13c.one', 'n13c.two', 'n13c.three']) {
      ids.push(((await (await createNanny(f.parent, f.fam, { name: u, username: u, password: 'password123', childIds: [f.c1] })).json()) as Json).userId);
    }
    const issued = Math.floor(Date.now() / 1000) - 5;
    const gone = ids[0]!;
    expect((await send('GET', '/api/caregiver/children', null, undefined, authAs(gone, issued))).status).toBe(200);
    expect((await send('DELETE', `/api/nannies/${gone}`, f.parent)).status).toBe(200);

    const after = await send('GET', '/api/caregiver/children', null, undefined, authAs(gone, issued));
    expect(after.status).toBe(401);
    expect(await errCode(after)).toBe('UNAUTHENTICATED');
    expect(await errCode(await send('GET', '/api/me', null, undefined, authAs(gone, issued)))).toBe('UNAUTHENTICATED');
    expect(await errCode(await signIn('n13c.one', 'password123', '10.13.1.1'))).toBe('UNAUTHENTICATED');

    const list = (await (await send('GET', `/api/families/${f.fam}/nannies`, f.parent)).json()) as Json;
    expect(list.nannies.map((n: Json) => n.userId)).toEqual([ids[1], ids[2]]);
    // The freed seat can be filled; then the cap applies again.
    expect((await createNanny(f.parent, f.fam, { name: 'Four', username: 'n13c.four', password: 'password123', childIds: [f.c1] })).status).toBe(200);
    const fifth = await createNanny(f.parent, f.fam, { name: 'Five', username: 'n13c.five', password: 'password123', childIds: [f.c1] });
    expect(((await fifth.json()) as Json).error.message).toContain('up to 3 nannies');
    // The other nannies' tokens are untouched by her removal.
    expect((await send('GET', '/api/caregiver/children', null, undefined, authAs(ids[1]!, issued))).status).toBe(200);
  });

  it('a nanny cannot call POST /api/families/:id/nannies, PUT plans, POST /api/avatars (FORBIDDEN or NOT_FOUND)', async () => {
    const f = await seedFamily('n14');
    await seedRows(env, { avatar: [{ id: 'n14_av', user_id: f.parent, status: 'approved', parent_title: 'Mommy', created_at: NOW }] });
    const id = ((await (await createNanny(f.parent, f.fam, { name: 'Hal', username: 'hal.n14', password: 'password123', childIds: [f.c1] })).json()) as Json)
      .userId as string;
    const denied = ['FORBIDDEN', 'NOT_FOUND'];

    const mk = await send('POST', `/api/families/${f.fam}/nannies`, id, { name: 'X', username: 'x.n14', password: 'password123', childIds: [f.c1] });
    expect(await errCode(mk)).toBe('NOT_FOUND');
    const plan = await send('PUT', `/api/children/${f.c1}/plans/n14_av`, id, { tone: 'calm' });
    expect(denied).toContain(await errCode(plan));
    const av = await send('POST', '/api/avatars', id, {
      photoKey: `avatar/${id}/abcdefghijklmnopqrstu.jpg`,
      voiceId: 'coral',
      consentName: 'Hal',
      consentAccepted: true,
      parentTitle: 'Mommy',
    });
    expect(denied).toContain(await errCode(av));
    // Nor can she make herself a parent somewhere, or manage the other nannies.
    expect(denied).toContain(await errCode(await send('POST', '/api/families', id, {})));
    expect(denied).toContain(await errCode(await send('POST', '/api/children', id, { name: 'K', birthday: '2022-01-01', timezone: 'UTC' })));
    expect(await errCode(await send('GET', `/api/families/${f.fam}/nannies`, id))).toBe('NOT_FOUND');
    expect(await errCode(await send('POST', `/api/nannies/${id}/password`, id, { password: 'password999' }))).toBe('NOT_FOUND');
    expect(await errCode(await send('DELETE', `/api/nannies/${id}`, id))).toBe('NOT_FOUND');
    expect(await q('SELECT 1 FROM family_member WHERE user_id = ?', id)).toHaveLength(0);
    expect(await q('SELECT 1 FROM avatar WHERE user_id = ?', id)).toHaveLength(0);
  });

  it("a parent of another family cannot list or remove this family's nannies (NOT_FOUND)", async () => {
    const f = await seedFamily('n15');
    const g = await seedFamily('n15x');
    const id = ((await (await createNanny(f.parent, f.fam, { name: 'Ivy', username: 'ivy.n15', password: 'password123', childIds: [f.c1] })).json()) as Json)
      .userId as string;
    clerk.admin.revokeSessions.mockClear();
    expect(await errCode(await send('GET', `/api/families/${f.fam}/nannies`, g.parent))).toBe('NOT_FOUND');
    expect(await errCode(await send('DELETE', `/api/nannies/${id}`, g.parent))).toBe('NOT_FOUND');
    expect(await errCode(await send('POST', `/api/nannies/${id}/password`, g.parent, { password: 'password999' }))).toBe('NOT_FOUND');
    expect(await errCode(await send('PUT', `/api/nannies/${id}/children`, g.parent, { childIds: [g.c1] }))).toBe('NOT_FOUND');
    expect(await errCode(await send('POST', `/api/families/${f.fam}/nannies`, g.parent, { name: 'Z', username: 'z.n15', password: 'password123', childIds: [f.c1] }))).toBe(
      'NOT_FOUND',
    );
    // Unknown ids look the same.
    expect(await errCode(await send('DELETE', '/api/nannies/no-such-user', g.parent))).toBe('NOT_FOUND');
    expect(await errCode(await send('GET', '/api/families/no-such-fam/nannies', g.parent))).toBe('NOT_FOUND');
    expect(clerk.admin.revokeSessions).not.toHaveBeenCalled();
    expect(await q('SELECT 1 FROM nanny_login WHERE user_id = ?', id)).toHaveLength(1);
    // A parent's user id is not a nanny: NOT_FOUND, not removable.
    expect(await errCode(await send('DELETE', `/api/nannies/${f.parent}`, f.parent))).toBe('NOT_FOUND');
  });

  it('sign-in needs no session; nanny routes other than sign-in do', async () => {
    expect((await send('GET', '/api/families/x/nannies', null)).status).toBe(401);
    expect((await send('DELETE', '/api/nannies/x', null)).status).toBe(401);
  });
});

describe('sign-in internals', () => {
  it('the dummy hash is a real 100k-iteration hash, so an unknown username costs the same work', async () => {
    const [scheme, iters, salt, hash] = DUMMY_HASH.split('$');
    expect(scheme).toBe('pbkdf2');
    expect(iters).toBe('100000');
    expect(unb64(salt!)).toHaveLength(16);
    expect(unb64(hash!)).toHaveLength(32);
    expect(await verifyPassword('anything', DUMMY_HASH)).toBe(false);
  });
});

describe('clerkAdmin (Clerk Backend API)', () => {
  type Call = { url: string; method: string; auth: string | null; body: unknown };
  function fakeFetch(responses: Response[]) {
    const calls: Call[] = [];
    const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      calls.push({ url: String(input), method: init?.method ?? 'GET', auth: h.get('Authorization'), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return responses.shift() ?? new Response('{}', { status: 500 });
    }) as typeof fetch;
    return { calls, impl };
  }
  const E = { CLERK_SECRET_KEY: 'sk_test_fake' };

  it('createUser posts the username with no password requirement and returns the id', async () => {
    const f = fakeFetch([Response.json({ id: 'user_123' })]);
    expect(await clerkAdmin(E, f.impl).createUser({ username: 'jess.r', firstName: 'Jess', lastName: 'Rivera' })).toEqual({ id: 'user_123' });
    expect(f.calls).toEqual([
      {
        url: 'https://api.clerk.com/v1/users',
        method: 'POST',
        auth: 'Bearer sk_test_fake',
        body: { username: 'jess.r', first_name: 'Jess', last_name: 'Rivera', skip_password_requirement: true },
      },
    ]);
    const g = fakeFetch([Response.json({ errors: [{ code: 'form_param_unknown' }] }, { status: 422 })]);
    await expect(clerkAdmin(E, g.impl).createUser({ username: 'jess.r', firstName: 'Jess' })).rejects.toThrow(/422.*form_param_unknown/);
    expect(g.calls[0]!.body).toEqual({ username: 'jess.r', first_name: 'Jess', skip_password_requirement: true });
  });

  it('revokeSessions lists her active sessions and revokes each', async () => {
    const f = fakeFetch([Response.json([{ id: 'sess_1' }, { id: 'sess_2' }]), Response.json({}), Response.json({})]);
    await clerkAdmin(E, f.impl).revokeSessions('user_9');
    expect(f.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET https://api.clerk.com/v1/sessions?user_id=user_9&status=active&limit=500',
      'POST https://api.clerk.com/v1/sessions/sess_1/revoke',
      'POST https://api.clerk.com/v1/sessions/sess_2/revoke',
    ]);
    expect(f.calls.every((c) => c.auth === 'Bearer sk_test_fake')).toBe(true);
    const g = fakeFetch([Response.json([{ id: 'sess_1' }]), new Response('{}', { status: 500 })]);
    await expect(clerkAdmin(E, g.impl).revokeSessions('user_9')).rejects.toThrow(/revoke session failed \(500/);
    const h = fakeFetch([new Response('{}', { status: 401 })]);
    await expect(clerkAdmin(E, h.impl).revokeSessions('user_9')).rejects.toThrow(/list sessions failed \(401/);
  });

  it('deleteUser deletes; an already-gone user is fine', async () => {
    const f = fakeFetch([Response.json({ deleted: true }), new Response('{}', { status: 404 }), new Response('{}', { status: 500 })]);
    const a = clerkAdmin(E, f.impl);
    await a.deleteUser('user_9');
    await a.deleteUser('user_9');
    await expect(a.deleteUser('user_9')).rejects.toThrow(/500/);
    expect(f.calls[0]).toMatchObject({ url: 'https://api.clerk.com/v1/users/user_9', method: 'DELETE' });
  });
});
