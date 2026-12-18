import type { Env } from '../env';
import { apiError } from '../http';
import { newId } from '../lib/ids';
import { makeUploadKey, type UploadPurpose, type UploadType } from '../lib/mediaKeys';

export const MAX_PART_BYTES = 10 * 1024 * 1024;
export const MAX_PARTS = 30;
export const MAX_VOICE_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
export const STALE_UPLOAD_MS = 24 * 3_600_000;

/**
 * R2 multipart contract (enforced by R2, not here): every part except the last must be >= 5 MiB, and all non-final
 * parts must be the same size. The app sends fixed 8 MiB parts. If the client breaks that, `complete()` fails and we
 * surface INVALID ("The upload didn't finish. Please try again.") after aborting the upload.
 */
type UploadRow = { id: string; user_id: string; key: string; r2_upload_id: string; purpose: UploadPurpose; completed_at: number | null };

/** Owner-only: another user's or an unknown (or already completed) upload is NOT_FOUND. */
async function owned(env: Env, id: string, userId: string): Promise<UploadRow> {
  const row = await env.DB.prepare('SELECT id, user_id, key, r2_upload_id, purpose, completed_at FROM upload WHERE id = ?')
    .bind(id)
    .first<UploadRow>();
  if (!row || row.user_id !== userId || row.completed_at != null || !row.r2_upload_id) throw apiError('NOT_FOUND', 'Upload not found');
  return row;
}

export async function startUpload(env: Env, userId: string, purpose: UploadPurpose, contentType: UploadType) {
  const key = makeUploadKey(purpose, userId, contentType);
  const mp = await env.MEDIA.createMultipartUpload(key, { httpMetadata: { contentType } });
  const id = newId();
  await env.DB.prepare('INSERT INTO upload (id, user_id, key, r2_upload_id, purpose, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, userId, key, mp.uploadId, purpose, Date.now())
    .run();
  return { uploadId: id, key };
}

export async function putPart(env: Env, userId: string, id: string, n: number, body: ReadableStream | null) {
  const row = await owned(env, id, userId);
  if (!Number.isInteger(n) || n < 1 || n > MAX_PARTS) throw apiError('INVALID', `Part number must be 1 to ${MAX_PARTS}`);
  // Read at most MAX_PART_BYTES + 1 so an oversize body is refused before anything is written.
  const bytes = await readCapped(body, MAX_PART_BYTES);
  if (!bytes) throw apiError('INVALID', 'Part is larger than 10 MB');
  const part = await env.MEDIA.resumeMultipartUpload(row.key, row.r2_upload_id).uploadPart(n, bytes);
  return { etag: part.etag };
}

async function readCapped(body: ReadableStream | null, max: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}

async function discard(env: Env, row: UploadRow): Promise<void> {
  await env.MEDIA.resumeMultipartUpload(row.key, row.r2_upload_id).abort().catch(() => {});
  await env.MEDIA.delete(row.key).catch(() => {});
  await env.DB.prepare('DELETE FROM upload WHERE id = ?').bind(row.id).run();
}

export async function completeUpload(env: Env, userId: string, id: string, parts: { n: number; etag: string }[]) {
  const row = await owned(env, id, userId);
  const sorted = [...parts].sort((a, b) => a.n - b.n);
  let obj: R2Object;
  try {
    obj = await env.MEDIA.resumeMultipartUpload(row.key, row.r2_upload_id).complete(
      sorted.map((p) => ({ partNumber: p.n, etag: p.etag })),
    );
  } catch (e) {
    console.warn('uploads: complete failed', id, e);
    await discard(env, row);
    throw apiError('INVALID', "The upload didn't finish. Please try again.");
  }
  const size = obj.size ?? (await env.MEDIA.head(row.key))?.size ?? 0;
  const max = row.purpose === 'avatar-video' ? MAX_VIDEO_BYTES : MAX_VOICE_BYTES;
  if (size > max) {
    await discard(env, row);
    throw apiError('INVALID', row.purpose === 'avatar-video' ? 'That video is too large (200 MB at most).' : 'That voice clip is too long (10 MB at most).');
  }
  await env.DB.prepare('UPDATE upload SET completed_at = ? WHERE id = ?').bind(Date.now(), id).run();
  return { key: row.key, size };
}

/** Cron: abort R2 uploads never completed within 24 h and delete their rows. Returns rows removed. */
export async function abortStaleUploads(env: Env, now: number): Promise<number> {
  const { results } = await env.DB
    .prepare('SELECT id, key, r2_upload_id FROM upload WHERE completed_at IS NULL AND created_at < ? ORDER BY created_at LIMIT 100')
    .bind(now - STALE_UPLOAD_MS)
    .all<{ id: string; key: string; r2_upload_id: string | null }>();
  for (const r of results) {
    if (r.r2_upload_id) {
      try {
        await env.MEDIA.resumeMultipartUpload(r.key, r.r2_upload_id).abort();
      } catch (e) {
        console.warn('cron: abort upload failed', r.id, e);
      }
    }
    await env.DB.prepare('DELETE FROM upload WHERE id = ?').bind(r.id).run();
  }
  return results.length;
}
