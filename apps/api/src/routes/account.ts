// DELETE /api/me: a person erases their own account and everything in it (Google Play's account-deletion rule).
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { forbidDemo } from '../auth/demo';
import { apiError } from '../http';
import { clerkAdmin as defaultClerkAdmin, type ClerkAdmin } from '../auth/clerkAdmin';
import { napster as napsterClient } from '../napster/client';
import { defaultNapsterDeleteSession, type NapsterSessionDeleter } from '../napster/sessions';
import { defaultAuthUserDeleter, eraseAccount, type AuthUserDeleter, type AvatarDeleter } from '../services/erase';

export function accountRoutes(
  opts: { napsterDeleteSession?: NapsterSessionDeleter; napster?: AvatarDeleter; deleteAuthUser?: AuthUserDeleter; clerkAdmin?: ClerkAdmin } = {},
) {
  const r = new Hono<AppEnv>();

  // The shared demo accounts can't be deleted (forbidDemo). The body must say {"confirm":"DELETE"}, so a stray
  // request can't erase anyone.
  r.delete('/me', forbidDemo, async (c) => {
    // A shared classroom tablet acting for a teacher must not erase the tablet's own account.
    if (c.var.actingUserId) throw apiError('FORBIDDEN', 'Sign in on your own device to delete your account');
    const body = (await c.req.json().catch(() => null)) as { confirm?: unknown } | null;
    if (body?.confirm !== 'DELETE') throw apiError('INVALID', 'Send {"confirm":"DELETE"} to delete your account');
    await eraseAccount(c.env, c.var.userId, {
      deleteRemoteSession: opts.napsterDeleteSession ?? defaultNapsterDeleteSession(c.env),
      avatarNapster: opts.napster ?? napsterClient(c.env.NAPSTER_API_KEY),
      deleteAuthUser: opts.deleteAuthUser ?? defaultAuthUserDeleter(c.env),
      clerkAdmin: opts.clerkAdmin ?? defaultClerkAdmin(c.env),
    });
    return c.json({ ok: true });
  });

  return r;
}
