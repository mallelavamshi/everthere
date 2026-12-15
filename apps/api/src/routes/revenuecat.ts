import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { apiError } from '../http';
import { recordOps } from '../services/ops';
import { sha256Hex, timingSafeEqualHex } from '../lib/crypto';
import { applyRevenueCatEvent } from '../services/billing';

/**
 * RevenueCat sends the Authorization header configured in its dashboard: `Bearer ${REVENUECAT_WEBHOOK_AUTH}`. Both
 * sides are hashed first so the constant-time compare sees equal lengths. No secret configured: refuse everything.
 */
async function authorized(secret: string | undefined, header: string | undefined): Promise<boolean> {
  if (!secret) return false;
  const [got, want] = await Promise.all([sha256Hex(header ?? ''), sha256Hex(`Bearer ${secret}`)]);
  return timingSafeEqualHex(got, want);
}

export const revenuecatRoutes = new Hono<AppEnv>();

/**
 * POST /api/webhooks/revenuecat (public; in PUBLIC_PATHS). 401 for a bad Authorization. An authorized request always
 * gets 200 unless the database fails (then 500, so RevenueCat retries): malformed events, unhandled types and unknown
 * families are logged and ignored, so they aren't retried forever.
 */
revenuecatRoutes.post('/webhooks/revenuecat', async (c) => {
  if (!(await authorized(c.env.REVENUECAT_WEBHOOK_AUTH, c.req.header('Authorization')))) {
    await recordOps(c.env, { source: 'revenuecat', kind: 'auth_rejected', statusCode: 401, route: c.req.path });
    throw apiError('UNAUTHENTICATED', 'Unauthorized');
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    console.warn('revenuecat webhook: body is not JSON');
    return c.json({ ok: true, result: 'ignored', reason: 'malformed' });
  }
  const out = await applyRevenueCatEvent(c.env, body, Date.now());
  if (out.result === 'ignored') {
    const ev = (body as { event?: { id?: unknown; type?: unknown } } | null)?.event;
    console.warn('revenuecat webhook: ignored', out.reason, typeof ev?.type === 'string' ? ev.type : '', typeof ev?.id === 'string' ? ev.id : '');
  }
  return c.json({ ok: true, ...out });
});
