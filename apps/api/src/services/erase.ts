// Erasing people's data: one child (DELETE /api/children/:id) or a whole account (DELETE /api/me, which the Play
// Store requires). Remote copies at Napster go first, so a provider failure leaves the local rows intact and the
// request can simply be retried.
import { createClerkClient } from '@clerk/backend';
import type { Env } from '../env';
import { apiError } from '../http';
import type { NapsterSessionDeleter } from '../napster/sessions';
import type { NapsterClient } from '../napster/client';
import type { ClerkAdmin } from '../auth/clerkAdmin';
import { deleteRawFiles } from './avatars';

export type AvatarDeleter = Pick<NapsterClient, 'deleteAgent' | 'deleteCompanion'>;
/** Deletes the person's sign-in account (Clerk). */
export type AuthUserDeleter = (userId: string) => Promise<void>;

export const defaultAuthUserDeleter =
  (env: Pick<Env, 'CLERK_SECRET_KEY'>): AuthUserDeleter =>
  async (userId) => {
    try {
      await createClerkClient({ secretKey: env.CLERK_SECRET_KEY }).users.deleteUser(userId);
    } catch (err) {
      // Already gone at Clerk counts as done.
      if ((err as { status?: number }).status === 404) return;
      throw err;
    }
  };

async function deleteObject(bucket: R2Bucket, key: string | null | undefined): Promise<void> {
  if (!key) return;
  try {
    await bucket.delete(key);
  } catch (err) {
    console.error('R2 delete failed', key, err);
  }
}

/** Deletes the given Napster sessions; throws (deleting nothing locally) if one fails. */
async function deleteRemoteSessions(ids: (string | null)[], deleteRemote: NapsterSessionDeleter): Promise<void> {
  for (const id of ids) {
    if (!id) continue;
    try {
      await deleteRemote(id);
    } catch (err) {
      console.error(err);
      throw apiError('INTERNAL', 'Could not delete session data at the voice provider; nothing was deleted');
    }
  }
}

/** Erases a child: their sessions (here and at Napster), flags, alerts, plans, About-them profile, memories, stories,
 * rules, links, and photo. Usage rows (usage_entry) are never deleted: counted minutes stay counted. */
export async function eraseChild(env: Env, childId: string, deleteRemote: NapsterSessionDeleter): Promise<void> {
  const child = await env.DB.prepare('SELECT photo_key FROM child WHERE id = ?').bind(childId).first<{ photo_key: string | null }>();
  if (!child) throw apiError('NOT_FOUND', 'Child not found');

  const { results: sessions } = await env.DB
    .prepare('SELECT napster_session_id FROM comfort_session WHERE child_id = ?')
    .bind(childId)
    .all<{ napster_session_id: string | null }>();
  await deleteRemoteSessions(sessions.map((s) => s.napster_session_id), deleteRemote);

  const P = (sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b);
  const sessionIds = `SELECT id FROM comfort_session WHERE child_id = ?`;
  const flagIds = `SELECT id FROM session_flag WHERE session_id IN (${sessionIds})`;
  await env.DB.batch([
    P(`DELETE FROM alert WHERE ref_id IN (${sessionIds}) OR ref_id IN (${flagIds})`, childId, childId),
    P(`DELETE FROM session_flag WHERE session_id IN (${sessionIds})`, childId),
    P('DELETE FROM comfort_session WHERE child_id = ?', childId),
    P('DELETE FROM comfort_plan WHERE child_id = ?', childId),
    P('DELETE FROM child_profile WHERE child_id = ?', childId),
    P('DELETE FROM child_memory WHERE child_id = ?', childId),
    P('DELETE FROM child_story WHERE child_id = ?', childId),
    P('DELETE FROM child_rules WHERE child_id = ?', childId),
    P('DELETE FROM connection WHERE child_id = ?', childId),
    P('DELETE FROM classroom_child WHERE child_id = ?', childId),
    P(`UPDATE enrollment SET child_id = NULL, status = 'invited' WHERE child_id = ?`, childId),
    P('DELETE FROM child WHERE id = ?', childId),
  ]);
  await deleteObject(env.MEDIA, child.photo_key);
}

/** Erases an org (a daycare): classrooms, staff links, PINs, tablets, enrollments, invites and logo. */
async function eraseOrg(env: Env, orgId: string): Promise<void> {
  const org = await env.DB.prepare('SELECT logo_key FROM org WHERE id = ?').bind(orgId).first<{ logo_key: string | null }>();
  const P = (sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b);
  const rooms = `SELECT id FROM classroom WHERE org_id = ?`;
  await env.DB.batch([
    P(`DELETE FROM classroom_child WHERE classroom_id IN (${rooms})`, orgId),
    P(`DELETE FROM classroom_staff WHERE classroom_id IN (${rooms})`, orgId),
    P('DELETE FROM classroom WHERE org_id = ?', orgId),
    P('DELETE FROM staff_pin WHERE org_id = ?', orgId),
    P('DELETE FROM device WHERE org_id = ?', orgId),
    P('DELETE FROM pin_attempt WHERE org_id = ?', orgId),
    P('DELETE FROM enrollment WHERE org_id = ?', orgId),
    // The daycare's link to each child goes; the families keep their children and session history.
    P('DELETE FROM connection WHERE org_id = ?', orgId),
    P(`DELETE FROM invite_code WHERE used_at IS NULL AND json_extract(payload, '$.orgId') = ?`, orgId),
    P('DELETE FROM org_member WHERE org_id = ?', orgId),
    P('DELETE FROM org WHERE id = ?', orgId),
  ]);
  await deleteObject(env.MEDIA, org?.logo_key);
}

/** True when a live demo-library entry uses this avatar's Napster agent or companion. */
async function inDemoLibrary(env: Env, a: { napster_agent_id: string | null; napster_companion_id: string | null }): Promise<boolean> {
  if (!a.napster_agent_id && !a.napster_companion_id) return false;
  const row = await env.DB
    .prepare(
      `SELECT 1 AS x FROM demo_avatar WHERE removed_at IS NULL
         AND ((?1 IS NOT NULL AND napster_agent_id = ?1) OR (?2 IS NOT NULL AND napster_companion_id = ?2)) LIMIT 1`,
    )
    .bind(a.napster_agent_id, a.napster_companion_id)
    .first();
  return row !== null;
}

/** True when another avatar row (a daycare's demo copy, or the library's source) uses the same Napster agent or companion. */
async function sharedWithOtherAvatar(env: Env, a: { id: string; napster_agent_id: string | null; napster_companion_id: string | null }): Promise<boolean> {
  if (!a.napster_agent_id && !a.napster_companion_id) return false;
  const row = await env.DB
    .prepare(
      `SELECT 1 AS x FROM avatar WHERE id <> ?1
         AND ((?2 IS NOT NULL AND napster_agent_id = ?2) OR (?3 IS NOT NULL AND napster_companion_id = ?3)) LIMIT 1`,
    )
    .bind(a.id, a.napster_agent_id, a.napster_companion_id)
    .first();
  return row !== null;
}

export type EraseAccountDeps = {
  deleteRemoteSession: NapsterSessionDeleter;
  avatarNapster: AvatarDeleter;
  deleteAuthUser: AuthUserDeleter;
  /** For the family's nanny logins when the last parent leaves (best-effort: logged, never fails the deletion). */
  clerkAdmin: Pick<ClerkAdmin, 'revokeSessions' | 'deleteUser'>;
};

type All = <T>(sql: string, ...b: unknown[]) => Promise<T[]>;

/** The person's uploads: unfinished R2 multipart uploads are aborted, files no avatar uses are deleted, rows go. */
async function eraseUploads(env: Env, userId: string, all: All): Promise<void> {
  const ups = await all<{ key: string; r2_upload_id: string | null; completed_at: number | null }>(
    'SELECT key, r2_upload_id, completed_at FROM upload WHERE user_id = ?',
    userId,
  );
  for (const u of ups) {
    if (u.completed_at != null || !u.r2_upload_id) continue;
    try {
      await env.MEDIA.resumeMultipartUpload(u.key, u.r2_upload_id).abort();
    } catch (err) {
      console.warn('erase: abort upload failed', err);
    }
  }
  await deleteRawFiles(env, ups.map((u) => u.key));
}

/**
 * Everything else that points at one person, then their user row. Shared by the person deleting their own account
 * and by the nanny logins that go with a family whose last parent left.
 */
async function eraseUserRows(env: Env, userId: string, all: All): Promise<void> {
  await eraseUploads(env, userId, all);
  const P = (sql: string) => env.DB.prepare(sql).bind(userId);
  await env.DB.batch([
    P('DELETE FROM family_member WHERE user_id = ?'),
    P('DELETE FROM org_member WHERE user_id = ?'),
    P('DELETE FROM classroom_staff WHERE user_id = ?'),
    P('DELETE FROM staff_pin WHERE user_id = ?'),
    P('DELETE FROM connection WHERE caregiver_user_id = ?'),
    P('DELETE FROM nanny_login WHERE user_id = ?'),
    P('DELETE FROM alert WHERE user_id = ?'),
    P('DELETE FROM push_token WHERE user_id = ?'),
    P('DELETE FROM upload WHERE user_id = ?'),
    P('DELETE FROM invite_code WHERE created_by = ? AND used_at IS NULL'),
    P(`UPDATE invite_code SET used_by = NULL WHERE used_by = ?`),
    // The note a teacher left about a child is part of that family's record, so it stays.
    P(`UPDATE comfort_session SET caregiver_user_id = 'deleted' WHERE caregiver_user_id = ?`),
    P(`UPDATE session_flag SET acknowledged_by = NULL WHERE acknowledged_by = ?`),
    P('UPDATE pin_attempt SET teacher_user_id = NULL WHERE teacher_user_id = ?'),
    P(`UPDATE device SET registered_by = 'deleted' WHERE registered_by = ?`),
    P('DELETE FROM user WHERE id = ?'),
  ]);
}

/**
 * The nanny logins (removed ones included) of a family whose last parent is leaving, split by whether the nanny also
 * belongs somewhere else: a child of another family, another family's or a daycare's membership. Call it before the
 * family's children are erased, while it can still tell this family's children from the others.
 */
async function planFamilyNannies(env: Env, familyId: string, all: All): Promise<{ keep: string[]; erase: string[] }> {
  const rows = await all<{ user_id: string; elsewhere: number }>(
    `SELECT n.user_id,
       (EXISTS (SELECT 1 FROM connection cn JOIN child c ON c.id = cn.child_id
                WHERE cn.caregiver_user_id = n.user_id AND c.family_id <> n.family_id)
        OR EXISTS (SELECT 1 FROM family_member fm WHERE fm.user_id = n.user_id AND fm.family_id <> n.family_id)
        OR EXISTS (SELECT 1 FROM org_member om WHERE om.user_id = n.user_id)) AS elsewhere
     FROM nanny_login n WHERE n.family_id = ?`,
    familyId,
  );
  return { keep: rows.filter((r) => r.elsewhere).map((r) => r.user_id), erase: rows.filter((r) => !r.elsewhere).map((r) => r.user_id) };
}

/**
 * A nanny who belongs somewhere else keeps her user and Clerk account and loses only this family's login and links.
 * Every other one is signed out, erased like an account, and her Clerk user deleted. The Clerk calls are best-effort
 * (logged), so Clerk being down never blocks the parent's deletion.
 */
async function eraseFamilyNannies(
  env: Env,
  familyId: string,
  plan: { keep: string[]; erase: string[] },
  clerk: EraseAccountDeps['clerkAdmin'],
  all: All,
): Promise<void> {
  for (const id of plan.keep) {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM connection WHERE caregiver_user_id = ? AND child_id IN (SELECT id FROM child WHERE family_id = ?)`).bind(id, familyId),
      env.DB.prepare('DELETE FROM nanny_login WHERE user_id = ? AND family_id = ?').bind(id, familyId),
    ]);
  }
  for (const id of plan.erase) {
    try {
      await clerk.revokeSessions(id);
    } catch (err) {
      console.error(`account deletion: revoking sessions failed for nanny ${id}`, err);
    }
    await eraseUserRows(env, id, all);
    try {
      await clerk.deleteUser(id);
    } catch (err) {
      console.error(`account deletion: could not delete Clerk user of nanny ${id}`, err);
    }
  }
}

/**
 * Erases everything that belongs to one person, then their sign-in account. The family owns its children, their
 * About-them profiles, memories, stories, rules and nanny logins, not the parent who typed them:
 * - families where they are the last parent: every child (sessions, plans, profile, memories, stories, rules, photos),
 *   the family's nanny logins (their Clerk users too, unless the nanny also belongs somewhere else), its subscription
 *   and minute-pack rows (billing itself is the store's: the app warns to cancel first), and the family;
 *   shared families: only their membership, and everything the family owns stays for the other parent;
 * - their avatars (Napster agent and companion, photo, raw video and voice) and their Mia & me plans; the family's
 *   calls with those avatars stay in its history with avatar_id = 'deleted' (only their own test calls go);
 * - their uploads, push tokens, nanny login (a nanny deleting herself) and caregiver links;
 * - daycares where they are the only admin: the whole daycare; otherwise their staff membership;
 * - alerts, unused invites; sessions they ran as a teacher stay with the families, unattributed.
 * usage_entry rows are never deleted: counted minutes stay counted.
 */
export async function eraseAccount(env: Env, userId: string, deps: EraseAccountDeps): Promise<void> {
  const all: All = async <T>(sql: string, ...b: unknown[]) => (await env.DB.prepare(sql).bind(...b).all<T>()).results;

  // 1. Families where they are the last parent.
  const families = await all<{ family_id: string; members: number }>(
    `SELECT fm.family_id, (SELECT COUNT(*) FROM family_member x WHERE x.family_id = fm.family_id) AS members
     FROM family_member fm WHERE fm.user_id = ?`,
    userId,
  );
  for (const f of families) {
    if (f.members > 1) continue;
    const nannies = await planFamilyNannies(env, f.family_id, all);
    const kids = await all<{ id: string }>('SELECT id FROM child WHERE family_id = ?', f.family_id);
    for (const k of kids) await eraseChild(env, k.id, deps.deleteRemoteSession);
    await eraseFamilyNannies(env, f.family_id, nannies, deps.clerkAdmin, all);
    const P = (sql: string) => env.DB.prepare(sql).bind(f.family_id);
    await env.DB.batch([
      P('DELETE FROM family_subscription WHERE family_id = ?'),
      P('DELETE FROM minute_pack WHERE family_id = ?'),
      P('DELETE FROM family_member WHERE family_id = ?'),
      P('DELETE FROM family WHERE id = ?'),
    ]);
  }

  // 2. Their avatars. The family's calls with them stay (avatar_id tombstoned); only their own test calls go.
  const avatars = await all<{
    id: string;
    napster_agent_id: string | null;
    napster_companion_id: string | null;
    photo_key: string | null;
    source_video_key: string | null;
    source_voice_key: string | null;
  }>(
    'SELECT id, napster_agent_id, napster_companion_id, photo_key, source_video_key, source_voice_key FROM avatar WHERE user_id = ?',
    userId,
  );
  if (avatars.length) {
    const ids = avatars.map((a) => a.id);
    const marks = ids.map(() => '?').join(',');
    const own = `SELECT id FROM comfort_session WHERE avatar_id IN (${marks}) AND (kind = 'test' OR child_id IS NULL)`;
    const ownSessions = await all<{ napster_session_id: string | null }>(
      `SELECT napster_session_id FROM comfort_session WHERE id IN (${own})`,
      ...ids,
    );
    await deleteRemoteSessions(ownSessions.map((s) => s.napster_session_id), deps.deleteRemoteSession);
    for (const a of avatars) {
      // An avatar in the demo library is still used by other people's demos: its Napster agent and companion stay.
      if (await inDemoLibrary(env, a)) continue;
      // A demo daycare's copy shares the library's agent: it goes only when no other avatar row uses it.
      if (await sharedWithOtherAvatar(env, a)) continue;
      try {
        if (a.napster_agent_id) await deps.avatarNapster.deleteAgent(a.napster_agent_id);
        if (a.napster_companion_id) await deps.avatarNapster.deleteCompanion(a.napster_companion_id);
      } catch (err) {
        const status = (err as { status?: number }).status;
        if (status !== 404) {
          console.error('avatar delete at Napster failed', a.id, err);
          throw apiError('INTERNAL', 'Could not delete your avatar at the voice provider; please try again');
        }
      }
    }
    const P = (sql: string) => env.DB.prepare(sql).bind(...ids);
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM alert WHERE ref_id IN (${own}) OR ref_id IN (SELECT id FROM session_flag WHERE session_id IN (${own}))`).bind(...ids, ...ids),
      P(`DELETE FROM session_flag WHERE session_id IN (${own})`),
      P(`DELETE FROM comfort_session WHERE id IN (${own})`),
      P(`UPDATE comfort_session SET avatar_id = 'deleted' WHERE avatar_id IN (${marks})`),
      P(`DELETE FROM comfort_plan WHERE avatar_id IN (${marks})`),
      P(`DELETE FROM avatar WHERE id IN (${marks})`),
    ]);
    // Photo and raw recordings go with the avatar (spec 7.2), not 7 days later; a file another avatar uses stays.
    await deleteRawFiles(
      env,
      avatars.flatMap((a) => [a.photo_key, a.source_video_key, a.source_voice_key].filter((k): k is string => !!k)),
    );
  }

  // 3. Daycares.
  const orgs = await all<{ org_id: string; role: string; admins: number }>(
    `SELECT om.org_id, om.role,
       (SELECT COUNT(*) FROM org_member x WHERE x.org_id = om.org_id AND x.role = 'admin') AS admins
     FROM org_member om WHERE om.user_id = ?`,
    userId,
  );
  for (const o of orgs) {
    if (o.role === 'admin' && o.admins <= 1) await eraseOrg(env, o.org_id);
  }

  // 4. Everything else that points at the person (a nanny's own login and links included).
  await eraseUserRows(env, userId, all);

  // 5. The sign-in account last: if it fails, the data is already gone and a retry signs in to an empty account.
  await deps.deleteAuthUser(userId);
}
