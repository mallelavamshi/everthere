// Erasing people's data: one child (DELETE /api/children/:id) or a whole account (DELETE /api/me, which the Play
// Store requires). Remote copies at Napster go first, so a provider failure leaves the local rows intact and the
// request can simply be retried.
import { createClerkClient } from '@clerk/backend';
import type { Env } from '../env';
import { apiError } from '../http';
import type { NapsterSessionDeleter } from '../napster/sessions';
import type { NapsterClient } from '../napster/client';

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

/** Erases a child: their sessions (here and at Napster), flags, alerts, plans, links, and photo. */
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

export type EraseAccountDeps = {
  deleteRemoteSession: NapsterSessionDeleter;
  avatarNapster: AvatarDeleter;
  deleteAuthUser: AuthUserDeleter;
};

/**
 * Erases everything that belongs to one person, then their sign-in account:
 * - families where they are the only parent: every child (sessions, plans, photos) and the family;
 *   shared families: only their membership (the other parent keeps the children);
 * - their avatars (Napster agent and companion, portrait) and every session that used them;
 * - daycares where they are the only admin: the whole daycare; otherwise their staff membership;
 * - caregiver links, alerts, unused invites; sessions they ran as a teacher stay with the families, unattributed.
 */
export async function eraseAccount(env: Env, userId: string, deps: EraseAccountDeps): Promise<void> {
  const all = async <T>(sql: string, ...b: unknown[]) => (await env.DB.prepare(sql).bind(...b).all<T>()).results;

  // 1. Families.
  const families = await all<{ family_id: string; members: number }>(
    `SELECT fm.family_id, (SELECT COUNT(*) FROM family_member x WHERE x.family_id = fm.family_id) AS members
     FROM family_member fm WHERE fm.user_id = ?`,
    userId,
  );
  for (const f of families) {
    if (f.members > 1) continue;
    const kids = await all<{ id: string }>('SELECT id FROM child WHERE family_id = ?', f.family_id);
    for (const k of kids) await eraseChild(env, k.id, deps.deleteRemoteSession);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM family_member WHERE family_id = ?').bind(f.family_id),
      env.DB.prepare('DELETE FROM family WHERE id = ?').bind(f.family_id),
    ]);
  }

  // 2. Avatars, and the sessions that used them (in a shared family, the other parent's children keep the rest).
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
    const sessions = await all<{ napster_session_id: string | null }>(
      `SELECT napster_session_id FROM comfort_session WHERE avatar_id IN (${marks})`,
      ...ids,
    );
    await deleteRemoteSessions(sessions.map((s) => s.napster_session_id), deps.deleteRemoteSession);
    for (const a of avatars) {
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
    const sessionIds = `SELECT id FROM comfort_session WHERE avatar_id IN (${marks})`;
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM alert WHERE ref_id IN (${sessionIds}) OR ref_id IN (SELECT id FROM session_flag WHERE session_id IN (${sessionIds}))`).bind(...ids, ...ids),
      P(`DELETE FROM session_flag WHERE session_id IN (${sessionIds})`),
      P(`DELETE FROM comfort_session WHERE avatar_id IN (${marks})`),
      P(`DELETE FROM comfort_plan WHERE avatar_id IN (${marks})`),
      P(`DELETE FROM avatar WHERE id IN (${marks})`),
    ]);
    // Raw recordings go with the avatar (spec 7.2), not 7 days later.
    for (const a of avatars) for (const k of [a.photo_key, a.source_video_key, a.source_voice_key]) await deleteObject(env.MEDIA, k);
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

  // 4. Everything else that points at the person.
  const P = (sql: string) => env.DB.prepare(sql).bind(userId);
  await env.DB.batch([
    P('DELETE FROM family_member WHERE user_id = ?'),
    P('DELETE FROM org_member WHERE user_id = ?'),
    P('DELETE FROM classroom_staff WHERE user_id = ?'),
    P('DELETE FROM staff_pin WHERE user_id = ?'),
    P('DELETE FROM connection WHERE caregiver_user_id = ?'),
    P('DELETE FROM alert WHERE user_id = ?'),
    P('DELETE FROM push_token WHERE user_id = ?'),
    P('DELETE FROM invite_code WHERE created_by = ? AND used_at IS NULL'),
    P(`UPDATE invite_code SET used_by = NULL WHERE used_by = ?`),
    // The note a teacher left about a child is part of that family's record, so it stays.
    P(`UPDATE comfort_session SET caregiver_user_id = 'deleted' WHERE caregiver_user_id = ?`),
    P(`UPDATE session_flag SET acknowledged_by = NULL WHERE acknowledged_by = ?`),
    P('UPDATE pin_attempt SET teacher_user_id = NULL WHERE teacher_user_id = ?'),
    P(`UPDATE device SET registered_by = 'deleted' WHERE registered_by = ?`),
    P('DELETE FROM user WHERE id = ?'),
  ]);

  // 5. The sign-in account last: if it fails, the data is already gone and a retry signs in to an empty account.
  await deps.deleteAuthUser(userId);
}
