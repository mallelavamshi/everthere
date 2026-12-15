import { createClerkClient, verifyToken } from '@clerk/backend';
import type { MiddlewareHandler } from 'hono';
import { db } from '../db/client';
import * as schema from '../db/schema';
import { eq } from 'drizzle-orm';
import { apiError } from '../http';
import type { AppEnv, Env } from '../env';
import { isSuspended } from '../services/gates';

/** `iat`: issued-at, in seconds (JWT). */
export type Claims = { sub: string; email?: string; name?: string; iat?: number };
export type Verifier = (token: string) => Promise<Claims>;

/**
 * Production verifier: validates a Clerk session JWT with the secret key.
 * The top-level `verifyToken` exported by @clerk/backend 3.x RESOLVES TO THE JWT PAYLOAD and THROWS on failure
 * (verified on a real session token in the Task 4 device spike). The internal `tokens/verify` variant returns
 * `{data}`/`{errors}` instead; both shapes are accepted so a refactor between them cannot silently lock everyone out.
 * CLERK_AUTHORIZED_PARTIES (optional, comma-separated) restricts the token's `azp`.
 */
export async function clerkVerify(token: string, env: Env, verify: typeof verifyToken = verifyToken): Promise<Claims> {
  const authorizedParties = env.CLERK_AUTHORIZED_PARTIES?.split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const res = await verify(token, {
    secretKey: env.CLERK_SECRET_KEY,
    ...(authorizedParties?.length ? { authorizedParties } : {}),
  });
  const r = res as unknown as { errors?: unknown; data?: unknown; sub?: unknown };
  if (r.errors) throw new Error('invalid token');
  const data = (r.data !== undefined && r.sub === undefined ? r.data : r) as { sub?: unknown; email?: unknown; name?: unknown; iat?: unknown } | undefined;
  if (!data || typeof data.sub !== 'string' || !data.sub) throw new Error('invalid token');
  const extra = data;
  return {
    sub: data.sub,
    email: typeof extra.email === 'string' ? extra.email : undefined,
    name: typeof extra.name === 'string' ? extra.name : undefined,
    iat: typeof extra.iat === 'number' && Number.isFinite(extra.iat) ? extra.iat : undefined,
  };
}

export type Profile = { name: string; email: string };
export type ProfileFetcher = (userId: string) => Promise<Profile>;

/** Production profile fetch: Clerk Backend API. */
async function clerkFetchProfile(userId: string, env: Env): Promise<Profile> {
  const u = await createClerkClient({ secretKey: env.CLERK_SECRET_KEY }).users.getUser(userId);
  const email =
    u.emailAddresses.find((e) => e.id === u.primaryEmailAddressId)?.emailAddress ?? u.emailAddresses[0]?.emailAddress ?? '';
  const name = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
  return { name, email };
}

const PLACEHOLDER_NAME = 'New user';
const PLACEHOLDER_EMAIL_SUFFIX = '@unknown.invalid';
const hasPlaceholderEmail = (email: string) => email.endsWith(PLACEHOLDER_EMAIL_SUFFIX);

async function tryFetch(env: Env, sub: string, fetchProfile?: ProfileFetcher): Promise<Partial<Profile>> {
  try {
    const p = await (fetchProfile ?? ((id: string) => clerkFetchProfile(id, env)))(sub);
    return { name: p.name?.trim() || undefined, email: p.email || undefined };
  } catch {
    return {};
  }
}

export type AuthUser = {
  user: schema.UserRow;
  /** Nanny logins only: when her password last changed or she was removed (ms); tokens issued before are refused. */
  nannyPasswordChangedAt: number | null;
};

/**
 * Create the user row on first sight (profile fetched then). An existing row that still holds
 * placeholder identity gets one profile retry per request; failure leaves it unchanged.
 * The same lookup (one PK read, nanny_login joined on its PK) returns a nanny's password_changed_at.
 */
export async function upsertUser(env: Env, claims: Claims, fetchProfile?: ProfileFetcher): Promise<AuthUser> {
  const d = db(env);
  const [found] = await d
    .select({ user: schema.user, changedAt: schema.nannyLogin.passwordChangedAt })
    .from(schema.user)
    .leftJoin(schema.nannyLogin, eq(schema.nannyLogin.userId, schema.user.id))
    .where(eq(schema.user.id, claims.sub));
  const existing = found?.user;
  const nannyPasswordChangedAt = found?.changedAt ?? null;
  if (existing) {
    const stale = existing.name === PLACEHOLDER_NAME || hasPlaceholderEmail(existing.email);
    if (!stale) return { user: existing, nannyPasswordChangedAt };
    const p = await tryFetch(env, claims.sub, fetchProfile);
    const name = existing.name === PLACEHOLDER_NAME ? claims.name?.trim() || p.name : undefined;
    const email = hasPlaceholderEmail(existing.email) ? claims.email || p.email : undefined;
    if (!name && !email) return { user: existing, nannyPasswordChangedAt };
    const patch = { ...(name ? { name } : {}), ...(email ? { email } : {}) };
    await d.update(schema.user).set(patch).where(eq(schema.user.id, claims.sub));
    return { user: { ...existing, ...patch }, nannyPasswordChangedAt };
  }
  let name = claims.name?.trim() ?? '';
  let email = claims.email ?? '';
  if (!name || !email) {
    const p = await tryFetch(env, claims.sub, fetchProfile);
    name = name || p.name || '';
    email = email || p.email || '';
  }
  await d
    .insert(schema.user)
    .values({
      id: claims.sub,
      name: name || PLACEHOLDER_NAME,
      email: email || `${claims.sub}${PLACEHOLDER_EMAIL_SUFFIX}`,
      createdAt: Date.now(),
    })
    .onConflictDoNothing();
  const [row] = await d.select().from(schema.user).where(eq(schema.user.id, claims.sub));
  if (!row) throw new Error(`user row missing after insert: ${claims.sub}`);
  // A nanny's user row is written with her login, before she can hold any token, so a new row is never a nanny.
  return { user: row, nannyPasswordChangedAt: null };
}

/** Paths under /api that do not require a session. Everything else under /api/* is guarded. */
export const PUBLIC_PATHS: readonly string[] = ['/api/health', '/api/webhooks/napster', '/api/webhooks/revenuecat', '/api/demo/sign-in', '/api/nanny/sign-in', '/api/platform/status', '/api/family-invites/peek'];

/** Path prefixes under /api that skip Clerk. /api/admin/ authenticates with X-Admin-Token only (routes/admin.ts). */
export const PUBLIC_PREFIXES: readonly string[] = ['/api/admin/'];

export const isPublicPath = (path: string): boolean => PUBLIC_PATHS.includes(path) || PUBLIC_PREFIXES.some((p) => path.startsWith(p));

export function authMiddleware(verify?: Verifier, fetchProfile?: ProfileFetcher): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header('Authorization') ?? '';
    const m = /^Bearer\s+(.+)$/i.exec(header);
    if (!m) throw apiError('UNAUTHENTICATED', 'Sign in required');
    let claims: Claims;
    try {
      claims = await (verify ?? ((t: string) => clerkVerify(t, c.env)))(m[1]!);
      if (!claims.sub) throw new Error('no sub');
    } catch {
      throw apiError('UNAUTHENTICATED', 'Invalid or expired session');
    }
    const { user: me, nannyPasswordChangedAt } = await upsertUser(c.env, claims, fetchProfile);
    // Tokens are verified offline, so after a nanny's password reset or removal an already-issued token would keep
    // working until it expires: refuse any token issued (iat, seconds) before that moment. No iat: refused too.
    if (nannyPasswordChangedAt != null && (claims.iat == null || claims.iat * 1000 < nannyPasswordChangedAt)) {
      throw apiError('UNAUTHENTICATED', 'Invalid or expired session');
    }
    // A suspended user (or a member of a suspended family) can only see who they are and delete their account,
    // so the paused screen still works.
    const method = c.req.method;
    const exempt = c.req.path === '/api/me' && (method === 'GET' || method === 'DELETE');
    if (!exempt && (me.suspendedAt != null || (await isSuspended(c.env, me.id)))) {
      throw apiError('ACCOUNT_SUSPENDED', 'Your account is paused. Please contact support.');
    }
    c.set('userId', me.id);
    c.set('me', me);
    await next();
  };
}
