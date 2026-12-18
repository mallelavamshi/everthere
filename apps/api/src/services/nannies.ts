import { MAX_NANNIES_PER_FAMILY, NANNY_USERNAME_RE } from '@everthere/shared';
import type { Env } from '../env';
import { apiError } from '../http';
import { recordOps } from './ops';
import { newId } from '../lib/ids';
import { hashPassword, verifyPassword } from '../lib/password';
import type { ClerkAdmin } from '../auth/clerkAdmin';
import type { SignInTokenMinter } from '../auth/demo';
import { hitRateLimit } from './demo';
import { isSuspended } from './gates';
import { auditStmt, auditStmtIf, type Staff } from '../owner/audit';

// Parent-made nanny logins. A nanny is a user with a nanny_login row: a Clerk user with no email or password of its
// own, signed in with a username + password checked here, then a one-time Clerk ticket. Her access to children is
// ordinary home connections (connection.kind = 'home'), so every existing caregiver check applies to her unchanged.
// Only a parent (family_member) of the nanny's family may see or change her; anyone else gets NOT_FOUND.

type E = Pick<Env, 'DB'>;

export const NANNY_SIGN_IN_LIMIT = 5;
export const NANNY_SIGN_IN_WINDOW_MS = 10 * 60_000;
export const WRONG_LOGIN = "That username or password isn't right";

/**
 * Verified when the username has no login, so an unknown username costs the same PBKDF2 work as a wrong password
 * (no timing oracle). Random bytes: no password matches it.
 */
export const DUMMY_HASH ='pbkdf2$100000$q83vEjRWeJCrze8SNFZ4kA==$7Zf0n4b3cXJ2cGxJ2lV0dO2c8yq9QvB3kHvK1mJx8aQ=';

/**
 * A removed nanny keeps her nanny_login row (so she stays restricted, and tokens issued before the removal are refused
 * by password_changed_at in the auth middleware) with this unusable hash: pbkdf2Verify refuses anything not "pbkdf2$".
 * Removed rows are ignored by the list, the cap and every management route.
 */
export const REMOVED_HASH = '!removed';
/** SQL condition: this nanny_login row is live (not removed). Bind REMOVED_HASH for its `?`. */
const LIVE = `password_hash <> ?`;

/** Clerk may not accept '.' in usernames; ours never contain '_', so this mapping can't collide. */
export const clerkUsername = (lc: string): string => lc.replace(/\./g, '_');

const notFound = () => apiError('NOT_FOUND', 'Not found');
const capReached = () => apiError('INVALID', `A family can have up to ${MAX_NANNIES_PER_FAMILY} nannies`);

export const usernameKey = (username: string): string => username.trim().toLowerCase();

/** The caller is a parent in this family, or NOT_FOUND. */
export async function requireFamilyParent(env: E, userId: string, familyId: string): Promise<void> {
  const row = await env.DB.prepare('SELECT 1 FROM family_member WHERE family_id = ? AND user_id = ?').bind(familyId, userId).first();
  if (!row) throw notFound();
}

/** The nanny's family when the caller is a parent in it; NOT_FOUND for a missing nanny or anyone else. */
export async function nannyFamilyFor(env: E, parentId: string, nannyId: string): Promise<string> {
  const row = await env.DB
    .prepare(
      `SELECT n.family_id FROM nanny_login n
       JOIN family_member fm ON fm.family_id = n.family_id AND fm.user_id = ?
       WHERE n.user_id = ? AND n.${LIVE}`,
    )
    .bind(parentId, nannyId, REMOVED_HASH)
    .first<{ family_id: string }>();
  if (!row) throw notFound();
  return row.family_id;
}

/** De-duplicated child ids, every one a child of `familyId`, or INVALID (a missing child looks the same as another family's). */
async function familyChildren(env: E, familyId: string, childIds: string[]): Promise<string[]> {
  const ids = [...new Set(childIds)];
  const row = await env.DB
    .prepare('SELECT COUNT(*) AS n FROM child WHERE family_id = ? AND id IN (SELECT value FROM json_each(?))')
    .bind(familyId, JSON.stringify(ids))
    .first<{ n: number }>();
  if ((row?.n ?? 0) !== ids.length) throw apiError('INVALID', 'Pick children from your own family');
  return ids;
}

function splitName(name: string): { firstName: string; lastName?: string } {
  const [first, ...rest] = name.split(/\s+/);
  const last = rest.join(' ');
  return { firstName: first ?? name, ...(last ? { lastName: last } : {}) };
}

async function usernameTaken(env: E, lc: string): Promise<boolean> {
  return (await env.DB.prepare('SELECT 1 FROM nanny_login WHERE username_lc = ?').bind(lc).first()) != null;
}

async function bestEffortDelete(admin: ClerkAdmin, userId: string, why: string): Promise<void> {
  try {
    await admin.deleteUser(userId);
  } catch (e) {
    console.error(`nanny ${why}: could not delete Clerk user ${userId}`, e);
  }
}

export type NannyCreate = { name: string; username: string; password: string; childIds: string[] };

export async function createNanny(
  env: E,
  admin: ClerkAdmin,
  parentId: string,
  familyId: string,
  b: NannyCreate,
): Promise<{ userId: string; username: string; name: string }> {
  await requireFamilyParent(env, parentId, familyId);
  const username = b.username.trim();
  const lc = usernameKey(username);
  if (!NANNY_USERNAME_RE.test(lc)) throw apiError('INVALID', 'Usernames are 4 to 20 letters, numbers or dots');

  const count = await env.DB
    .prepare(`SELECT COUNT(*) AS n FROM nanny_login WHERE family_id = ? AND ${LIVE}`)
    .bind(familyId, REMOVED_HASH)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_NANNIES_PER_FAMILY) throw capReached();
  if (await usernameTaken(env, lc)) throw apiError('INVALID', 'That username is taken. Try another one.');
  const childIds = await familyChildren(env, familyId, b.childIds);
  const passwordHash = await hashPassword(b.password);

  let userId: string;
  try {
    ({ id: userId } = await admin.createUser({ username: clerkUsername(lc), ...splitName(b.name) }));
  } catch (e) {
    console.error('nanny create: Clerk createUser failed (is username sign-in enabled on the Clerk instance?)', e);
    await recordOps(env, { source: 'clerk', kind: 'createUser_failed' });
    throw apiError('INTERNAL', 'Could not make the login right now. Please try again.');
  }

  // One transaction. Every statement re-checks, at write time, that the caller is still a parent here and the family
  // is under the cap, so concurrent creates can never pass 3. A taken username fails the UNIQUE index (whole batch).
  const now = Date.now();
  const G = `(SELECT COUNT(*) FROM nanny_login WHERE family_id = ? AND ${LIVE}) < ? AND EXISTS (SELECT 1 FROM family_member WHERE family_id = ? AND user_id = ?)`;
  const g = [familyId, REMOVED_HASH, MAX_NANNIES_PER_FAMILY, familyId, parentId];
  const P = (sql: string, ...binds: unknown[]) => env.DB.prepare(sql).bind(...binds);
  let results: D1Result[];
  try {
    results = await env.DB.batch([
      P(`INSERT INTO user (id, name, email, created_at) SELECT ?, ?, '', ? WHERE ${G}`, userId, b.name, now, ...g),
      ...childIds.map((childId) =>
        P(
          `INSERT INTO connection (id, child_id, kind, org_id, caregiver_user_id, transcript_access)
           SELECT ?, c.id, 'home', NULL, ?, 0 FROM child c WHERE c.id = ? AND c.family_id = ? AND ${G}`,
          newId(),
          userId,
          childId,
          familyId,
          ...g,
        ),
      ),
      P(
        `INSERT INTO nanny_login (user_id, family_id, username, username_lc, password_hash, created_by, created_at, password_changed_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, NULL WHERE ${G}`,
        userId,
        familyId,
        username,
        lc,
        passwordHash,
        parentId,
        now,
        ...g,
      ),
    ]);
  } catch (e) {
    await bestEffortDelete(admin, userId, 'create');
    if (await usernameTaken(env, lc)) throw apiError('INVALID', 'That username is taken. Try another one.');
    console.error('nanny create: D1 batch failed', e);
    throw apiError('INTERNAL', 'Could not make the login right now. Please try again.');
  }
  if (results[results.length - 1]?.meta.changes !== 1) {
    await bestEffortDelete(admin, userId, 'create');
    await requireFamilyParent(env, parentId, familyId);
    throw capReached();
  }
  return { userId, username, name: b.name };
}

export async function listNannies(
  env: E,
  parentId: string,
  familyId: string,
): Promise<{ nannies: { userId: string; name: string; username: string; childIds: string[] }[] }> {
  await requireFamilyParent(env, parentId, familyId);
  const [{ results: rows }, { results: links }] = await Promise.all([
    env.DB
      .prepare(
        `SELECT n.user_id, u.name, n.username FROM nanny_login n JOIN user u ON u.id = n.user_id
         WHERE n.family_id = ? AND n.${LIVE} ORDER BY n.created_at, n.user_id`,
      )
      .bind(familyId, REMOVED_HASH)
      .all<{ user_id: string; name: string; username: string }>(),
    env.DB
      .prepare(
        `SELECT cn.caregiver_user_id AS user_id, cn.child_id FROM connection cn
         JOIN child c ON c.id = cn.child_id AND c.family_id = ?
         JOIN nanny_login n ON n.user_id = cn.caregiver_user_id AND n.family_id = c.family_id AND n.${LIVE}
         WHERE cn.kind = 'home' ORDER BY cn.child_id`,
      )
      .bind(familyId, REMOVED_HASH)
      .all<{ user_id: string; child_id: string }>(),
  ]);
  return {
    nannies: rows.map((r) => ({
      userId: r.user_id,
      name: r.name,
      username: r.username,
      childIds: [...new Set(links.filter((l) => l.user_id === r.user_id).map((l) => l.child_id))],
    })),
  };
}

const passwordUpdate = (env: E, hash: string, familyId: string, nannyId: string): D1PreparedStatement =>
  env.DB
    .prepare(`UPDATE nanny_login SET password_hash = ?, password_changed_at = ? WHERE user_id = ? AND family_id = ? AND ${LIVE}`)
    .bind(hash, Date.now(), nannyId, familyId, REMOVED_HASH);

/** New password, then every Clerk session she has is revoked, so other phones are signed out. */
export async function resetNannyPassword(env: E, admin: ClerkAdmin, parentId: string, nannyId: string, password: string): Promise<void> {
  const familyId = await nannyFamilyFor(env, parentId, nannyId);
  await passwordUpdate(env, await hashPassword(password), familyId, nannyId).run();
  try {
    await admin.revokeSessions(nannyId);
  } catch (e) {
    console.error(`nanny password: revoking sessions failed for ${nannyId}`, e);
    await recordOps(env, { source: 'clerk', kind: 'revokeSessions_failed' });
    throw apiError('INTERNAL', "The password changed, but we couldn't sign them out on other phones. Please try again.");
  }
}

/**
 * The owner console's reset: the same change as a parent's, with no ownership check. The audit row is written in the
 * same batch and only when the password really changed (a nanny removed a moment earlier gets NOT_FOUND and no row).
 * If signing her out fails the new password still stands and the caller must hand it over: the result says so, and a
 * follow-up audit row records it.
 */
export async function ownerResetNannyPassword(
  env: E,
  admin: ClerkAdmin,
  staff: Staff,
  nannyId: string,
  password: string,
  reason: string,
): Promise<{ signedOut: boolean }> {
  const row = await env.DB
    .prepare(`SELECT family_id FROM nanny_login WHERE user_id = ? AND ${LIVE}`)
    .bind(nannyId, REMOVED_HASH)
    .first<{ family_id: string }>();
  if (!row) throw notFound();
  const hash = await hashPassword(password);
  const entry = { action: 'nanny.reset_password', targetType: 'user', targetId: nannyId, reason };
  const results = await env.DB.batch([
    passwordUpdate(env, hash, row.family_id, nannyId),
    auditStmtIf(env, staff, entry, Date.now(), 'EXISTS (SELECT 1 FROM nanny_login WHERE user_id = ? AND password_hash = ?)', [nannyId, hash]),
  ]);
  if (results[0]?.meta.changes !== 1) throw notFound();
  try {
    await admin.revokeSessions(nannyId);
    return { signedOut: true };
  } catch (e) {
    console.error(`owner nanny password: revoking sessions failed for ${nannyId}`, e);
    await recordOps(env, { source: 'clerk', kind: 'revokeSessions_failed' });
    await env.DB.batch([auditStmt(env, staff, { ...entry, action: 'nanny.reset_password.revoke', details: { ok: false } }, Date.now())]);
    return { signedOut: false };
  }
}

/** Replaces the children she looks after; a kept child keeps its transcript-access setting. */
export async function setNannyChildren(env: E, parentId: string, nannyId: string, childIds: string[]): Promise<void> {
  const familyId = await nannyFamilyFor(env, parentId, nannyId);
  const ids = await familyChildren(env, familyId, childIds);
  // Each write re-checks that she is still this family's nanny, so a racing removal can't be undone.
  const G = `EXISTS (SELECT 1 FROM nanny_login WHERE user_id = ? AND family_id = ? AND ${LIVE})`;
  const P = (sql: string, ...binds: unknown[]) => env.DB.prepare(sql).bind(...binds);
  await env.DB.batch([
    P(
      `DELETE FROM connection WHERE kind = 'home' AND caregiver_user_id = ?
         AND child_id IN (SELECT id FROM child WHERE family_id = ?)
         AND child_id NOT IN (SELECT value FROM json_each(?))`,
      nannyId,
      familyId,
      JSON.stringify(ids),
    ),
    ...ids.map((childId) =>
      P(
        `INSERT INTO connection (id, child_id, kind, org_id, caregiver_user_id, transcript_access)
         SELECT ?, c.id, 'home', NULL, ?, 0 FROM child c
         WHERE c.id = ? AND c.family_id = ? AND ${G}
           AND NOT EXISTS (SELECT 1 FROM connection x WHERE x.child_id = c.id AND x.kind = 'home' AND x.caregiver_user_id = ?)`,
        newId(),
        nannyId,
        childId,
        familyId,
        nannyId,
        familyId,
        REMOVED_HASH,
        nannyId,
      ),
    ),
  ]);
}

/**
 * Removes her: sessions revoked first (on failure nothing has changed and the parent can retry), then in one batch her
 * home connections go and her login is marked removed (REMOVED_HASH, password_changed_at = now, which refuses every
 * token issued before; username_lc moved aside so the username is free again), then the Clerk user is deleted.
 * Her user and nanny_login rows stay: she stays restricted, and past sessions still show who ran them.
 */
export async function removeNanny(env: E, admin: ClerkAdmin, parentId: string, nannyId: string): Promise<void> {
  const familyId = await nannyFamilyFor(env, parentId, nannyId);
  try {
    await admin.revokeSessions(nannyId);
  } catch (e) {
    console.error(`nanny remove: revoking sessions failed for ${nannyId}`, e);
    await recordOps(env, { source: 'clerk', kind: 'revokeSessions_failed' });
    throw apiError('INTERNAL', "Couldn't remove this nanny right now. Please try again.");
  }
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM connection WHERE kind = 'home' AND caregiver_user_id = ?`).bind(nannyId),
    env.DB
      .prepare('UPDATE nanny_login SET password_hash = ?, password_changed_at = ?, username_lc = ? WHERE user_id = ? AND family_id = ?')
      .bind(REMOVED_HASH, Date.now(), `!removed:${nannyId}`, nannyId, familyId),
  ]);
  await bestEffortDelete(admin, nannyId, 'remove');
}

/**
 * Username + password to a one-time Clerk ticket. Two budgets, both counted before any check: per client address and
 * per username. Unknown username, malformed username and wrong password all get the same answer after the same work.
 */
export async function nannySignIn(
  env: Env,
  signInToken: SignInTokenMinter,
  ipKey: string,
  parseBody: () => { username: string; password: string },
): Promise<string> {
  const tooMany = () => apiError('RATE_LIMITED', 'Too many tries. Please wait a few minutes and try again.');
  // The address budget is spent before the body is even read, so malformed requests use it up too.
  if (!(await hitRateLimit(env, `nanny-signin:ip:${ipKey}`, NANNY_SIGN_IN_LIMIT, NANNY_SIGN_IN_WINDOW_MS))) throw tooMany();
  const body = parseBody();
  const lc = usernameKey(body.username);
  if (!(await hitRateLimit(env, `nanny-signin:u:${lc}`, NANNY_SIGN_IN_LIMIT, NANNY_SIGN_IN_WINDOW_MS))) throw tooMany();

  const row = NANNY_USERNAME_RE.test(lc)
    ? await env.DB
        .prepare('SELECT user_id, password_hash FROM nanny_login WHERE username_lc = ?')
        .bind(lc)
        .first<{ user_id: string; password_hash: string }>()
    : null;
  const ok = await verifyPassword(body.password, row?.password_hash ?? DUMMY_HASH);
  if (!row || !ok) throw apiError('UNAUTHENTICATED', WRONG_LOGIN);
  // A suspended family's nanny gets the same answer as a wrong password.
  if (await isSuspended(env, row.user_id)) throw apiError('UNAUTHENTICATED', WRONG_LOGIN);

  try {
    const token = await signInToken(env, row.user_id);
    // Staff see this on the family page; a failure to record it never stops the sign-in.
    await env.DB.prepare('UPDATE nanny_login SET last_sign_in_at = ? WHERE user_id = ?').bind(Date.now(), row.user_id).run().catch((e) => console.error('nanny sign-in: could not record the time', e));
    return token;
  } catch (e) {
    console.error('nanny sign-in: Clerk sign-in token failed', e);
    await recordOps(env, { source: 'clerk', kind: 'signInToken_failed' });
    throw apiError('INTERNAL', "Couldn't sign in right now. Please try again.");
  }
}
