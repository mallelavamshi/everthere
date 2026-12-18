import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv, Env } from './env';
import { onError, onNotFound } from './http';
import { authMiddleware, isPublicPath, type ProfileFetcher, type Verifier } from './auth/clerk';
import { meRoutes } from './routes/me';
import { accountRoutes } from './routes/account';
import type { AuthUserDeleter } from './services/erase';
import { directorInviteRoutes, inviteRoutes } from './routes/invites';
import { familyInviteRoutes } from './routes/familyInvites';
import { linkRoutes } from './routes/links';
import type { VerifiedEmailFetcher } from './auth/clerkAdmin';
import type { EmailSender } from './services/email';
import { familyRoutes } from './routes/families';
import { childRoutes } from './routes/children';
import { caregiverRoutes } from './routes/caregivers';
import { orgRoutes } from './routes/orgs';
import { mediaRoutes, publicMediaRoutes } from './routes/media';
import { uploadRoutes } from './routes/uploads';
import { classroomRoutes } from './routes/classrooms';
import { actingMiddleware, actingRoutes } from './auth/acting';
import type { NapsterSessionDeleter } from './napster/sessions';
import { avatarRoutes } from './routes/avatars';
import { planRoutes } from './routes/plans';
import { profileRoutes } from './routes/profile';
import { rulesRoutes } from './routes/rules';
import type { AvatarNapster } from './services/avatars';
import type { SessionNapster } from './services/sessions';
import { sessionRoutes } from './routes/sessions';
import { webhookRoutes } from './routes/webhooks';
import { revenuecatRoutes } from './routes/revenuecat';
import { billingRoutes } from './routes/billing';
import { alertRoutes } from './routes/alerts';
import { pushRoutes } from './routes/push';
import type { PushSender } from './services/notify';
import { demoRoutes } from './routes/demo';
import { adminRoutes } from './routes/admin';
import { platformRoutes } from './routes/platform';
import { devNapsterRoutes } from './routes/devNapster';
import type { SignInTokenMinter } from './auth/demo';
import type { ClerkAdmin } from './auth/clerkAdmin';
import { nannyRoutes } from './routes/nannies';
import { scheduled } from './cron';
import type { NapsterClient } from './napster/client';
import type { MetaText } from './meta/client';
import type { AiRunner } from './services/summary';
import { createOwnerApp } from './owner/app';

export type CreateAppOptions = {
  verify?: Verifier;
  fetchProfile?: ProfileFetcher;
  napsterDeleteSession?: NapsterSessionDeleter;
  /** Napster client; defaults to one built from env.NAPSTER_API_KEY. */
  napster?: AvatarNapster & SessionNapster & Pick<NapsterClient, 'getSession'>;
  /** Meta text client for summaries; defaults to one built from env.META_API_KEY. */
  meta?: Pick<MetaText, 'chat'>;
  /** Workers AI fallback for summaries; defaults to env.AI. */
  ai?: AiRunner | null;
  /** Deletes the Clerk user at the end of DELETE /api/me; defaults to the Clerk Backend API. */
  deleteAuthUser?: AuthUserDeleter;
  /** Clerk sign-in token minter for POST /api/demo/sign-in; defaults to the Clerk Backend API. */
  signInToken?: SignInTokenMinter;
  /** Clerk Backend API calls for nanny logins (create, revoke sessions, delete); defaults to the real API. */
  clerkAdmin?: ClerkAdmin;
  /** The verified primary email of a signed-in user, for director invites; defaults to the Clerk Backend API. */
  fetchVerifiedEmail?: VerifiedEmailFetcher;
  /** Email sender (Resend by default); shared with the owner app, which sends the director and approval emails. */
  email?: EmailSender;
  /** Push sender for notifications (avatar ready, call started, summaries, flags, usage); defaults to FCM (notifyUsers). */
  push?: PushSender;
  /** Tests only: mount extra routes after all middleware. */
  extraRoutes?: (app: Hono<AppEnv>) => void;
};

/** Origins of the mobile WebView (Capacitor). */
// The Capacitor WebView origins, plus the hosted web build judges can open in a browser (apps/mobile/wrangler.web.toml).
export const APP_ORIGINS = ['https://localhost', 'capacitor://localhost', 'https://everthere-web.m-vamshikrishna22.workers.dev'] as const;

export function createApp(opts: CreateAppOptions = {}) {
  const app = new Hono<AppEnv>();
  app.onError(onError);
  app.notFound(onNotFound);
  // The Capacitor app is a WebView on https://localhost (Android) / capacitor://localhost (iOS): every API call is
  // cross-origin, so preflights must be answered before the auth guard. Bearer tokens only (no cookies/credentials).
  // Allowed origins: env.APP_ORIGINS (comma-separated) when set, else the hackathon list above.
  app.use(
    '/api/*',
    cors({
      origin: (origin, c) => {
        const list = c.env?.APP_ORIGINS
          ? c.env.APP_ORIGINS.split(',').map((o: string) => o.trim()).filter(Boolean)
          : [...APP_ORIGINS];
        return list.includes(origin) ? origin : null;
      },
      allowHeaders: ['Authorization', 'Content-Type', 'X-Acting-Token'],
      maxAge: 600,
    }),
  );
  app.get('/api/health', (c) => c.json({ ok: true }));

  // Blanket guard on /api/*; only PUBLIC_PATHS and PUBLIC_PREFIXES (/api/admin/: X-Admin-Token) are exempt.
  // `opts` are injectable for tests.
  const auth = authMiddleware(opts.verify, opts.fetchProfile);
  app.use('/api/*', (c, next) => (isPublicPath(c.req.path) ? next() : auth(c, next)));
  // Shared-tablet acting (X-Acting-Token): after auth; sets c.var.actingUserId only for a fully valid token.
  app.use('/api/*', actingMiddleware);
  app.route('/api', meRoutes);
  app.route('/api', accountRoutes({ napsterDeleteSession: opts.napsterDeleteSession, napster: opts.napster, deleteAuthUser: opts.deleteAuthUser, clerkAdmin: opts.clerkAdmin }));
  app.route('/api', inviteRoutes);
  app.route('/api', directorInviteRoutes({ fetchVerifiedEmail: opts.fetchVerifiedEmail }));
  app.route('/api', familyInviteRoutes({ email: opts.email, fetchVerifiedEmail: opts.fetchVerifiedEmail }));
  app.route('/api', familyRoutes);
  app.route('/api', childRoutes({ napsterDeleteSession: opts.napsterDeleteSession }));
  app.route('/api', avatarRoutes({ napster: opts.napster, push: opts.push }));
  app.route('/api', planRoutes);
  app.route('/api', profileRoutes);
  app.route('/api', rulesRoutes);
  app.route('/api', sessionRoutes({ napster: opts.napster, push: opts.push }));
  app.route('/api', caregiverRoutes);
  app.route('/api', orgRoutes);
  app.route('/api', classroomRoutes);
  app.route('/api', actingRoutes);
  app.route('/api', mediaRoutes);
  app.route('/api', uploadRoutes);
  app.route('/api', alertRoutes);
  app.route('/api', pushRoutes);
  app.route('/api', billingRoutes);
  // Public (in PUBLIC_PATHS): rate-limited per IP; mints a Clerk ticket for a seeded demo persona.
  app.route('/api', demoRoutes({ signInToken: opts.signInToken }));
  // Parent-made nanny logins. POST /api/nanny/sign-in is public (in PUBLIC_PATHS) and rate-limited; the rest are
  // parent-only (NOT_FOUND for anyone else).
  app.route('/api', nannyRoutes({ clerkAdmin: opts.clerkAdmin, signInToken: opts.signInToken }));
  // Public (in PUBLIC_PATHS): the banner and the pause-all flag.
  app.route('/api', platformRoutes);
  // Public prefix /api/admin/ (no Clerk): X-Admin-Token only.
  app.route('/api', adminRoutes);
  // Dev only: 404 unless env.DEV_ROUTES === '1' (checked per request). Clerk-authenticated like other /api routes.
  app.route('/api', devNapsterRoutes({ napster: opts.napster }));
  // Public (in PUBLIC_PATHS): authorized by the Napster HMAC signature only.
  app.route('/api', webhookRoutes({ napster: opts.napster, meta: opts.meta, ai: opts.ai, push: opts.push }));
  // Public (in PUBLIC_PATHS): authorized by RevenueCat's Authorization header only (REVENUECAT_WEBHOOK_AUTH).
  app.route('/api', revenuecatRoutes);
  // Public by design (outside /api, so no auth guard): authorized by HMAC signature + expiry only.
  app.route('/', publicMediaRoutes);
  // Public by design (outside /api): the emailed invite links and the Android App Links file.
  app.route('/', linkRoutes);
  // Local development only: the owner API under /owner-dev/* so the console's dev server can reach it through
  // `wrangler dev`. Mounted only with DEV_ROUTES = '1' (local .dev.vars), OWNER_DEV_EMAIL set AND ACCESS_TEAM_DOMAIN
  // empty; 404 otherwise, so a deployed Worker (DEV_ROUTES "0", Access configured or not) never exposes it, even if
  // OWNER_DEV_EMAIL is set there by mistake.
  app.all('/owner-dev/*', (c, next) => {
    if (c.env.DEV_ROUTES !== '1' || !c.env.OWNER_DEV_EMAIL || c.env.ACCESS_TEAM_DOMAIN) return next();
    const url = new URL(c.req.url);
    url.pathname = url.pathname.replace(/^\/owner-dev/, '/owner');
    let ctx: ExecutionContext | undefined;
    try {
      ctx = c.executionCtx as unknown as ExecutionContext;
    } catch {
      ctx = undefined; // app.request() in tests has none
    }
    return createOwnerApp({ clerkAdmin: opts.clerkAdmin, push: opts.push, email: opts.email }).fetch(
      new Request(url, c.req.raw),
      c.env,
      ctx,
    );
  });
  opts.extraRoutes?.(app);
  return app;
}

export { OwnerApi } from './owner/entrypoint';

export const app = createApp();

export default {
  fetch: app.fetch,
  // Cron triggers: "*/2 * * * *" (sweeps) and "0 8 * * *" (nightly demo reset). See cron.ts.
  scheduled: (controller: ScheduledController, env: Env, ctx: ExecutionContext) => scheduled(controller, env, ctx),
} satisfies ExportedHandler<Env>;
