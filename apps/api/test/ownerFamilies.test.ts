import { describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { ownerResetNannyPassword } from '../src/services/nannies';
import { createOwnerApp } from '../src/owner/app';
import type { Env } from '../src/env';
import type { ClerkAdmin } from '../src/auth/clerkAdmin';
import { hashPassword, verifyPassword } from '../src/lib/password';
import { authAs, makeApp, seedRows } from './helpers';

const NOW = Date.now();
const clerk = {
  createUser: vi.fn(async () => ({ id: 'x' })),
  revokeSessions: vi.fn(async (_id: string) => {}),
  deleteUser: vi.fn(async (_id: string) => {}),
} satisfies ClerkAdmin;
const ownerApp = createOwnerApp({ verify: async (t) => ({ email: t }), clerkAdmin: clerk });
const e: Env = { ...env, OWNER_EMAILS: 'boss@x.com' };

type Json = Record<string, any>;
/** `who` is the staff email: the test verifier accepts it as the token. */
const call = (method: string, path: string, who: string, body?: unknown) =>
  ownerApp.request(
    path,
    {
      method,
      headers: { 'Cf-Access-Jwt-Assertion': who, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    e,
  );
const BOSS = 'boss@x.com';
const SAM = 'sam@x.com';
const q = <T>(sql: string, ...b: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...b)
    .all<T>()
    .then((r) => r.results);
const code = async (res: Response) => ((await res.json()) as Json).error?.code;

await seedRows(env, { owner_staff: [{ email: SAM, role: 'support', added_by: BOSS, added_at: 1 }] });

/** A family: two parents (the first joined earlier), a child, a nanny, an avatar, a trial plan and a finished call. */
async function seedFamily(p: string) {
  const nannyHash = await hashPassword('old-password');
  await seedRows(env, {
    user: [
      { id: `${p}_p1`, name: 'Pat One', email: `Pat.${p}@Home.com`, created_at: NOW - 2000 },
      { id: `${p}_p2`, name: 'Pam Two', email: `pam.${p}@home.com`, created_at: NOW - 1000 },
      { id: `${p}_nan`, name: 'Nina Nanny', email: '', created_at: NOW },
    ],
    family: [{ id: `${p}_fam`, created_at: NOW - 3000 }],
    family_member: [
      { family_id: `${p}_fam`, user_id: `${p}_p2` },
      { family_id: `${p}_fam`, user_id: `${p}_p1` },
    ],
    child: [{ id: `${p}_c1`, family_id: `${p}_fam`, name: `Zorbo${p}`, timezone: 'UTC' }],
    nanny_login: [
      { user_id: `${p}_nan`, family_id: `${p}_fam`, username: `Nina.${p}`, username_lc: `nina.${p}`, password_hash: nannyHash, created_by: `${p}_p1`, created_at: NOW },
    ],
    connection: [{ id: `${p}_cn`, child_id: `${p}_c1`, kind: 'home', caregiver_user_id: `${p}_nan`, transcript_access: 0 }],
    avatar: [{ id: `${p}_av`, user_id: `${p}_p1`, status: 'approved', approved_at: NOW - 500, napster_agent_id: `agent_${p}`, created_at: NOW - 900 }],
    family_subscription: [{ family_id: `${p}_fam`, status: 'trial', is_trial: 1, sub_started_at: NOW - 1000, period_end: NOW + 86_400_000, updated_at: NOW }],
    comfort_session: [
      { id: `${p}_s1`, child_id: `${p}_c1`, avatar_id: `${p}_av`, caregiver_user_id: `${p}_nan`, started_at: NOW - 60_000, ended_at: NOW - 30_000, duration_s: 30, status: 'ended', kind: 'child' },
    ],
  });
  return { fam: `${p}_fam`, p1: `${p}_p1`, p2: `${p}_p2`, nan: `${p}_nan`, child: `${p}_c1`, email1: `Pat.${p}@Home.com` };
}

describe('owner search', () => {
  it('search finds a family by child name and by nanny username', async () => {
    const f = await seedFamily('sr1');
    const byChild = (await (await call('GET', '/owner/search?q=zorbosr1', BOSS)).json()) as Json;
    expect(byChild.families).toEqual([{ id: f.fam, parentEmails: [f.email1, 'pam.sr1@home.com'], childNames: ['Zorbosr1'] }]);
    const byNanny = (await (await call('GET', '/owner/search?q=NINA.sr1', SAM)).json()) as Json;
    expect(byNanny.families.map((x: Json) => x.id)).toEqual([f.fam]);
    expect(byNanny.people).toEqual([{ id: f.nan, name: 'Nina Nanny', email: '', kind: 'nanny' }]);
  });

  it('finds people by email and daycares by name, and treats % and _ literally', async () => {
    const f = await seedFamily('sr2');
    await seedRows(env, { org: [{ id: 'sr2_org', name: 'Sunny Sr2 Daycare', status: 'approved' }] });
    const body = (await (await call('GET', '/owner/search?q=pam.sr2@', BOSS)).json()) as Json;
    expect(body.people).toEqual([{ id: f.p2, name: 'Pam Two', email: 'pam.sr2@home.com', kind: 'parent' }]);
    const org = (await (await call('GET', '/owner/search?q=sunny%20sr2', BOSS)).json()) as Json;
    expect(org.daycares).toEqual([{ id: 'sr2_org', name: 'Sunny Sr2 Daycare', status: 'approved' }]);
    const wild = (await (await call('GET', '/owner/search?q=%25%25', BOSS)).json()) as Json;
    expect(wild).toEqual({ families: [], people: [], daycares: [] });
    const under = (await (await call('GET', '/owner/search?q=sr_2', BOSS)).json()) as Json;
    expect(under.people).toEqual([]);
  });

  it('refuses a search shorter than 2 characters', async () => {
    expect(await code(await call('GET', '/owner/search?q=a', BOSS))).toBe('INVALID');
    expect(await code(await call('GET', '/owner/search?q=%20a%20', BOSS))).toBe('INVALID');
    expect(await code(await call('GET', '/owner/search', BOSS))).toBe('INVALID');
  });
});

describe('family page', () => {
  it("only a staff account's approved avatar is marked as a possible demo avatar", async () => {
    const f = await seedFamily('fv9');
    const eligible = async () => ((await (await call('GET', `/owner/families/${f.fam}`, BOSS)).json()) as Json).avatars.map((a: Json) => a.demoEligible);
    expect(await eligible()).toEqual([false]); // a customer
    // The same account as support staff (any case of the address), and as an OWNER_EMAILS owner.
    await env.DB.prepare('UPDATE user SET email = ? WHERE id = ?').bind('Sam@X.com', f.p1).run();
    expect(await eligible()).toEqual([true]);
    await env.DB.prepare('UPDATE user SET email = ? WHERE id = ?').bind(BOSS, f.p1).run();
    expect(await eligible()).toEqual([true]);
    // Switched off, or not approved: no.
    await env.DB.prepare('UPDATE avatar SET disabled_at = 1 WHERE id = ?').bind('fv9_av').run();
    expect(await eligible()).toEqual([false]);
    await env.DB.prepare(`UPDATE avatar SET disabled_at = NULL, status = 'ready' WHERE id = ?`).bind('fv9_av').run();
    expect(await eligible()).toEqual([false]);
  });

  it('family view lists the nanny and the plan', async () => {
    const f = await seedFamily('fv1');
    await seedRows(env, {
      alert: [{ id: 'fv1_al', user_id: f.p1, kind: 'summary', title: 'Secret child title', created_at: NOW - 10 }],
      revenuecat_event: [{ event_id: 'fv1_ev', received_at: NOW, family_id: f.fam, type: 'INITIAL_PURCHASE', product_id: 'plan_month', event_at: NOW - 20, outcome: 'applied' }],
      audit_log: [{ id: 'fv1_au', at: NOW - 5, actor_email: BOSS, actor_role: 'owner', action: 'note.add', target_type: 'user', target_id: f.p1, reason: 'a prior look' }],
    });
    const res = await call('GET', `/owner/families/${f.fam}`, SAM);
    expect(res.status).toBe(200);
    const v = (await res.json()) as Json;
    expect(v.parents.map((p: Json) => p.email)).toEqual([f.email1, 'pam.fv1@home.com']);
    expect(v.nannies).toEqual([{ id: f.nan, name: 'Nina Nanny', username: 'Nina.fv1', suspendedAt: null, lastCallAt: NOW - 60_000, lastSignInAt: null }]);
    expect(v.children[0]).toMatchObject({ id: f.child, name: 'Zorbofv1', rules: { maxCallMin: 10 } });
    expect(v.avatars).toEqual([{ id: 'fv1_av', userId: f.p1, status: 'approved', kind: 'photo_stock', approvedAt: NOW - 500, napsterAgentId: 'agent_fv1', disabledAt: null, demoEligible: false }]);
    expect(v.plan.effectiveStatus).toBe('trial');
    expect(v.plan.usage).toMatchObject({ status: 'trial', includedSeconds: 1800 });
    expect(v.recentCalls.map((c: Json) => c.id)).toEqual(['fv1_s1']);
    expect(v.suspendedAt).toBeNull();
    expect(v.timeline.map((t: Json) => [t.source, t.kind])).toEqual([
      ['audit', 'note.add'],
      ['alert', 'summary'],
      ['billing', 'INITIAL_PURCHASE'],
    ]);
    expect(JSON.stringify(v.timeline)).not.toContain('Secret child title');
  });

  it('shows each child age in whole years and the nanny last sign-in', async () => {
    const f = await seedFamily('fv3');
    const d = new Date();
    const bday = `${d.getUTCFullYear() - 5}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    await env.DB.prepare('UPDATE child SET birthday = ? WHERE id = ?').bind(bday, f.child).run();
    await env.DB.prepare('UPDATE nanny_login SET last_sign_in_at = ? WHERE user_id = ?').bind(NOW - 99, f.nan).run();
    let v = (await (await call('GET', `/owner/families/${f.fam}`, SAM)).json()) as Json;
    expect(v.children[0].age).toBe(5);
    expect(v.nannies[0].lastSignInAt).toBe(NOW - 99);
    // The day before the fifth birthday is still 4.
    const next = new Date(Date.UTC(d.getUTCFullYear() - 5, d.getUTCMonth(), d.getUTCDate() + 1)).toISOString().slice(0, 10);
    await env.DB.prepare('UPDATE child SET birthday = ? WHERE id = ?').bind(next, f.child).run();
    v = (await (await call('GET', `/owner/families/${f.fam}`, SAM)).json()) as Json;
    expect(v.children[0].age).toBe(4);
    await env.DB.prepare('UPDATE child SET birthday = ? WHERE id = ?').bind('2020-13-45', f.child).run();
    v = (await (await call('GET', `/owner/families/${f.fam}`, SAM)).json()) as Json;
    expect(v.children[0].age).toBeNull();
    await env.DB.prepare('UPDATE child SET birthday = NULL WHERE id = ?').bind(f.child).run();
    v = (await (await call('GET', `/owner/families/${f.fam}`, SAM)).json()) as Json;
    expect(v.children[0].age).toBeNull();
  });

  it('a nanny with no call has lastCallAt null; an unknown family is 404', async () => {
    const f = await seedFamily('fv2');
    await env.DB.prepare('DELETE FROM comfort_session WHERE id = ?').bind('fv2_s1').run();
    const v = (await (await call('GET', `/owner/families/${f.fam}`, BOSS)).json()) as Json;
    expect(v.nannies[0].lastCallAt).toBeNull();
    expect((await call('GET', '/owner/families/nope', BOSS)).status).toBe(404);
  });
});

describe('family actions', () => {
  it('suspend needs the parent email and revokes sessions', async () => {
    const f = await seedFamily('fs1');
    clerk.revokeSessions.mockClear();
    expect(await code(await call('POST', `/owner/families/${f.fam}/suspend`, BOSS, { reason: 'Chargeback review', confirm: 'wrong@x.com' }))).toBe('CONFIRM_REQUIRED');
    expect(await code(await call('POST', `/owner/families/${f.fam}/suspend`, BOSS, { reason: 'Chargeback review' }))).toBe('CONFIRM_REQUIRED');
    expect(await code(await call('POST', `/owner/families/${f.fam}/suspend`, BOSS, { reason: 'abc', confirm: f.email1 }))).toBe('INVALID');
    expect((await q('SELECT suspended_at FROM family WHERE id = ?', f.fam))[0]).toEqual({ suspended_at: null });
    expect(clerk.revokeSessions).not.toHaveBeenCalled();

    // The earliest-joined parent's address, in any case, with stray spaces.
    const res = await call('POST', `/owner/families/${f.fam}/suspend`, BOSS, { reason: ' Chargeback review ', confirm: `  ${f.email1.toUpperCase()} ` });
    expect(res.status).toBe(200);
    expect(((await q<Json>('SELECT suspended_at FROM family WHERE id = ?', f.fam))[0] as Json).suspended_at).toBeGreaterThan(0);
    expect(clerk.revokeSessions.mock.calls.map((c) => c[0]).sort()).toEqual([f.nan, f.p1, f.p2].sort());
    const audit = await q<Json>(
      "SELECT action, target_type, target_id, reason, details_json, actor_email FROM audit_log WHERE action IN ('family.suspend', 'suspend.revoke') AND (target_id = ? OR target_id IN (?, ?, ?))",
      f.fam,
      f.p1,
      f.p2,
      f.nan,
    );
    const main = audit.find((a) => a.action === 'family.suspend')!;
    expect(main).toMatchObject({ target_type: 'family', target_id: f.fam, reason: 'Chargeback review', actor_email: BOSS });
    const revokes = audit.filter((a) => a.action === 'suspend.revoke');
    expect(revokes.map((a) => a.target_id).sort()).toEqual([f.nan, f.p1, f.p2].sort());
    for (const r of revokes) expect(JSON.parse(r.details_json)).toEqual({ ok: true });
    for (const a of audit) expect(a.details_json ?? '').not.toMatch(/@/);

    // Enforcement is the existing gate.
    const { isSuspended } = await import('../src/services/gates');
    expect(await isSuspended(env, f.p2)).toBe(true);
    expect(await isSuspended(env, f.nan)).toBe(true);

    expect((await call('POST', `/owner/families/${f.fam}/unsuspend`, BOSS, { reason: 'Resolved with parent' })).status).toBe(200);
    expect(await isSuspended(env, f.p2)).toBe(false);
  });

  it("suspending a family ends its live calls in the same action, each audited, and leaves other families' calls alone", async () => {
    const f = await seedFamily('fe1');
    const other = await seedFamily('fe2');
    const napster = { deleteConnection: vi.fn(async (_id: string) => undefined) };
    const app = createOwnerApp({ verify: async (t) => ({ email: t }), clerkAdmin: clerk, napster: napster as never });
    const live = (id: string, child: string | null, avatar: string, kind = 'child') => ({
      id, child_id: child, avatar_id: avatar, caregiver_user_id: 'teacher', started_at: NOW - 30_000, status: 'active', kind, napster_session_id: `nap_${id}`,
    });
    await seedRows(env, {
      comfort_session: [live('fe1_live', f.child, 'fe1_av'), live('fe1_test', null, 'fe1_av', 'test'), live('fe2_live', other.child, 'fe2_av')],
    });
    const res = await app.request(
      `/owner/families/${f.fam}/suspend`,
      { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': BOSS, 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'Safety concern', confirm: f.email1 }) },
      e,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, callsEnded: 2 });
    const rows = await q<Json>('SELECT id, status, ended_reason, ended_at IS NOT NULL AS ended FROM comfort_session WHERE id IN (?, ?, ?) ORDER BY id', 'fe1_live', 'fe1_test', 'fe2_live');
    expect(rows).toEqual([
      { id: 'fe1_live', status: 'closed', ended_reason: 'owner', ended: 1 },
      { id: 'fe1_test', status: 'closed', ended_reason: 'owner', ended: 1 },
      { id: 'fe2_live', status: 'active', ended_reason: null, ended: 0 },
    ]);
    expect(napster.deleteConnection.mock.calls.map((c) => c[0]).sort()).toEqual(['nap_fe1_live', 'nap_fe1_test']);
    const audits = await q<Json>("SELECT target_id, reason, actor_email FROM audit_log WHERE action = 'call.end' AND target_id IN (?, ?, ?) ORDER BY target_id", 'fe1_live', 'fe1_test', 'fe2_live');
    expect(audits).toEqual([
      { target_id: 'fe1_live', reason: 'Safety concern', actor_email: BOSS },
      { target_id: 'fe1_test', reason: 'Safety concern', actor_email: BOSS },
    ]);
  });

  it('a failed sign-out is recorded, not fatal', async () => {
    const f = await seedFamily('fs2');
    clerk.revokeSessions.mockImplementation(async (id: string) => {
      if (id === f.p1) throw new Error('clerk down');
    });
    try {
      const res = await call('POST', `/owner/families/${f.fam}/suspend`, BOSS, { reason: 'Chargeback review', confirm: f.email1 });
      expect(res.status).toBe(200);
      const rows = await q<Json>("SELECT target_id, details_json FROM audit_log WHERE action = 'suspend.revoke' AND target_id IN (?, ?, ?)", f.p1, f.p2, f.nan);
      const byId = Object.fromEntries(rows.map((r) => [r.target_id, JSON.parse(r.details_json)]));
      expect(byId).toEqual({ [f.p1]: { ok: false }, [f.p2]: { ok: true }, [f.nan]: { ok: true } });
    } finally {
      clerk.revokeSessions.mockImplementation(async () => {});
    }
  });

  it('support cannot suspend or change a family, but can look and sign a user out', async () => {
    const f = await seedFamily('fs3');
    const body = { reason: 'Looking into it', confirm: f.email1 };
    for (const [m, p, b] of [
      ['POST', `/owner/families/${f.fam}/suspend`, body],
      ['POST', `/owner/families/${f.fam}/unsuspend`, body],
      ['POST', `/owner/families/${f.fam}/calls-off`, { ...body, confirm: 'OFF' }],
      ['POST', `/owner/families/${f.fam}/calls-on`, body],
      ['PUT', `/owner/families/${f.fam}/daily-cap`, { ...body, minutes: 5 }],
      ['POST', `/owner/users/${f.p1}/suspend`, body],
      ['POST', `/owner/users/${f.p1}/unsuspend`, body],
    ] as const) {
      expect(await code(await call(m, p, SAM, b))).toBe('FORBIDDEN');
    }
    expect((await q<Json>('SELECT suspended_at FROM family WHERE id = ?', f.fam))[0]!.suspended_at).toBeNull();
    expect((await call('POST', `/owner/users/${f.p1}/sign-out`, SAM, { reason: 'Lost phone' })).status).toBe(200);
    expect((await call('GET', `/owner/families/${f.fam}`, SAM)).status).toBe(200);
  });

  it('calls-off needs OFF; calls-on clears it', async () => {
    const f = await seedFamily('fc1');
    expect(await code(await call('POST', `/owner/families/${f.fam}/calls-off`, BOSS, { reason: 'Odd usage', confirm: 'on' }))).toBe('CONFIRM_REQUIRED');
    expect((await call('POST', `/owner/families/${f.fam}/calls-off`, BOSS, { reason: 'Odd usage', confirm: ' off ' })).status).toBe(200);
    const v = (await (await call('GET', `/owner/families/${f.fam}`, BOSS)).json()) as Json;
    expect(v.callsPausedAt).toBeGreaterThan(0);
    expect((await call('POST', `/owner/families/${f.fam}/calls-on`, BOSS, { reason: 'All fine now' })).status).toBe(200);
    expect(((await (await call('GET', `/owner/families/${f.fam}`, BOSS)).json()) as Json).callsPausedAt).toBeNull();
    const actions = (await q<Json>("SELECT action FROM audit_log WHERE target_id = ? ORDER BY at, rowid", f.fam)).map((a) => a.action);
    expect(actions).toEqual(['family.calls_off', 'family.calls_on']);
  });

  it('daily-cap null clears the override', async () => {
    const f = await seedFamily('fd1');
    const put = (b: unknown) => call('PUT', `/owner/families/${f.fam}/daily-cap`, BOSS, b);
    expect((await put({ minutes: 20, reason: 'Heavy use' })).status).toBe(200);
    expect((await q<Json>('SELECT daily_minutes_cap FROM family WHERE id = ?', f.fam))[0]).toEqual({ daily_minutes_cap: 20 });
    expect((await put({ minutes: null, reason: 'Back to normal' })).status).toBe(200);
    expect((await q<Json>('SELECT daily_minutes_cap FROM family WHERE id = ?', f.fam))[0]).toEqual({ daily_minutes_cap: null });
    for (const minutes of [0, -1, 1.5, 'x', 5000]) expect(await code(await put({ minutes, reason: 'Heavy use' }))).toBe('INVALID');
    const rows = await q<Json>("SELECT details_json FROM audit_log WHERE action = 'family.daily_cap' AND target_id = ? ORDER BY rowid", f.fam);
    expect(rows.map((r) => JSON.parse(r.details_json))).toEqual([{ minutes: 20 }, { minutes: null }]);
  });
});

describe('user actions', () => {
  it('suspends and unsuspends one user with their own email, and signs them out', async () => {
    const f = await seedFamily('us1');
    clerk.revokeSessions.mockClear();
    expect(await code(await call('POST', `/owner/users/${f.p2}/suspend`, BOSS, { reason: 'Abusive chat', confirm: f.email1 }))).toBe('CONFIRM_REQUIRED');
    expect((await call('POST', `/owner/users/${f.p2}/suspend`, BOSS, { reason: 'Abusive chat', confirm: 'PAM.us1@home.com' })).status).toBe(200);
    expect((await q<Json>('SELECT suspended_at, suspended_reason FROM user WHERE id = ?', f.p2))[0]).toMatchObject({ suspended_reason: 'Abusive chat' });
    expect(clerk.revokeSessions.mock.calls.map((c) => c[0])).toEqual([f.p2]);
    expect((await q<Json>('SELECT suspended_at FROM user WHERE id = ?', f.p1))[0]!.suspended_at).toBeNull();
    expect((await call('POST', `/owner/users/${f.p2}/unsuspend`, BOSS, { reason: 'Appeal accepted' })).status).toBe(200);
    expect((await q<Json>('SELECT suspended_at, suspended_reason FROM user WHERE id = ?', f.p2))[0]).toEqual({ suspended_at: null, suspended_reason: null });
    expect((await call('POST', '/owner/users/nobody/suspend', BOSS, { reason: 'Abusive chat', confirm: 'x@y.com' })).status).toBe(404);
  });

  it('a nanny has no email, so her username is the confirmation', async () => {
    const f = await seedFamily('us2');
    expect(await code(await call('POST', `/owner/users/${f.nan}/suspend`, BOSS, { reason: 'Shared login', confirm: '' }))).toBe('CONFIRM_REQUIRED');
    expect((await call('POST', `/owner/users/${f.nan}/suspend`, BOSS, { reason: 'Shared login', confirm: 'NINA.us2' })).status).toBe(200);
  });

  it('sign-out revokes the user sessions and records it; a Clerk failure is an error that is still recorded', async () => {
    const f = await seedFamily('us3');
    clerk.revokeSessions.mockClear();
    expect((await call('POST', `/owner/users/${f.p1}/sign-out`, BOSS, { reason: 'Lost phone' })).status).toBe(200);
    expect(clerk.revokeSessions).toHaveBeenCalledWith(f.p1);
    clerk.revokeSessions.mockRejectedValueOnce(new Error('down'));
    expect((await call('POST', `/owner/users/${f.p1}/sign-out`, BOSS, { reason: 'Lost phone again' })).status).toBe(502);
    const rows = await q<Json>("SELECT details_json FROM audit_log WHERE action = 'user.sign_out' AND target_id = ? ORDER BY rowid", f.p1);
    expect(rows.map((r) => JSON.parse(r.details_json))).toEqual([{ ok: true }, { ok: false }]);
  });
});

describe('nanny reset', () => {
  it('reset-password returns a 12-char password and the old nanny token is refused', async () => {
    const f = await seedFamily('nr1');
    const parentApp = makeApp({ clerkAdmin: clerk });
    const kids = (iat?: number) => parentApp.request('/api/caregiver/children', { headers: authAs(f.nan, iat) });
    const before = Math.floor(Date.now() / 1000) - 5;
    expect((await kids(before)).status).toBe(200);

    clerk.revokeSessions.mockClear();
    const res = await call('POST', `/owner/nannies/${f.nan}/reset-password`, SAM, { reason: 'Parent locked out' });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { password, signedOut } = (await res.json()) as { password: string; signedOut: boolean };
    expect(signedOut).toBe(true);
    expect(password).toMatch(/^[A-HJ-NP-Za-km-z2-9]{12}$/);
    expect(clerk.revokeSessions).toHaveBeenCalledWith(f.nan);

    const [row] = await q<Json>('SELECT password_hash, password_changed_at FROM nanny_login WHERE user_id = ?', f.nan);
    expect(await verifyPassword(password, row!.password_hash)).toBe(true);
    expect(await verifyPassword('old-password', row!.password_hash)).toBe(false);
    expect((await kids(before)).status).toBe(401);
    expect((await kids(Math.ceil(row!.password_changed_at / 1000) + 1)).status).toBe(200);

    const audit = await q<Json>("SELECT reason, details_json FROM audit_log WHERE action = 'nanny.reset_password' AND target_id = ?", f.nan);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(password);

    const again = ((await (await call('POST', `/owner/nannies/${f.nan}/reset-password`, SAM, { reason: 'Parent locked out' })).json()) as Json).password;
    expect(again).not.toBe(password);
  });

  it('an unknown or removed nanny is 404 and writes nothing', async () => {
    const f = await seedFamily('nr2');
    expect((await call('POST', '/owner/nannies/nobody/reset-password', BOSS, { reason: 'Parent locked out' })).status).toBe(404);
    await env.DB.prepare("UPDATE nanny_login SET password_hash = '!removed' WHERE user_id = ?").bind(f.nan).run();
    expect((await call('POST', `/owner/nannies/${f.nan}/reset-password`, BOSS, { reason: 'Parent locked out' })).status).toBe(404);
    expect(await q("SELECT 1 FROM audit_log WHERE action = 'nanny.reset_password' AND target_id = ?", f.nan)).toHaveLength(0);
  });

  it('when Clerk cannot sign her out, the new password is still returned and the failure is recorded', async () => {
    const f = await seedFamily('nr3');
    clerk.revokeSessions.mockRejectedValueOnce(new Error('clerk down'));
    const res = await call('POST', `/owner/nannies/${f.nan}/reset-password`, BOSS, { reason: 'Parent locked out' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { password: string; signedOut: boolean };
    expect(body.signedOut).toBe(false);
    expect(body.password).toMatch(/^[A-HJ-NP-Za-km-z2-9]{12}$/);

    const parentApp = makeApp({ clerkAdmin: clerk, signInToken: async (_e, id) => `ticket:${id}` });
    const signIn = await parentApp.request('/api/nanny/sign-in', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.9.9.9' },
      body: JSON.stringify({ username: 'nina.nr3', password: body.password }),
    });
    expect(signIn.status).toBe(200);

    const rows = await q<Json>("SELECT action, details_json FROM audit_log WHERE target_id = ? AND action LIKE 'nanny.reset_password%' ORDER BY rowid", f.nan);
    expect(rows.map((r) => [r.action, r.details_json && JSON.parse(r.details_json)])).toEqual([
      ['nanny.reset_password', null],
      ['nanny.reset_password.revoke', { ok: false }],
    ]);
    expect(await q("SELECT 1 FROM ops_event WHERE source = 'clerk' AND kind = 'revokeSessions_failed'")).not.toHaveLength(0);
  });

  it('a nanny removed between the check and the update is NOT_FOUND and leaves no audit row', async () => {
    const f = await seedFamily('nr4');
    await env.DB.prepare("UPDATE nanny_login SET password_hash = '!removed' WHERE user_id = ?").bind(f.nan).run();
    const stale = {
      DB: new Proxy(env.DB, {
        get(t, k) {
          if (k === 'prepare') {
            return (sql: string) =>
              sql.startsWith('SELECT family_id') ? { bind: () => ({ first: async () => ({ family_id: f.fam }) }) } : t.prepare(sql);
          }
          const v = (t as any)[k];
          return typeof v === 'function' ? v.bind(t) : v;
        },
      }),
    };
    await expect(ownerResetNannyPassword(stale as never, clerk, { email: BOSS, role: 'owner' }, f.nan, 'abcdefgh2345', 'Parent locked out')).rejects.toMatchObject({ status: 404 });
    expect(await q("SELECT 1 FROM audit_log WHERE action LIKE 'nanny.reset_password%' AND target_id = ?", f.nan)).toHaveLength(0);
  });
});
