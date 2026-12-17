import { Hono } from 'hono';
import { FamilyInviteAcceptBody, FamilyInviteBody, FamilyInviteEmailBody, FamilyInvitePeekBody } from '@everthere/shared';
import type { AppEnv } from '../env';
import { clerkVerifiedEmail, type VerifiedEmailFetcher } from '../auth/clerkAdmin';
import { forbidNanny } from '../auth/access';
import { apiError, readJson } from '../http';
import { hitRateLimit } from '../services/demo';
import { cloudflareSender, type EmailSender } from '../services/email';
import {
  acceptFamilyInvite,
  cancelFamilyInvite,
  changeFamilyInviteEmail,
  createFamilyInvite,
  listFamilyInvites,
  myFamilyInvites,
  peekFamilyInvite,
  resendFamilyInvite,
} from '../services/familyInvites';
import { limitInviteTries } from './invites';
import { rateLimitIpKey } from './demo';

const PEEK_LIMIT = 30;
const PEEK_WINDOW_MS = 60_000;
/** The safety-net list (asked on every idle app open) reuses a verified email this long instead of asking Clerk again. */
export const VERIFIED_EMAIL_TTL_MS = 5 * 60_000;
const VERIFIED_EMAIL_CACHE_MAX = 1000;

/** Family invites by emailed link: the daycare's routes and the parent's accept routes. The email sender and the verified-email lookup are injectable. */
export function familyInviteRoutes(opts: { email?: EmailSender; fetchVerifiedEmail?: VerifiedEmailFetcher } = {}) {
  const r = new Hono<AppEnv>();

  // Per user, in this Worker's memory: the verified email and when it was looked up. Only the safety-net list reads it;
  // accepting an invite always asks Clerk afresh (and refreshes the entry).
  const emailCache = new Map<string, { email: string | null; at: number }>();

  async function verifiedEmail(c: { env: AppEnv['Bindings']; var: AppEnv['Variables'] }, o: { cached?: boolean } = {}): Promise<string | null> {
    const userId = c.var.userId;
    const now = Date.now();
    const hit = emailCache.get(userId);
    if (o.cached && hit && now - hit.at < VERIFIED_EMAIL_TTL_MS) return hit.email;
    let email: string | null;
    try {
      email = await (opts.fetchVerifiedEmail ?? clerkVerifiedEmail(c.env))(userId);
    } catch {
      throw apiError('INTERNAL', "We couldn't check your email just now. Please try again.");
    }
    emailCache.delete(userId);
    if (emailCache.size >= VERIFIED_EMAIL_CACHE_MAX) emailCache.delete(emailCache.keys().next().value!);
    emailCache.set(userId, { email, at: now });
    return email;
  }

  // ---- the daycare's side (admins of an approved daycare) ----

  r.post('/orgs/:id/family-invites', forbidNanny, async (c) => {
    const body = FamilyInviteBody.parse(await readJson(c));
    const invite = await createFamilyInvite(c.env, opts.email ?? cloudflareSender(c.env), c.var.userId, c.req.param('id'), body, Date.now());
    return c.json({ invite }, 201);
  });

  r.get('/orgs/:id/family-invites', async (c) => c.json(await listFamilyInvites(c.env, c.var.userId, c.req.param('id'), Date.now())));

  r.post('/family-invites/:id/resend', forbidNanny, async (c) =>
    c.json({ invite: await resendFamilyInvite(c.env, opts.email ?? cloudflareSender(c.env), c.var.userId, c.req.param('id'), Date.now()) }),
  );

  r.put('/family-invites/:id/email', forbidNanny, async (c) => {
    const { email } = FamilyInviteEmailBody.parse(await readJson(c));
    return c.json({ invite: await changeFamilyInviteEmail(c.env, opts.email ?? cloudflareSender(c.env), c.var.userId, c.req.param('id'), email, Date.now()) });
  });

  r.post('/family-invites/:id/cancel', forbidNanny, async (c) =>
    c.json({ invite: await cancelFamilyInvite(c.env, c.var.userId, c.req.param('id'), Date.now()) }),
  );

  // ---- the parent's side ----

  // The safety net: open invites for the signed-in parent's verified email.
  r.get('/family-invites/mine', forbidNanny, async (c) => c.json(await myFamilyInvites(c.env, await verifiedEmail(c, { cached: true }), Date.now())));

  // Public (in PUBLIC_PATHS): what the emailed link is for, before sign-in. Per-IP rate limit; the token is the secret.
  r.post('/family-invites/peek', async (c) => {
    const ip = rateLimitIpKey(c.req.header('CF-Connecting-IP') || 'unknown');
    if (!(await hitRateLimit(c.env, `invite-peek:${ip}`, PEEK_LIMIT, PEEK_WINDOW_MS))) {
      throw apiError('RATE_LIMITED', 'Too many tries. Please wait a minute and try again.');
    }
    const { token } = FamilyInvitePeekBody.parse(await readJson(c));
    return c.json(await peekFamilyInvite(c.env, token, Date.now()));
  });

  r.post('/family-invites/accept', forbidNanny, async (c) => {
    await limitInviteTries(c.env, c.var.userId);
    const body = FamilyInviteAcceptBody.parse(await readJson(c));
    const out = await acceptFamilyInvite(c.env, c.var.userId, await verifiedEmail(c), body, Date.now());
    return c.json({ ok: true, ...out });
  });

  return r;
}
