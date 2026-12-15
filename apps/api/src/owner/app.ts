import { Hono } from 'hono';
import type { Env } from '../env';
import type { ClerkAdmin } from '../auth/clerkAdmin';
import type { NapsterClient } from '../napster/client';
import type { PushSender } from '../services/notify';
import { apiError, onError, onNotFound } from '../http';
import { newId } from '../lib/ids';
import { accessJwks, verifyAccessJwt } from './accessJwt';
import type { Staff } from './audit';
import { resolveStaff } from './staff';
import { staffRoutes } from './routes/staff';
import type { OwnerAppEnv } from './roles';

export { requireRole } from './roles';
export type { OwnerAppEnv, OwnerVars } from './roles';

export type OwnerAppOptions = {
  /** Replaces the whole Access token check (tests). */
  verify?: (token: string, env: Env) => Promise<{ email: string }>;
  clerkAdmin?: ClerkAdmin;
  napster?: NapsterClient;
  push?: PushSender;
};

const defaultVerify = async (token: string, env: Env): Promise<{ email: string }> => {
  const teamDomain = env.ACCESS_TEAM_DOMAIN ?? '';
  const aud = env.ACCESS_AUD ?? '';
  if (!teamDomain || !aud) throw new Error('Access is not configured');
  return verifyAccessJwt(token, { teamDomain, aud, now: Date.now(), jwks: () => accessJwks(teamDomain) });
};

async function logAccessRefusal(env: Env, reason: string, route: string): Promise<void> {
  try {
    await env.DB
      .prepare('INSERT INTO ops_event (id, at, source, kind, status_code, route, detail) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(newId(), Date.now(), 'access', 'refused', 401, route, reason)
      .run();
  } catch (e) {
    console.error('could not log access refusal', e);
  }
}

export function createOwnerApp(opts: OwnerAppOptions = {}) {
  const verify = opts.verify ?? defaultVerify;
  const app = new Hono<OwnerAppEnv>();
  app.onError(onError as never);
  app.notFound(onNotFound as never);

  app.use('/owner/*', async (c, next) => {
    const token = c.req.header('Cf-Access-Jwt-Assertion');
    if (!token && c.env.OWNER_DEV_EMAIL && !c.env.ACCESS_TEAM_DOMAIN) {
      c.set('staff', { email: c.env.OWNER_DEV_EMAIL.trim().toLowerCase(), role: 'owner' });
      return next();
    }
    if (!token) {
      await logAccessRefusal(c.env, 'no token', c.req.path);
      throw apiError('UNAUTHENTICATED', 'Sign in required');
    }
    let email: string;
    try {
      email = (await verify(token, c.env)).email;
    } catch {
      await logAccessRefusal(c.env, 'bad token', c.req.path);
      throw apiError('UNAUTHENTICATED', 'Sign in required');
    }
    const staff = await resolveStaff(c.env, email);
    if (!staff) throw apiError('FORBIDDEN', 'You do not have access');
    c.set('staff', staff);
    await next();
  });

  app.get('/owner/me', (c) => c.json({ email: c.get('staff').email, role: c.get('staff').role }));
  app.route('/', staffRoutes);
  return app;
}
