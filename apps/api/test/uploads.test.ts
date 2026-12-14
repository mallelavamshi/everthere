import { describe, it, expect, beforeAll } from 'vitest';
import { makeApp, authAs, seedRows } from './helpers';
import { abortStaleUploads } from '../src/services/uploads';

const { env, request } = makeApp();
const NOW = Date.now();
const MIB = 1024 * 1024;
const PART = 5 * MIB; // R2's minimum for every non-final part (all non-final parts must be equal in size)
const users = (...ids: string[]) => seedRows(env, { user: ids.map((id) => ({ id, name: `N ${id}`, email: `${id}@x`, created_at: NOW })) });
const errCode = async (res: Response) => ((await res.json()) as { error?: { code: string } }).error?.code;

const start = async (user: string, purpose = 'avatar-video', contentType = 'video/mp4') => {
  const res = await request('/api/uploads', {
    method: 'POST',
    headers: { ...authAs(user), 'content-type': 'application/json' },
    body: JSON.stringify({ purpose, contentType }),
  });
  return res;
};
const put = (user: string, id: string, n: number | string, bytes: Uint8Array) =>
  request(`/api/uploads/${id}/parts/${n}`, { method: 'PUT', headers: authAs(user), body: bytes });
const complete = (user: string, id: string, parts: { n: number; etag: string }[]) =>
  request(`/api/uploads/${id}/complete`, {
    method: 'POST',
    headers: { ...authAs(user), 'content-type': 'application/json' },
    body: JSON.stringify({ parts }),
  });
const fill = (n: number, v: number) => new Uint8Array(n).fill(v);
async function begin(user: string, purpose?: string, contentType?: string) {
  const res = await start(user, purpose, contentType);
  expect(res.status).toBe(200);
  return (await res.json()) as { uploadId: string; key: string };
}
async function putOk(user: string, id: string, n: number, bytes: Uint8Array) {
  const res = await put(user, id, n, bytes);
  expect(res.status).toBe(200);
  return ((await res.json()) as { etag: string }).etag;
}

describe('multipart uploads', () => {
  beforeAll(() => users('up-a', 'up-b', 'up-nan', 'up-demo', 'up-par'));
  it('three parts upload and complete into one object', async () => {
    const { uploadId, key } = await begin('up-a');
    expect(key).toMatch(/^avatar-video\/up-a\/[A-Za-z0-9_-]{21}\.mp4$/);
    const e1 = await putOk('up-a', uploadId, 1, fill(PART, 1));
    const e2 = await putOk('up-a', uploadId, 2, fill(PART, 2));
    const e3 = await putOk('up-a', uploadId, 3, fill(1000, 3));
    const res = await complete('up-a', uploadId, [{ n: 1, etag: e1 }, { n: 2, etag: e2 }, { n: 3, etag: e3 }]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ key, size: 2 * PART + 1000 });
    const obj = await env.MEDIA.head(key);
    expect(obj?.size).toBe(2 * PART + 1000);
    const row = await env.DB.prepare('SELECT completed_at FROM upload WHERE id = ?').bind(uploadId).first<{ completed_at: number | null }>();
    expect(row?.completed_at).toBeGreaterThan(0);
  });

  it('re-sending part 2 replaces it and complete still succeeds', async () => {
    const { uploadId, key } = await begin('up-a');
    const e1 = await putOk('up-a', uploadId, 1, fill(PART, 1));
    await putOk('up-a', uploadId, 2, fill(PART, 9));
    const e2b = await putOk('up-a', uploadId, 2, fill(PART, 2));
    const e3 = await putOk('up-a', uploadId, 3, fill(10, 3));
    const res = await complete('up-a', uploadId, [{ n: 1, etag: e1 }, { n: 2, etag: e2b }, { n: 3, etag: e3 }]);
    expect(res.status).toBe(200);
    const got = new Uint8Array(await (await env.MEDIA.get(key))!.arrayBuffer());
    expect(got[PART]).toBe(2);
    expect(got[PART * 2 - 1]).toBe(2);
  });

  it('another user cannot PUT a part (NOT_FOUND)', async () => {
    const { uploadId } = await begin('up-a');
    const res = await put('up-b', uploadId, 1, fill(10, 1));
    expect(res.status).toBe(404);
    expect(await errCode(res)).toBe('NOT_FOUND');
    expect(await errCode(await put('up-a', 'nope', 1, fill(10, 1)))).toBe('NOT_FOUND');
    expect(await errCode(await complete('up-b', uploadId, [{ n: 1, etag: 'x' }]))).toBe('NOT_FOUND');
  });

  it('voice over 10 MB is refused at complete and the object is removed', async () => {
    const { uploadId, key } = await begin('up-a', 'avatar-voice', 'audio/mpeg');
    const e1 = await putOk('up-a', uploadId, 1, fill(PART, 1));
    const e2 = await putOk('up-a', uploadId, 2, fill(PART, 2));
    const e3 = await putOk('up-a', uploadId, 3, fill(1000, 3));
    const res = await complete('up-a', uploadId, [{ n: 1, etag: e1 }, { n: 2, etag: e2 }, { n: 3, etag: e3 }]);
    expect(res.status).toBe(400);
    expect(await errCode(res)).toBe('INVALID');
    expect(await env.MEDIA.head(key)).toBeNull();
    const row = await env.DB.prepare('SELECT id FROM upload WHERE id = ?').bind(uploadId).first();
    expect(row).toBeNull();
  });

  it('validates purpose, content type, part number, size and complete body', async () => {
    expect(await errCode(await start('up-a', 'avatar', 'video/mp4'))).toBe('INVALID');
    expect(await errCode(await start('up-a', 'avatar-video', 'audio/wav'))).toBe('INVALID');
    expect(await errCode(await start('up-a', 'avatar-voice', 'video/mp4'))).toBe('INVALID');
    const { uploadId } = await begin('up-a');
    for (const n of ['0', '31', '1.5', 'x']) expect(await errCode(await put('up-a', uploadId, n, fill(10, 1)))).toBe('INVALID');
    expect(await errCode(await put('up-a', uploadId, 1, fill(10 * MIB + 1, 1)))).toBe('INVALID');
    expect(await errCode(await complete('up-a', uploadId, []))).toBe('INVALID');
  });

  it('a failed complete (bad etag) aborts with INVALID', async () => {
    const { uploadId } = await begin('up-a');
    await putOk('up-a', uploadId, 1, fill(10, 1));
    const res = await complete('up-a', uploadId, [{ n: 1, etag: 'bogus' }]);
    expect(await errCode(res)).toBe('INVALID');
  });

  it('refuses nannies and demo accounts', async () => {
    await seedRows(env, {
      family: [{ id: 'up-fam', created_at: NOW }],
      nanny_login: [{ user_id: 'up-nan', family_id: 'up-fam', username: 'n', username_lc: 'n', password_hash: 'x', created_by: 'up-par', created_at: NOW }],
    });
    await env.DB.prepare('UPDATE user SET is_demo = 1 WHERE id = ?').bind('up-demo').run();
    expect(await errCode(await start('up-nan'))).toBe('FORBIDDEN');
    expect(await errCode(await start('up-demo'))).toBe('DEMO_READ_ONLY');
  });

  it('cron aborts an incomplete upload older than 24h and deletes its row', async () => {
    const old = await begin('up-a');
    const fresh = await begin('up-a');
    const done = await begin('up-a');
    await putOk('up-a', old.uploadId, 1, fill(10, 1));
    await env.DB.prepare('UPDATE upload SET created_at = ? WHERE id = ?').bind(Date.now() - 25 * 3_600_000, old.uploadId).run();
    await env.DB.prepare('UPDATE upload SET created_at = ?, completed_at = ? WHERE id = ?').bind(Date.now() - 48 * 3_600_000, Date.now() - 47 * 3_600_000, done.uploadId).run();
    expect(await abortStaleUploads(env, Date.now())).toBe(1);
    const ids = (await env.DB.prepare('SELECT id FROM upload').all<{ id: string }>()).results.map((r) => r.id);
    expect(ids).not.toContain(old.uploadId);
    expect(ids).toContain(fresh.uploadId);
    expect(ids).toContain(done.uploadId);
    // the R2 upload is really gone: the part can no longer be written
    const res = await put('up-a', old.uploadId, 2, fill(10, 1));
    expect(res.status).toBe(404);
  });
});
