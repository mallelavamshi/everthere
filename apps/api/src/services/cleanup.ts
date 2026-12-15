// Recording cleanup: the daily cron only REPORTS files nobody refers to (cleanup_candidate); the owner deletes them.
// Finding and deleting share one rule (candidateRows), so a key that became used after it was listed is never deleted.
import type { Env } from '../env';

export const CLEANUP_AGE_MS = 7 * 86_400_000;
/** A raw recording this long past its delete time means the daily sweep is not keeping up. */
export const RAW_OVERDUE_MS = 86_400_000;
export const REASON_UNUSED_UPLOAD = 'upload never used';
export const REASON_AVATAR_FAILED = 'avatar failed';
export const REASON_AVATAR_NEVER_APPROVED = 'avatar never approved';
const FIND_LIMIT = 200;
const R2_BATCH = 500;

type Db = Pick<Env, 'DB'>;
type Bucket = Pick<Env, 'MEDIA'>;

/** True when some avatar row (other than `exceptAvatar`) or a library avatar refers to the key `k`. */
const referenced = (k: string, exceptAvatar: string) =>
  `(EXISTS (SELECT 1 FROM avatar r WHERE r.id <> ${exceptAvatar} AND ${k} IN (r.photo_key, r.source_video_key, r.source_voice_key))
    OR EXISTS (SELECT 1 FROM demo_avatar d WHERE d.photo_key = ${k}))`;

/**
 * Every key that is a cleanup candidate right now, with its reason: (a) uploads finished more than 7 days ago that no
 * avatar or library avatar refers to; (b) raw files of avatars that failed, or were retired without ever being
 * approved (not by the owner: their history stays), made more than 7 days ago, that no OTHER avatar refers to
 * (a redo reuses the earlier selfie). Unfinished and young uploads are never candidates.
 * `only` limits the answer to those keys (the delete-time re-check).
 */
export async function candidateRows(env: Db, now: number, only?: string[]): Promise<{ key: string; reason: string }[]> {
  const cutoff = now - CLEANUP_AGE_MS;
  const filter = only ? `AND key IN (SELECT value FROM json_each(?2))` : '';
  const sql = `SELECT key, MIN(reason) AS reason FROM (
      SELECT u.key AS key, '${REASON_UNUSED_UPLOAD}' AS reason FROM upload u
      WHERE u.completed_at IS NOT NULL AND u.completed_at < ?1 AND NOT ${referenced('u.key', "''")}
      UNION ALL
      SELECT k.value AS key, CASE a.status WHEN 'failed' THEN '${REASON_AVATAR_FAILED}' ELSE '${REASON_AVATAR_NEVER_APPROVED}' END AS reason
      FROM avatar a, json_each(json_array(a.photo_key, a.source_video_key, a.source_voice_key)) k
      WHERE k.value IS NOT NULL AND a.created_at < ?1 AND a.retired_by_owner_at IS NULL
        AND (a.status = 'failed' OR (a.status = 'retired' AND a.approved_at IS NULL))
        AND NOT ${referenced('k.value', 'a.id')}
    ) WHERE 1 = 1 ${filter} GROUP BY key ORDER BY key`;
  const binds: unknown[] = only ? [cutoff, JSON.stringify(only)] : [cutoff];
  const { results } = await env.DB.prepare(sql).bind(...binds).all<{ key: string; reason: string }>();
  return results;
}

/** Daily: records candidates (never deletes). Keys already listed, and objects that no longer exist, are left out. */
export async function findCleanupCandidates(env: Db & Bucket, now: number): Promise<{ found: number }> {
  const known = new Set(
    (await env.DB.prepare('SELECT r2_key FROM cleanup_candidate').all<{ r2_key: string }>()).results.map((r) => r.r2_key),
  );
  const fresh = (await candidateRows(env, now)).filter((r) => !known.has(r.key)).slice(0, FIND_LIMIT);
  let found = 0;
  for (const r of fresh) {
    const head = await env.MEDIA.head(r.key);
    if (!head) continue;
    const res = await env.DB
      .prepare('INSERT OR IGNORE INTO cleanup_candidate (r2_key, reason, size, found_at, deleted_at) VALUES (?, ?, ?, ?, NULL)')
      .bind(r.key, r.reason, head.size, now)
      .run();
    found += res.meta.changes ?? 0;
  }
  return { found };
}

/** Raw recordings waiting to be deleted: `due` have passed raw_delete_after, `overdue` by more than a day. */
export async function rawRecordingCounts(env: Db, now: number): Promise<{ dueRaw: number; overdueRaw: number }> {
  const row = await env.DB
    .prepare(
      `SELECT COUNT(*) AS due, COALESCE(SUM(raw_delete_after < ?2), 0) AS overdue FROM avatar
       WHERE raw_delete_after IS NOT NULL AND raw_delete_after <= ?1
         AND (source_video_key IS NOT NULL OR source_voice_key IS NOT NULL)`,
    )
    .bind(now, now - RAW_OVERDUE_MS)
    .first<{ due: number; overdue: number }>();
  return { dueRaw: row?.due ?? 0, overdueRaw: row?.overdue ?? 0 };
}

/**
 * Deletes the listed keys that are still unreferenced candidates. Anything else (not listed, used again since, or an
 * R2 failure) is skipped. Returns the keys actually deleted from R2 and the number skipped; the caller records them.
 */
export async function deleteCandidates(env: Db & Bucket, keys: string[], now: number): Promise<{ deleted: string[]; skipped: number }> {
  const unique = [...new Set(keys)];
  const { results: listed } = await env.DB
    .prepare('SELECT r2_key FROM cleanup_candidate WHERE deleted_at IS NULL AND r2_key IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(unique))
    .all<{ r2_key: string }>();
  const open = new Set(listed.map((r) => r.r2_key));
  const ok = new Set((await candidateRows(env, now, unique)).map((r) => r.key));
  const doomed = unique.filter((k) => open.has(k) && ok.has(k));
  const deleted: string[] = [];
  for (let i = 0; i < doomed.length; i += R2_BATCH) {
    const batch = doomed.slice(i, i + R2_BATCH);
    try {
      await env.MEDIA.delete(batch);
      deleted.push(...batch);
    } catch (e) {
      // A failed batch counts as skipped: nothing is marked deleted, so it can be tried again.
      console.error('cleanup: R2 delete failed', batch.length, e instanceof Error ? e.name : 'error');
    }
  }
  return { deleted, skipped: unique.length - deleted.length };
}
