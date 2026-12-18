import { Hono } from 'hono';
import {
  ConfirmedReasonBody,
  DailyCapBody,
  ReasonBody,
  type FamilyTimelineItem,
  type FamilyView,
  type OwnerSearchResult,
} from '@everthere/shared';
import type { Env } from '../../env';
import { apiError, readJson } from '../../http';
import { clerkAdmin as defaultClerkAdmin, type ClerkAdmin } from '../../auth/clerkAdmin';
import { effectiveStatus, loadSubscription, usageView } from '../../services/billing';
import { ownerResetNannyPassword, REMOVED_HASH } from '../../services/nannies';
import { loadRules } from '../../services/rules';
import { auditedBatch, auditStmt, type Staff } from '../audit';
import { requireConfirm } from '../confirm';
import { recordOps } from '../../services/ops';
import { endLiveCall, LIVE_SESSION_SQL, type SessionNapster } from '../../services/sessions';
import { napster as makeNapster } from '../../napster/client';
import { requireRole, type OwnerAppEnv } from '../roles';
import { isStaffUser } from '../staff';

const SEARCH_LIMIT = 20;
const RECENT_CALLS = 20;
const FLAGS = 50;
const TIMELINE = 100;

/** No 0/O, 1/l/I: easy to read out over the phone. */
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const PASSWORD_LENGTH = 12;

/** Uniform random password: bytes at or above the largest multiple of the alphabet size are thrown away. */
function generatePassword(): string {
  const limit = 256 - (256 % PASSWORD_ALPHABET.length);
  let out = '';
  while (out.length < PASSWORD_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(PASSWORD_LENGTH * 2))) {
      if (b < limit && out.length < PASSWORD_LENGTH) out += PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length];
    }
  }
  return out;
}

/** `%` and `_` in what the staff member typed match themselves, not "anything". */
const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/** Whole years old on `now` from a YYYY-MM-DD birthday; null when there is none, it is unreadable or in the future. */
export function ageInYears(birthday: string | null, now: number): number | null {
  const m = birthday ? /^(\d{4})-(\d{2})-(\d{2})/.exec(birthday) : null;
  if (!m) return null;
  const t = new Date(now);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  let age = t.getUTCFullYear() - y;
  if (t.getUTCMonth() + 1 < mo || (t.getUTCMonth() + 1 === mo && t.getUTCDate() < d)) age -= 1;
  return age >= 0 ? age : null;
}

const notFound = () => apiError('NOT_FOUND', 'Not found');

type D = { env: { DB: D1Database } };

async function requireFamily(c: D, id: string): Promise<{ created_at: number; suspended_at: number | null; calls_paused_at: number | null; daily_minutes_cap: number | null }> {
  const row = await c.env.DB
    .prepare('SELECT created_at, suspended_at, calls_paused_at, daily_minutes_cap FROM family WHERE id = ?')
    .bind(id)
    .first<{ created_at: number; suspended_at: number | null; calls_paused_at: number | null; daily_minutes_cap: number | null }>();
  if (!row) throw notFound();
  return row;
}

/** The family's parent emails come in the order they joined (account creation, then id). */
const PARENTS_SQL = `SELECT u.id, u.name, u.email, u.suspended_at FROM family_member fm JOIN user u ON u.id = fm.user_id
  WHERE fm.family_id = ? ORDER BY u.created_at, u.id`;

/** What staff type to confirm an action on a whole family: the first parent's email. */
export async function familyConfirmEmail(env: Pick<Env, 'DB'>, familyId: string): Promise<string> {
  const first = await env.DB.prepare(PARENTS_SQL + ' LIMIT 1').bind(familyId).first<{ email: string }>();
  if (!first?.email.trim()) throw apiError('INVALID', 'This family has no parent email to confirm with');
  return first.email;
}

/** Parents and live nannies: everyone whose sign-in a family suspension ends. */
async function familyUserIds(env: Pick<Env, 'DB'>, familyId: string): Promise<string[]> {
  const { results } = await env.DB
    .prepare(
      `SELECT user_id FROM family_member WHERE family_id = ?1
       UNION SELECT user_id FROM nanny_login WHERE family_id = ?1 AND password_hash <> ?2`,
    )
    .bind(familyId, REMOVED_HASH)
    .all<{ user_id: string }>();
  return results.map((r) => r.user_id);
}

async function search(env: Pick<Env, 'DB'>, q: string): Promise<OwnerSearchResult> {
  const like = likePattern(q);
  const L = SEARCH_LIMIT;
  const live = `password_hash <> '${REMOVED_HASH}'`;
  const [fams, people, orgs] = await Promise.all([
    env.DB
      .prepare(
        `SELECT id FROM (
           SELECT f.id FROM family f WHERE f.id LIKE ?1 ESCAPE '\\'
           UNION SELECT fm.family_id FROM family_member fm JOIN user u ON u.id = fm.user_id WHERE u.email LIKE ?1 ESCAPE '\\'
           UNION SELECT family_id FROM child WHERE name LIKE ?1 ESCAPE '\\'
           UNION SELECT family_id FROM nanny_login WHERE username_lc LIKE ?1 ESCAPE '\\' AND ${live}
         ) ORDER BY id LIMIT ?2`,
      )
      .bind(like, L)
      .all<{ id: string }>(),
    env.DB
      .prepare(
        `SELECT u.id, u.name, u.email,
           CASE WHEN nl.user_id IS NOT NULL THEN 'nanny'
                WHEN EXISTS (SELECT 1 FROM org_member om WHERE om.user_id = u.id) THEN 'teacher'
                ELSE 'parent' END AS kind
         FROM user u LEFT JOIN nanny_login nl ON nl.user_id = u.id AND nl.${live}
         WHERE (u.email <> '' AND u.email LIKE ?1 ESCAPE '\\') OR u.id = ?3 OR (nl.user_id IS NOT NULL AND nl.username_lc LIKE ?1 ESCAPE '\\')
         ORDER BY u.created_at, u.id LIMIT ?2`,
      )
      .bind(like, L, q)
      .all<{ id: string; name: string; email: string; kind: 'parent' | 'nanny' | 'teacher' }>(),
    env.DB
      .prepare(`SELECT id, name, status FROM org WHERE name LIKE ?1 ESCAPE '\\' OR id = ?3 ORDER BY name, id LIMIT ?2`)
      .bind(like, L, q)
      .all<{ id: string; name: string; status: string }>(),
  ]);

  const ids = JSON.stringify(fams.results.map((f) => f.id));
  const [emails, kids] = await Promise.all([
    env.DB
      .prepare(
        `SELECT fm.family_id, u.email FROM family_member fm JOIN user u ON u.id = fm.user_id
         WHERE fm.family_id IN (SELECT value FROM json_each(?)) AND u.email <> '' ORDER BY u.created_at, u.id`,
      )
      .bind(ids)
      .all<{ family_id: string; email: string }>(),
    env.DB
      .prepare('SELECT family_id, name FROM child WHERE family_id IN (SELECT value FROM json_each(?)) ORDER BY name, id')
      .bind(ids)
      .all<{ family_id: string; name: string }>(),
  ]);
  return {
    families: fams.results.map((f) => ({
      id: f.id,
      parentEmails: emails.results.filter((r) => r.family_id === f.id).map((r) => r.email),
      childNames: kids.results.filter((r) => r.family_id === f.id).map((r) => r.name),
    })),
    people: people.results,
    daycares: orgs.results,
  };
}

async function familyView(env: Pick<Env, 'DB' | 'OWNER_EMAILS'>, id: string, fam: Awaited<ReturnType<typeof requireFamily>>, now: number): Promise<FamilyView> {
  const P = <T>(sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b).all<T>().then((r) => r.results);
  const users = `SELECT user_id FROM family_member WHERE family_id = ?1 UNION SELECT user_id FROM nanny_login WHERE family_id = ?1`;
  const [parents, nannies, daycares, children, avatars, recentCalls, flags, alerts, billing, audit, sub, usage] = await Promise.all([
    P<{ id: string; name: string; email: string; suspended_at: number | null }>(PARENTS_SQL, id),
    P<{ id: string; name: string; username: string; suspended_at: number | null; last_call_at: number | null; last_sign_in_at: number | null }>(
      `SELECT n.user_id AS id, u.name, n.username, u.suspended_at, n.last_sign_in_at,
         (SELECT MAX(s.started_at) FROM comfort_session s WHERE s.caregiver_user_id = n.user_id) AS last_call_at
       FROM nanny_login n JOIN user u ON u.id = n.user_id WHERE n.family_id = ? AND n.password_hash <> ? ORDER BY n.created_at, n.user_id`,
      id,
      REMOVED_HASH,
    ),
    P<{ id: string; name: string; status: string }>(
      `SELECT DISTINCT o.id, o.name, o.status FROM connection cn JOIN child c ON c.id = cn.child_id JOIN org o ON o.id = cn.org_id
       WHERE c.family_id = ? AND cn.kind = 'daycare' ORDER BY o.name, o.id`,
      id,
    ),
    P<{ id: string; name: string; birthday: string | null }>('SELECT id, name, birthday FROM child WHERE family_id = ? ORDER BY name, id', id),
    P<{ id: string; user_id: string; status: string; kind: string; approved_at: number | null; napster_agent_id: string | null; disabled_at: number | null }>(
      `SELECT a.id, a.user_id, a.status, a.kind, a.approved_at, a.napster_agent_id, a.disabled_at FROM avatar a
       WHERE a.user_id IN (SELECT user_id FROM family_member WHERE family_id = ?) ORDER BY a.created_at, a.id`,
      id,
    ),
    P<{ id: string; child_id: string | null; caregiver_user_id: string; kind: string; status: string; started_at: number; ended_at: number | null; duration_s: number | null; ended_reason: string | null }>(
      `SELECT s.id, s.child_id, s.caregiver_user_id, s.kind, s.status, s.started_at, s.ended_at, s.duration_s, s.ended_reason
       FROM comfort_session s JOIN child c ON c.id = s.child_id WHERE c.family_id = ? ORDER BY s.started_at DESC, s.id LIMIT ?`,
      id,
      RECENT_CALLS,
    ),
    P<{ id: string; session_id: string; category: string; severity: string; created_at: number; acknowledged_at: number | null }>(
      `SELECT sf.id, sf.session_id, sf.category, sf.severity, sf.created_at, sf.acknowledged_at FROM session_flag sf
       JOIN comfort_session s ON s.id = sf.session_id JOIN child c ON c.id = s.child_id
       WHERE c.family_id = ? ORDER BY sf.created_at DESC, sf.id LIMIT ?`,
      id,
      FLAGS,
    ),
    P<{ at: number; kind: string }>(`SELECT created_at AS at, kind FROM alert WHERE user_id IN (${users}) ORDER BY created_at DESC LIMIT ${TIMELINE}`, id),
    P<{ at: number; kind: string; detail: string | null }>(
      `SELECT COALESCE(event_at, received_at) AS at, COALESCE(type, 'unknown') AS kind, product_id AS detail FROM revenuecat_event
       WHERE family_id = ? ORDER BY at DESC LIMIT ${TIMELINE}`,
      id,
    ),
    P<{ at: number; kind: string; detail: string | null }>(
      `SELECT at, action AS kind, reason AS detail FROM audit_log WHERE target_id = ?1 OR target_id IN (${users}) ORDER BY at DESC LIMIT ${TIMELINE}`,
      id,
    ),
    loadSubscription(env, id),
    usageView(env, id, now),
  ]);

  const rules = await Promise.all(children.map((c) => loadRules(env, c.id)));
  // "Use as a demo avatar" is offered only for avatars a staff account made (the server refuses any other).
  const avatarUsers = [...new Set(avatars.map((a) => a.user_id))];
  const staffFlags = await Promise.all(avatarUsers.map((u) => isStaffUser(env, u)));
  const staffUsers = new Set(avatarUsers.filter((_, i) => staffFlags[i]));
  const timeline: FamilyTimelineItem[] = [
    ...alerts.map((a): FamilyTimelineItem => ({ at: a.at, source: 'alert', kind: a.kind, detail: null })),
    ...billing.map((b): FamilyTimelineItem => ({ at: b.at, source: 'billing', kind: b.kind, detail: b.detail })),
    ...audit.map((a): FamilyTimelineItem => ({ at: a.at, source: 'audit', kind: a.kind, detail: a.detail })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, TIMELINE);

  return {
    id,
    createdAt: fam.created_at,
    suspendedAt: fam.suspended_at,
    callsPausedAt: fam.calls_paused_at,
    dailyMinutesCap: fam.daily_minutes_cap,
    parents: parents.map((p) => ({ id: p.id, name: p.name, email: p.email, suspendedAt: p.suspended_at })),
    nannies: nannies.map((n) => ({ id: n.id, name: n.name, username: n.username, suspendedAt: n.suspended_at, lastCallAt: n.last_call_at, lastSignInAt: n.last_sign_in_at })),
    daycares,
    children: children.map((c, i) => ({ id: c.id, name: c.name, age: ageInYears(c.birthday, now), rules: rules[i]! })),
    avatars: avatars.map((a) => ({
      id: a.id,
      userId: a.user_id,
      status: a.status,
      kind: a.kind,
      approvedAt: a.approved_at,
      napsterAgentId: a.napster_agent_id,
      disabledAt: a.disabled_at,
      demoEligible: a.status === 'approved' && a.napster_agent_id !== null && a.disabled_at === null && staffUsers.has(a.user_id),
    })),
    plan: { usage, effectiveStatus: effectiveStatus(sub, now) },
    recentCalls: recentCalls.map((s) => ({
      id: s.id,
      childId: s.child_id,
      caregiverUserId: s.caregiver_user_id,
      kind: s.kind,
      status: s.status,
      startedAt: s.started_at,
      endedAt: s.ended_at,
      durationS: s.duration_s,
      endedReason: s.ended_reason,
    })),
    flags: flags.map((f) => ({
      id: f.id,
      sessionId: f.session_id,
      category: f.category,
      severity: f.severity,
      createdAt: f.created_at,
      acknowledgedAt: f.acknowledged_at,
    })),
    timeline,
  };
}

/**
 * Signs these users out of every device, after the suspension itself is saved. A Clerk failure never fails the request:
 * each user gets a `suspend.revoke` audit row saying whether it worked, so staff can sign them out again by hand.
 */
async function revokeAfterSuspend(env: Env, admin: ClerkAdmin, staff: Staff, userIds: string[], reason: string): Promise<void> {
  if (userIds.length === 0) return;
  const oks = await Promise.all(
    userIds.map((id) =>
      admin.revokeSessions(id).then(
        () => true,
        (e) => {
          console.error(`suspend: revoking sessions failed for ${id}`, e);
          return false;
        },
      ),
    ),
  );
  try {
    if (oks.includes(false)) await recordOps(env, { source: 'clerk', kind: 'revokeSessions_failed' });
    const now = Date.now();
    await env.DB.batch(
      userIds.map((id, i) => auditStmt(env, staff, { action: 'suspend.revoke', targetType: 'user', targetId: id, reason, details: { ok: oks[i]! } }, now)),
    );
  } catch (e) {
    // The suspension is already saved; never turn that into an error.
    console.error('suspend: could not record the sign-out results', e);
  }
}

/**
 * Ends the family's live calls (its children's calls and test calls on its parents' avatars) with the same machinery
 * as the Safety page's "End call": one audited batch per call. Never throws; returns how many it ended.
 */
async function endFamilyCalls(env: Env, staff: Staff, n: SessionNapster, familyId: string, reason: string): Promise<number> {
  const { results } = await env.DB
    .prepare(
      `SELECT id FROM comfort_session WHERE ${LIVE_SESSION_SQL}
         AND (child_id IN (SELECT id FROM child WHERE family_id = ?1)
              OR (child_id IS NULL AND avatar_id IN (SELECT a.id FROM avatar a JOIN family_member fm ON fm.user_id = a.user_id WHERE fm.family_id = ?1)))
       ORDER BY started_at`,
    )
    .bind(familyId)
    .all<{ id: string }>();
  let ended = 0;
  for (const s of results) {
    const now = Date.now();
    const audit = auditStmt(env, staff, { action: 'call.end', targetType: 'session', targetId: s.id, reason, details: { familySuspended: true } }, now);
    try {
      if (await endLiveCall(env, n, s.id, now, [audit])) ended++;
    } catch (e) {
      console.error('suspend: could not end a call', s.id, e);
    }
  }
  return ended;
}

export function familyRoutes(opts: { clerkAdmin?: ClerkAdmin; napster?: SessionNapster } = {}) {
  const r = new Hono<OwnerAppEnv>();
  const admin = (env: Env): ClerkAdmin => opts.clerkAdmin ?? defaultClerkAdmin(env);
  const napster = (env: Env): SessionNapster => opts.napster ?? makeNapster(env.NAPSTER_API_KEY);
  const both = requireRole('owner', 'support');
  const ownerOnly = requireRole('owner');

  r.get('/owner/search', both, async (c) => {
    const q = (c.req.query('q') ?? '').trim();
    if (q.length < 2) throw apiError('INVALID', 'Type at least 2 characters to search');
    return c.json(await search(c.env, q.slice(0, 100)));
  });

  r.get('/owner/families/:id', both, async (c) => {
    const id = c.req.param('id');
    return c.json(await familyView(c.env, id, await requireFamily(c, id), Date.now()));
  });

  r.post('/owner/families/:id/suspend', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ConfirmedReasonBody.parse(await readJson(c));
    await requireFamily(c, id);
    requireConfirm(body.confirm, await familyConfirmEmail(c.env, id));
    const now = Date.now();
    const users = await familyUserIds(c.env, id);
    await auditedBatch(
      c.env,
      c.get('staff'),
      { action: 'family.suspend', targetType: 'family', targetId: id, reason: body.reason, details: { users: users.length } },
      [c.env.DB.prepare('UPDATE family SET suspended_at = ? WHERE id = ?').bind(now, id)],
      now,
    );
    // The reason to suspend is usually urgent: a call already running ends now instead of running to its limit.
    const callsEnded = await endFamilyCalls(c.env, c.get('staff'), napster(c.env), id, body.reason);
    await revokeAfterSuspend(c.env, admin(c.env), c.get('staff'), users, body.reason);
    return c.json({ ok: true, callsEnded });
  });

  r.post('/owner/families/:id/unsuspend', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ReasonBody.parse(await readJson(c));
    await requireFamily(c, id);
    await auditedBatch(c.env, c.get('staff'), { action: 'family.unsuspend', targetType: 'family', targetId: id, reason: body.reason }, [
      c.env.DB.prepare('UPDATE family SET suspended_at = NULL WHERE id = ?').bind(id),
    ]);
    return c.json({ ok: true });
  });

  r.post('/owner/families/:id/calls-off', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ConfirmedReasonBody.parse(await readJson(c));
    await requireFamily(c, id);
    requireConfirm(body.confirm, 'OFF');
    const now = Date.now();
    await auditedBatch(
      c.env,
      c.get('staff'),
      { action: 'family.calls_off', targetType: 'family', targetId: id, reason: body.reason },
      [c.env.DB.prepare('UPDATE family SET calls_paused_at = ? WHERE id = ?').bind(now, id)],
      now,
    );
    return c.json({ ok: true });
  });

  r.post('/owner/families/:id/calls-on', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ReasonBody.parse(await readJson(c));
    await requireFamily(c, id);
    await auditedBatch(c.env, c.get('staff'), { action: 'family.calls_on', targetType: 'family', targetId: id, reason: body.reason }, [
      c.env.DB.prepare('UPDATE family SET calls_paused_at = NULL WHERE id = ?').bind(id),
    ]);
    return c.json({ ok: true });
  });

  r.put('/owner/families/:id/daily-cap', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = DailyCapBody.parse(await readJson(c));
    await requireFamily(c, id);
    await auditedBatch(
      c.env,
      c.get('staff'),
      { action: 'family.daily_cap', targetType: 'family', targetId: id, reason: body.reason, details: { minutes: body.minutes } },
      [c.env.DB.prepare('UPDATE family SET daily_minutes_cap = ? WHERE id = ?').bind(body.minutes, id)],
    );
    return c.json({ ok: true, minutes: body.minutes });
  });

  /** The user, and what they must type to suspend them: their email, or a nanny's username (she has no email). */
  const userFor = async (c: D, id: string): Promise<{ confirmWith: string }> => {
    const u = await c.env.DB
      .prepare(`SELECT u.email, nl.username FROM user u LEFT JOIN nanny_login nl ON nl.user_id = u.id WHERE u.id = ?`)
      .bind(id)
      .first<{ email: string; username: string | null }>();
    if (!u) throw notFound();
    const confirmWith = u.email.trim() || u.username?.trim() || '';
    if (!confirmWith) throw apiError('INVALID', 'This account has no email or username to confirm with');
    return { confirmWith };
  };

  r.post('/owner/users/:id/suspend', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ConfirmedReasonBody.parse(await readJson(c));
    const { confirmWith } = await userFor(c, id);
    requireConfirm(body.confirm, confirmWith);
    const now = Date.now();
    await auditedBatch(
      c.env,
      c.get('staff'),
      { action: 'user.suspend', targetType: 'user', targetId: id, reason: body.reason },
      [c.env.DB.prepare('UPDATE user SET suspended_at = ?, suspended_reason = ? WHERE id = ?').bind(now, body.reason, id)],
      now,
    );
    await revokeAfterSuspend(c.env, admin(c.env), c.get('staff'), [id], body.reason);
    return c.json({ ok: true });
  });

  r.post('/owner/users/:id/unsuspend', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ReasonBody.parse(await readJson(c));
    await userFor(c, id);
    await auditedBatch(c.env, c.get('staff'), { action: 'user.unsuspend', targetType: 'user', targetId: id, reason: body.reason }, [
      c.env.DB.prepare('UPDATE user SET suspended_at = NULL, suspended_reason = NULL WHERE id = ?').bind(id),
    ]);
    return c.json({ ok: true });
  });

  r.post('/owner/users/:id/sign-out', both, async (c) => {
    const id = c.req.param('id');
    const body = ReasonBody.parse(await readJson(c));
    if (!(await c.env.DB.prepare('SELECT 1 FROM user WHERE id = ?').bind(id).first())) throw notFound();
    let ok = true;
    try {
      await admin(c.env).revokeSessions(id);
    } catch (e) {
      console.error(`owner sign-out: revoking sessions failed for ${id}`, e);
      ok = false;
    }
    // Recorded either way: staff acted, and the audit trail says whether it worked.
    await auditedBatch(c.env, c.get('staff'), { action: 'user.sign_out', targetType: 'user', targetId: id, reason: body.reason, details: { ok } }, []);
    if (!ok) throw apiError('INTERNAL', "Couldn't sign them out right now. Please try again.");
    return c.json({ ok: true });
  });

  r.post('/owner/nannies/:id/reset-password', both, async (c) => {
    const id = c.req.param('id');
    const body = ReasonBody.parse(await readJson(c));
    const password = generatePassword();
    const { signedOut } = await ownerResetNannyPassword(c.env, admin(c.env), c.get('staff'), id, password, body.reason);
    // Shown once; never stored in clear, logged or audited.
    c.header('Cache-Control', 'no-store');
    return c.json({ password, signedOut });
  });

  return r;
}
