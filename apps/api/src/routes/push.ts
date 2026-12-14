import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { readJson } from '../http';

const PushTokenBody = z.object({
  token: z.string().min(1).max(4096),
  platform: z.literal('android'),
});

export const pushRoutes = new Hono<AppEnv>();

/**
 * Registers this phone's push token for the signed-in user. A token is one device: signing in as someone else on the
 * same phone moves it to them. Demo accounts are shared personas, so their phones are never registered (and a token
 * left by the previous person is dropped).
 */
pushRoutes.put('/push-tokens', async (c) => {
  const b = PushTokenBody.parse(await readJson(c));
  if (c.var.me?.isDemo === 1) {
    await c.env.DB.prepare('DELETE FROM push_token WHERE token = ?').bind(b.token).run();
    return c.json({ ok: true });
  }
  await c.env.DB
    .prepare(
      `INSERT INTO push_token (token, user_id, platform, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (token) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform, updated_at = excluded.updated_at`,
    )
    .bind(b.token, c.var.userId, b.platform, Date.now())
    .run();
  return c.json({ ok: true });
});

/** Sign-out: forget this phone. Only the caller's own token is touched; anything else is a quiet no-op. */
pushRoutes.delete('/push-tokens/:token', async (c) => {
  await c.env.DB.prepare('DELETE FROM push_token WHERE token = ? AND user_id = ?').bind(c.req.param('token'), c.var.userId).run();
  return c.json({ ok: true });
});
