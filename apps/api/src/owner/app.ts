import { Hono } from 'hono';
import type { Env } from '../env';
import type { ClerkAdmin } from '../auth/clerkAdmin';
import type { NapsterClient } from '../napster/client';
import type { PushSender } from '../services/notify';
import type { EmailSender } from '../services/email';
import type { VerifiedEmailFetcher } from '../auth/clerkAdmin';
import type { NapsterSessionDeleter } from '../napster/sessions';
import type { AuthUserDeleter } from '../services/erase';
import { apiError, onError, onNotFound } from '../http';
import { recordOps } from '../services/ops';
import { accessJwks, verifyAccessJwt } from './accessJwt';
import type { Staff } from './audit';
import { resolveStaff } from './staff';
import { staffRoutes } from './routes/staff';
import { healthRoutes } from './routes/health';
import { overviewRoutes } from './routes/overview';
import { familyRoutes } from './routes/families';
import { safetyRoutes } from './routes/safety';
import { auditRoutes } from './routes/audit';
import { switchRoutes } from './routes/switches';
import { billingRoutes } from './routes/billing';
import { avatarQueueRoutes, callRoutes } from './routes/calls';
import { privacyRoutes } from './routes/privacy';
import { daycareRoutes } from './routes/daycares';
import { moneyRoutes } from './routes/money';
import type { OwnerAppEnv } from './roles';

export { requireRole } from './roles';
export type { OwnerAppEnv, OwnerVars } from './roles';

export type OwnerAppOptions = {
  /** Replaces the whole Access token check (tests). */
  verify?: (token: string, env: Env) => Promise<{ email: string }>;
  clerkAdmin?: ClerkAdmin;
  napster?: NapsterClient;
  push?: PushSender;
  /** Sends the director invite and approval emails; defaults to Cloudflare Email Service (the EMAIL binding). */
  email?: EmailSender;
  /** The verified email of a user (Clerk): the "approved" email to a self-signed-up daycare's admins goes only there. */
  fetchVerifiedEmail?: VerifiedEmailFetcher;
  /** Account erasure (a deletion request carried out): same steps as a person deleting their own account. */
  napsterDeleteSession?: NapsterSessionDeleter;
  deleteAuthUser?: AuthUserDeleter;
};

const defaultVerify = async (token: string, env: Env): Promise<{ email: string }> => {
  const teamDomain = env.ACCESS_TEAM_DOMAIN ?? '';
  const aud = env.ACCESS_AUD ?? '';
  if (!teamDomain || !aud) throw new Error('Access is not configured');
  return verifyAccessJwt(token, { teamDomain, aud, now: Date.now(), jwks: () => accessJwks(teamDomain) });
};

const logAccessRefusal = (env: Env, reason: string, route: string): Promise<void> =>
  recordOps(env, { source: 'access', kind: 'refused', statusCode: 401, route, detail: reason });

export function createOwnerApp(opts: OwnerAppOptions = {}) {
  const verify = opts.verify ?? defaultVerify;
  const app = new Hono<OwnerAppEnv>();
  app.onError(onError as never);
  app.notFound(onNotFound as never);

  // A change must say it is JSON. A form on another site can't send that type without the browser asking first (a
  // preflight nobody answers), so this stops a page elsewhere from using the owner's console sign-in.
  app.use('/owner/*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const type = (c.req.header('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase();
      if (type !== 'application/json') throw apiError('INVALID', 'Changes can only be made from the console. Reload the console and try again.');
    }
    await next();
  });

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
  app.route('/', healthRoutes);
  app.route('/', overviewRoutes);
  app.route('/', familyRoutes({ clerkAdmin: opts.clerkAdmin, napster: opts.napster }));
  app.route('/', safetyRoutes({ napster: opts.napster }));
  app.route('/', billingRoutes());
  app.route('/', avatarQueueRoutes({ napster: opts.napster }));
  app.route('/', callRoutes());
  app.route('/', switchRoutes({ napster: opts.napster }));
  app.route(
    '/',
    privacyRoutes({
      clerkAdmin: opts.clerkAdmin,
      napster: opts.napster,
      napsterDeleteSession: opts.napsterDeleteSession,
      deleteAuthUser: opts.deleteAuthUser,
    }),
  );
  app.route('/', daycareRoutes({ email: opts.email, push: opts.push, fetchVerifiedEmail: opts.fetchVerifiedEmail }));
  app.route('/', moneyRoutes());
  app.route('/', auditRoutes);
  return app;
}
