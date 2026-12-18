import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { apiError, readJson } from '../http';
import { forbidDemo } from '../auth/demo';
import { forbidNanny } from '../auth/access';
import { UPLOAD_PURPOSES, UPLOAD_TYPES_BY_PURPOSE, UPLOAD_EXT } from '../lib/mediaKeys';
import { MAX_PARTS, completeUpload, putPart, startUpload } from '../services/uploads';

const StartBody = z
  .object({ purpose: z.enum(UPLOAD_PURPOSES), contentType: z.enum(Object.keys(UPLOAD_EXT) as [keyof typeof UPLOAD_EXT, ...(keyof typeof UPLOAD_EXT)[]]) })
  .refine((b) => UPLOAD_TYPES_BY_PURPOSE[b.purpose].includes(b.contentType), { message: 'contentType does not match purpose' });
const CompleteBody = z.object({
  parts: z.array(z.object({ n: z.number().int().min(1).max(MAX_PARTS), etag: z.string().min(1).max(200) })).min(1).max(MAX_PARTS),
});

/** Part-by-part (R2 multipart) uploads for the parent's avatar video / voice clip. Owner-only. */
export const uploadRoutes = new Hono<AppEnv>();

uploadRoutes.post('/uploads', forbidDemo, forbidNanny, async (c) => {
  const b = StartBody.parse(await readJson(c));
  return c.json(await startUpload(c.env, c.var.userId, b.purpose, b.contentType));
});

uploadRoutes.put('/uploads/:uploadId/parts/:n', async (c) => {
  const raw = c.req.param('n');
  if (!/^\d+$/.test(raw)) throw apiError('INVALID', `Part number must be 1 to ${MAX_PARTS}`);
  const declared = Number(c.req.header('content-length'));
  if (Number.isFinite(declared) && declared > 10 * 1024 * 1024) throw apiError('INVALID', 'Part is larger than 10 MB');
  return c.json(await putPart(c.env, c.var.userId, c.req.param('uploadId'), Number(raw), c.req.raw.body));
});

uploadRoutes.post('/uploads/:uploadId/complete', async (c) => {
  const b = CompleteBody.parse(await readJson(c));
  return c.json(await completeUpload(c.env, c.var.userId, c.req.param('uploadId'), b.parts));
});
