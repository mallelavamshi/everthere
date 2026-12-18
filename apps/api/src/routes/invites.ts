import { Hono } from 'hono';
import { DirectorAcceptBody, InviteCodeBody, InviteCreateBody, InviteRedeemBody } from '@everthere/shared';
import type { AppEnv, Env } from '../env';
import { clerkVerifiedEmail, type VerifiedEmailFetcher } from '../auth/clerkAdmin';
import { acceptDirectorInvite } from '../services/daycares';
import { apiError } from '../http';
import { forbidNanny, isParentOf } from '../auth/access';
import { assertPinFormat, hashPin } from '../auth/acting';
import { createInvite, loadLiveInvite, newId, normalizeCode, peekInvite } from '../lib/invites';
import { hitRateLimit } from '../services/demo';

export const inviteRoutes = new Hono<AppEnv>();

/** Parents per family; a co_parent invite is refused once a family has this many. */
const MAX_PARENTS = 2;

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw apiError('INVALID', 'Invalid JSON body');
  }
}

// Parent-only creation of co_parent / home_caregiver invites. Staff and enrollment invites are admin-created (Task 10).
inviteRoutes.post('/invites', forbidNanny, async (c) => {
  const userId = c.var.userId;
  const body = InviteCreateBody.parse(await readJson(c));

  const member = await c.env.DB
    .prepare('SELECT 1 FROM family_member WHERE family_id = ? AND user_id = ?')
    .bind(body.familyId, userId)
    .first();
  if (!member) throw apiError('FORBIDDEN', 'Not a parent in this family');

  if (body.type === 'co_parent') {
    return c.json(await createInvite(c.env, { type: 'co_parent', payload: { familyId: body.familyId }, createdBy: userId }));
  }

  const childIds = [...new Set(body.childIds)];
  for (const childId of childIds) {
    const ch = await c.env.DB.prepare('SELECT family_id FROM child WHERE id = ?').bind(childId).first<{ family_id: string }>();
    if (!ch || ch.family_id !== body.familyId || !(await isParentOf(c.env, userId, childId))) {
      throw apiError('FORBIDDEN', 'Not a parent of this child');
    }
  }
  return c.json(
    await createInvite(c.env, { type: 'home_caregiver', payload: { familyId: body.familyId, childIds }, createdBy: userId }),
  );
});

/** Peek and redeem share one budget per signed-in user, so invite codes can't be guessed by brute force. */
export const INVITE_TRY_LIMIT = 10;
export const INVITE_TRY_WINDOW_MS = 60_000;

export async function limitInviteTries(env: Env, userId: string): Promise<void> {
  if (!(await hitRateLimit(env, `invite-try:${userId}`, INVITE_TRY_LIMIT, INVITE_TRY_WINDOW_MS))) {
    throw apiError('RATE_LIMITED', 'Too many tries. Please wait a minute and try again.');
  }
}

/**
 * A daycare director accepts the invite we emailed: their verified email must be the invited one, then they become an
 * admin of the daycare. Shares the invite-try budget so a token can't be guessed by brute force.
 */
export function directorInviteRoutes(opts: { fetchVerifiedEmail?: VerifiedEmailFetcher } = {}) {
  const r = new Hono<AppEnv>();
  r.post('/invites/director/accept', forbidNanny, async (c) => {
    const userId = c.var.userId;
    await limitInviteTries(c.env, userId);
    const { token } = DirectorAcceptBody.parse(await readJson(c));
    let verified: string | null;
    try {
      verified = await (opts.fetchVerifiedEmail ?? clerkVerifiedEmail(c.env))(userId);
    } catch {
      throw apiError('INTERNAL', "We couldn't check your email just now. Please try again.");
    }
    const { orgId } = await acceptDirectorInvite(c.env, userId, token, verified, Date.now());
    return c.json({ ok: true, orgId });
  });
  return r;
}

inviteRoutes.post('/invites/peek', forbidNanny, async (c) => {
  await limitInviteTries(c.env, c.var.userId);
  const { code } = InviteCodeBody.parse(await readJson(c));
  return c.json(await peekInvite(c.env, code));
});

inviteRoutes.post('/invites/redeem', forbidNanny, async (c) => {
  const userId = c.var.userId;
  await limitInviteTries(c.env, userId);
  const body = InviteRedeemBody.parse(await readJson(c));
  const code = normalizeCode(body.code);

  const inv = await loadLiveInvite(c.env, code);
  // Production families join by emailed invite only; enrollment codes belong to the hackathon stack.
  if (inv.type === 'parent_enrollment' && c.env.DEMO_ENABLED === '0') throw apiError('INVITE_INVALID', 'Invite code is not valid');
  if (inv.created_by === userId) throw apiError('INVITE_INVALID', 'You cannot redeem your own invite');
  // Invites never cross the demo boundary: a real account can't join the demo world, nor a demo account a real one.
  const creator = await c.env.DB.prepare('SELECT is_demo FROM user WHERE id = ?').bind(inv.created_by).first<{ is_demo: number }>();
  if ((creator?.is_demo ?? 0) !== (c.var.me.isDemo ?? 0)) throw apiError('INVITE_INVALID', 'Invite code is not valid');

  // A family has at most two parents. Checked here for the message, and again inside the claim (seat) so two people
  // racing for the last seat can't both join; the loser's code stays unspent.
  const familyId = String(inv.data.familyId ?? '');
  const seat =
    inv.type === 'co_parent'
      ? {
          sql: ` AND (EXISTS (SELECT 1 FROM family_member WHERE family_id = ? AND user_id = ?)
                 OR (SELECT COUNT(*) FROM family_member WHERE family_id = ?) < ?)`,
          binds: [familyId, userId, familyId, MAX_PARENTS],
        }
      : { sql: '', binds: [] };
  const familyFull = async () => inv.type === 'co_parent' && !(await hasParentSeat(c.env, familyId, userId));
  if (await familyFull()) throw apiError('INVITE_INVALID', 'This family already has two parents');

  const now = Date.now();
  // Every effect statement is guarded by "this user holds the claim", so they all no-op if the claim loses the race.
  // The per-request nonce identifies this request's claim even when another request (same user, same ms) lost it.
  const nonce = newId();
  const G = `EXISTS (SELECT 1 FROM invite_code WHERE code = ? AND claim_nonce = ?)`;
  const g = [code, nonce];
  const claim = c.env.DB
    .prepare(
      `UPDATE invite_code SET used_by = ?, used_at = ?, claim_nonce = ? WHERE code = ? AND used_at IS NULL AND expires_at > ?${seat.sql}`,
    )
    .bind(userId, now, nonce, code, now, ...seat.binds);
  const effects = await buildEffects(c.env, inv.type, inv.data, userId, body, G, g, now);

  const results = await c.env.DB.batch([claim, ...effects]);
  if (results[0]?.meta.changes !== 1) {
    if (await familyFull()) throw apiError('INVITE_INVALID', 'This family already has two parents');
    throw apiError('INVITE_INVALID', 'Invite code is not valid');
  }
  return c.json({ ok: true, type: inv.type });
});


/** The user is already a parent in the family, or it has fewer than two. */
async function hasParentSeat(env: Env, familyId: string, userId: string): Promise<boolean> {
  const row = await env.DB
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM family_member WHERE family_id = ? AND user_id = ?) AS mine,
              (SELECT COUNT(*) FROM family_member WHERE family_id = ?) AS n`,
    )
    .bind(familyId, userId, familyId)
    .first<{ mine: number; n: number }>();
  return row != null && (row.mine === 1 || row.n < MAX_PARENTS);
}

async function buildEffects(
  env: Env,
  type: string,
  data: Record<string, any>,
  userId: string,
  body: { existingChildId?: string; pin?: string },
  G: string,
  g: unknown[],
  now: number,
): Promise<D1PreparedStatement[]> {
  const P = (sql: string, ...binds: unknown[]) => env.DB.prepare(sql).bind(...binds);

  if (type === 'staff') {
    assertPinFormat(body.pin);
    const orgId = String(data.orgId ?? '');
    const pinHash = await hashPin(body.pin);
    return [
      P(`INSERT OR IGNORE INTO org_member (org_id, user_id, role) SELECT ?, ?, 'teacher' WHERE ${G}`, orgId, userId, ...g),
      P(
        `INSERT INTO staff_pin (user_id, org_id, pin_hash) SELECT ?, ?, ? WHERE ${G}
         ON CONFLICT(user_id, org_id) DO UPDATE SET pin_hash = excluded.pin_hash`,
        userId,
        orgId,
        pinHash,
        ...g,
      ),
    ];
  }

  if (type === 'co_parent') {
    return [
      P(`INSERT OR IGNORE INTO family_member (family_id, user_id, role) SELECT ?, ?, 'parent' WHERE ${G}`, String(data.familyId ?? ''), userId, ...g),
    ];
  }

  if (type === 'home_caregiver') {
    const familyId = String(data.familyId ?? '');
    const childIds: string[] = Array.isArray(data.childIds) ? data.childIds.map(String) : [];
    return childIds.map((childId) =>
      P(
        `INSERT INTO connection (id, child_id, kind, org_id, caregiver_user_id, transcript_access)
         SELECT ?, c.id, 'home', NULL, ?, 0 FROM child c
         WHERE c.id = ? AND c.family_id = ? AND ${G}
           AND NOT EXISTS (SELECT 1 FROM connection x WHERE x.child_id = c.id AND x.kind = 'home' AND x.caregiver_user_id = ?)`,
        newId(),
        userId,
        childId,
        familyId,
        ...g,
        userId,
      ),
    );
  }

  if (type === 'parent_enrollment') {
    const enrollment = await env.DB
      .prepare('SELECT id, org_id, classroom_id, child_name, status FROM enrollment WHERE id = ?')
      .bind(String(data.enrollmentId ?? ''))
      .first<{ id: string; org_id: string; classroom_id: string; child_name: string; status: string }>();
    if (!enrollment || enrollment.status !== 'invited' || enrollment.org_id !== data.orgId) {
      throw apiError('INVITE_INVALID', 'Invite code is not valid');
    }
    const org = await env.DB.prepare('SELECT timezone FROM org WHERE id = ?').bind(enrollment.org_id).first<{ timezone: string }>();
    if (!org) throw apiError('INVITE_INVALID', 'Invite code is not valid');

    const link = await prepareLink(
      env,
      { userId, orgId: enrollment.org_id, classroomId: enrollment.classroom_id, childName: enrollment.child_name, existingChildId: body.existingChildId, timezone: org.timezone, now },
      { sql: G, binds: g },
    );
    return [
      ...link.stmts,
      P(`UPDATE enrollment SET child_id = ?, status = 'linked' WHERE id = ? AND status = 'invited' AND ${G}`, link.childId, enrollment.id, ...g),
    ];
  }

  throw apiError('INVITE_INVALID', 'Invite code is not valid');
}

export type LinkArgs = {
  userId: string;
  orgId: string;
  classroomId: string;
  childName: string;
  existingChildId?: string;
  timezone: string;
  now: number;
};
export type LinkResult = { familyId: string; childId: string; familyIsNew: boolean; hadPlan: boolean };
/** A SQL condition (with its binds) that every effect statement carries, so they all no-op when the caller's claim lost. */
export type LinkGuard = { sql: string; binds: unknown[] };

/**
 * The statements that connect a parent's child to a daycare: the family (made if the parent has none), the child (made,
 * or the parent's existing one), the daycare connection and the classroom seat. Each one is guarded by `guard`.
 */
async function prepareLink(env: Env, a: LinkArgs, guard: LinkGuard): Promise<LinkResult & { stmts: D1PreparedStatement[] }> {
  const P = (sql: string, ...binds: unknown[]) => env.DB.prepare(sql).bind(...binds);
  const { sql: G, binds: g } = guard;
  const fam = await env.DB
    .prepare('SELECT family_id FROM family_member WHERE user_id = ? ORDER BY family_id LIMIT 1')
    .bind(a.userId)
    .first<{ family_id: string }>();

  const stmts: D1PreparedStatement[] = [];
  let familyId = fam?.family_id;
  let familyIsNew = !familyId;
  let childId: string;

  if (a.existingChildId) {
    if (!(await isParentOf(env, a.userId, a.existingChildId))) throw apiError('FORBIDDEN', 'Not a parent of this child');
    childId = a.existingChildId;
    // The child's own family is the one that joins the daycare (and is checked for a plan below).
    const own = await env.DB
      .prepare('SELECT c.family_id, f.kind FROM child c JOIN family f ON f.id = c.family_id WHERE c.id = ?')
      .bind(childId)
      .first<{ family_id: string; kind: string }>();
    // A daycare's demo child belongs to that daycare's demo only: it can't be invited or linked to anything else.
    if (own?.kind === 'daycare_demo') throw apiError('INVALID', "The demo child can't be added to a daycare.");
    familyId = own?.family_id ?? familyId;
    familyIsNew = false;
  } else {
    childId = newId();
  }
  if (!familyId) {
    familyId = newId();
    stmts.push(
      P(`INSERT INTO family (id, created_at) SELECT ?, ? WHERE ${G}`, familyId, a.now, ...g),
      P(`INSERT INTO family_member (family_id, user_id, role) SELECT ?, ?, 'parent' WHERE ${G}`, familyId, a.userId, ...g),
    );
  }
  if (!a.existingChildId) {
    stmts.push(P(`INSERT INTO child (id, family_id, name, timezone) SELECT ?, ?, ?, ? WHERE ${G}`, childId, familyId, a.childName, a.timezone, ...g));
  }
  stmts.push(
    P(
      `INSERT INTO connection (id, child_id, kind, org_id, caregiver_user_id, transcript_access)
       SELECT ?, ?, 'daycare', ?, NULL, 0 WHERE ${G}
         AND NOT EXISTS (SELECT 1 FROM connection x WHERE x.child_id = ? AND x.kind = 'daycare' AND x.org_id = ?)`,
      newId(),
      childId,
      a.orgId,
      ...g,
      childId,
      a.orgId,
    ),
    P(`INSERT OR IGNORE INTO classroom_child (classroom_id, child_id) SELECT ?, ? WHERE ${G}`, a.classroomId, childId, ...g),
  );
  const hadPlan = familyIsNew ? false : await isExistingCustomer(env, familyId);
  return { familyId, childId, familyIsNew, hadPlan, stmts };
}

/**
 * "Already a customer": the family has any subscription row (even a lapsed one) or any bought minute pack. A comp or
 * a granted pack (store_txn_id 'grant:...') does not count.
 */
async function isExistingCustomer(env: Env, familyId: string): Promise<boolean> {
  const row = await env.DB
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM family_subscription WHERE family_id = ?)
           OR EXISTS (SELECT 1 FROM minute_pack WHERE family_id = ? AND store_txn_id NOT LIKE 'grant:%') AS customer`,
    )
    .bind(familyId, familyId)
    .first<{ customer: number }>();
  return row?.customer === 1;
}

/**
 * The daycare's roster row for a child that joined without an enrollment code (an emailed invite, the daycare's demo):
 * status 'linked' from the start, `invite_code` a sentinel naming where it came from (`invite:<id>`, `demo:<orgId>`).
 * Skipped when an enrollment already links that child to that daycare, so a re-accept never adds a second tile.
 */
function linkedEnrollmentStmt(
  db: D1Database,
  r: { id: string; orgId: string; classroomId: string; childId: string; childName: string; source: string; now: number },
  guard: LinkGuard = { sql: '1 = 1', binds: [] },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO enrollment (id, org_id, classroom_id, child_name, invite_code, child_id, status, created_at)
       SELECT ?, ?, ?, ?, ?, ?, 'linked', ? WHERE ${guard.sql}
         AND NOT EXISTS (SELECT 1 FROM enrollment x WHERE x.child_id = ? AND x.org_id = ?)`,
    )
    .bind(r.id, r.orgId, r.classroomId, r.childName, r.source, r.childId, r.now, ...guard.binds, r.childId, r.orgId);
}

/**
 * Links the parent's child to the daycare in one batch, optionally under a guard and with closing statements
 * (`finish`, given the ids) that run last in the same batch. `finishChanges` is the first closing statement's row count.
 * With `enrollmentSource` the batch also writes the child's linked enrollment (the roster reads enrollments).
 */
export async function linkChildToDaycare(
  env: Env,
  a: LinkArgs,
  opts: { guard?: LinkGuard; finish?: (r: LinkResult) => D1PreparedStatement[]; enrollmentSource?: string } = {},
): Promise<LinkResult & { finishChanges: number }> {
  const guard = opts.guard ?? { sql: '1 = 1', binds: [] };
  const { stmts, ...r } = await prepareLink(env, a, guard);
  if (opts.enrollmentSource) {
    stmts.push(
      linkedEnrollmentStmt(
        env.DB,
        { id: newId(), orgId: a.orgId, classroomId: a.classroomId, childId: r.childId, childName: a.childName, source: opts.enrollmentSource, now: a.now },
        guard,
      ),
    );
  }
  const closing = opts.finish ? opts.finish(r) : [];
  const results = await env.DB.batch([...stmts, ...closing]);
  return { ...r, finishChanges: closing.length ? (results[stmts.length]?.meta.changes ?? 0) : 0 };
}
