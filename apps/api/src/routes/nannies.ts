import { Hono } from 'hono';
import { NannyChildrenBody, NannyCreateBody, NannyPasswordBody, NannySignInBody } from '@everthere/shared';
import type { AppEnv, Env } from '../env';
import { readJson } from '../http';
import { clerkSignInToken, forbidDemo, type SignInTokenMinter } from '../auth/demo';
import { clerkAdmin as defaultClerkAdmin, type ClerkAdmin } from '../auth/clerkAdmin';
import { createNanny, listNannies, nannySignIn, removeNanny, resetNannyPassword, setNannyChildren } from '../services/nannies';
import { rateLimitIpKey } from './demo';

/**
 * Parent-made nanny logins. Management routes: a parent (family_member) of the nanny's family only, anyone else
 * NOT_FOUND. POST /nanny/sign-in is public (in PUBLIC_PATHS) and rate-limited.
 */
export function nannyRoutes(opts: { clerkAdmin?: ClerkAdmin; signInToken?: SignInTokenMinter } = {}) {
  const r = new Hono<AppEnv>();
  const admin = (env: Env): ClerkAdmin => opts.clerkAdmin ?? defaultClerkAdmin(env);

  r.post('/families/:familyId/nannies', forbidDemo, async (c) => {
    const body = NannyCreateBody.parse(await readJson(c));
    return c.json(await createNanny(c.env, admin(c.env), c.var.userId, c.req.param('familyId'), body));
  });

  r.get('/families/:familyId/nannies', async (c) => c.json(await listNannies(c.env, c.var.userId, c.req.param('familyId'))));

  r.post('/nannies/:userId/password', forbidDemo, async (c) => {
    const { password } = NannyPasswordBody.parse(await readJson(c));
    await resetNannyPassword(c.env, admin(c.env), c.var.userId, c.req.param('userId'), password);
    return c.json({ ok: true as const });
  });

  r.put('/nannies/:userId/children', forbidDemo, async (c) => {
    const { childIds } = NannyChildrenBody.parse(await readJson(c));
    await setNannyChildren(c.env, c.var.userId, c.req.param('userId'), childIds);
    return c.json({ ok: true as const });
  });

  r.delete('/nannies/:userId', forbidDemo, async (c) => {
    await removeNanny(c.env, admin(c.env), c.var.userId, c.req.param('userId'));
    return c.json({ ok: true as const });
  });

  r.post('/nanny/sign-in', async (c) => {
    const ip = rateLimitIpKey(c.req.header('CF-Connecting-IP') || 'unknown');
    const body = await readJson(c).catch(() => null);
    const ticket = await nannySignIn(c.env, opts.signInToken ?? clerkSignInToken, ip, () => NannySignInBody.parse(body));
    return c.json({ ticket });
  });

  return r;
}
