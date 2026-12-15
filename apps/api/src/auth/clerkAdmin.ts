import type { Env } from '../env';

/** The Clerk Backend API calls nanny logins need. Injectable (createApp({ clerkAdmin })) so tests never reach Clerk. */
export type ClerkAdmin = {
  createUser(b: { username: string; firstName: string; lastName?: string }): Promise<{ id: string }>;
  revokeSessions(userId: string): Promise<void>;
  deleteUser(userId: string): Promise<void>;
};

const CLERK_API = 'https://api.clerk.com/v1';

/** Clerk's error codes from a failed response, for logs (never the request body, which may hold a username). */
async function errorCodes(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { errors?: { code?: unknown }[] } | null;
  const codes = (body?.errors ?? []).map((e) => (typeof e.code === 'string' ? e.code : '?'));
  return codes.length ? codes.join(',') : 'no error code';
}

/** Production ClerkAdmin over the Clerk Backend API (Bearer CLERK_SECRET_KEY). Every call throws on a non-2xx. */
export function clerkAdmin(env: Pick<Env, 'CLERK_SECRET_KEY'>, fetchImpl: typeof fetch = fetch): ClerkAdmin {
  const call = (method: string, path: string, body?: unknown) =>
    fetchImpl(`${CLERK_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${env.CLERK_SECRET_KEY}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });

  return {
    async createUser({ username, firstName, lastName }) {
      const res = await call('POST', '/users', {
        username,
        first_name: firstName,
        ...(lastName ? { last_name: lastName } : {}),
        skip_password_requirement: true,
      });
      if (!res.ok) {
        // A 422 here usually means the Clerk instance does not have usernames turned on (Dashboard > User & authentication).
        throw new Error(`Clerk createUser failed (${res.status}: ${await errorCodes(res)})`);
      }
      const u = (await res.json().catch(() => ({}))) as { id?: unknown };
      if (typeof u.id !== 'string' || !u.id) throw new Error('Clerk createUser returned no id');
      return { id: u.id };
    },

    async revokeSessions(userId) {
      const q = new URLSearchParams({ user_id: userId, status: 'active', limit: '500' });
      const res = await call('GET', `/sessions?${q}`);
      if (!res.ok) throw new Error(`Clerk list sessions failed (${res.status}: ${await errorCodes(res)})`);
      const body = (await res.json().catch(() => null)) as unknown;
      // The endpoint returns a bare array; accept a { data } envelope too.
      const list = Array.isArray(body) ? body : Array.isArray((body as { data?: unknown })?.data) ? (body as { data: unknown[] }).data : null;
      if (!list) throw new Error('Clerk list sessions returned an unexpected body');
      for (const s of list as { id?: unknown }[]) {
        if (typeof s.id !== 'string' || !s.id) continue;
        const r = await call('POST', `/sessions/${encodeURIComponent(s.id)}/revoke`);
        // 404: already gone, which is what we want.
        if (!r.ok && r.status !== 404) {
          throw new Error(`Clerk revoke session failed (${r.status}: ${await errorCodes(r)})`);
        }
      }
    },

    async deleteUser(userId) {
      const res = await call('DELETE', `/users/${encodeURIComponent(userId)}`);
      if (!res.ok && res.status !== 404) throw new Error(`Clerk deleteUser failed (${res.status}: ${await errorCodes(res)})`);
    },
  };
}

/** The user's verified primary email (lowercase), or null when it has none or it is not verified. Injectable; never logs. */
export type VerifiedEmailFetcher = (userId: string) => Promise<string | null>;

/** Production fetcher: Clerk Backend API `GET /v1/users/:id`. Throws on a non-2xx; the response is never logged. */
export function clerkVerifiedEmail(env: Pick<Env, 'CLERK_SECRET_KEY'>, fetchImpl: typeof fetch = fetch): VerifiedEmailFetcher {
  return async (userId) => {
    const res = await fetchImpl(`${CLERK_API}/users/${encodeURIComponent(userId)}`, {
      headers: { Authorization: `Bearer ${env.CLERK_SECRET_KEY}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Clerk get user failed (${res.status}: ${await errorCodes(res)})`);
    const u = (await res.json().catch(() => null)) as {
      primary_email_address_id?: unknown;
      email_addresses?: { id?: unknown; email_address?: unknown; verification?: { status?: unknown } | null }[];
    } | null;
    const primary = (u?.email_addresses ?? []).find((e) => e.id === u?.primary_email_address_id);
    if (!primary || primary.verification?.status !== 'verified' || typeof primary.email_address !== 'string') return null;
    return primary.email_address.trim().toLowerCase() || null;
  };
}
