import type { Env } from '../env';

/**
 * Firebase Cloud Messaging (HTTP v1) from a Worker: an RS256 service-account JWT signed with WebCrypto is exchanged
 * for an OAuth access token (cached in module scope until a minute before it expires), then one POST per device token.
 * Never logs a device token or any part of the service account.
 */

export type PushPayload = { title: string; body: string; data?: Record<string, string> };
export type FcmDeps = {
  fetch?: typeof fetch;
  now?: () => number;
  /** Called once per token with whether that send succeeded (for counting). */
  onResult?: (ok: boolean) => void;
};

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const JWT_TTL_S = 3600;
/** Refresh this long before the access token's own expiry. */
const EARLY_REFRESH_MS = 60_000;

type ServiceAccount = { project_id: string; client_email: string; private_key: string };

let cached: { email: string; token: string; expiresAt: number } | null = null;

/** Tests only: forget the cached access token. */
export function resetFcmCache(): void {
  cached = null;
}

export function parseServiceAccount(raw: string | undefined): ServiceAccount {
  if (!raw) throw new Error('FCM_SERVICE_ACCOUNT is not set');
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new Error('FCM_SERVICE_ACCOUNT is not valid JSON');
  }
  const o = (v ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === 'string' && (o[k] as string).length > 0 ? (o[k] as string) : null);
  const project_id = str('project_id');
  const client_email = str('client_email');
  const private_key = str('private_key');
  if (!project_id || !client_email || !private_key) throw new Error('FCM_SERVICE_ACCOUNT lacks project_id, client_email or private_key');
  return { project_id, client_email, private_key };
}

const utf8 = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const b64urlJson = (v: unknown) => b64url(utf8.encode(JSON.stringify(v)));

function pemToPkcs8(pem: string): ArrayBuffer {
  // Secrets pasted through some shells keep the JSON's "\n" escapes literally.
  const body = pem
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export async function signServiceAccountJwt(sa: ServiceAccount, nowMs: number): Promise<string> {
  const key = await crypto.subtle.importKey('pkcs8', pemToPkcs8(sa.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const iat = Math.floor(nowMs / 1000);
  const unsigned = `${b64urlJson({ alg: 'RS256', typ: 'JWT' })}.${b64urlJson({
    iss: sa.client_email,
    sub: sa.client_email,
    aud: TOKEN_URL,
    scope: SCOPE,
    iat,
    exp: iat + JWT_TTL_S,
  })}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8.encode(unsigned));
  return `${unsigned}.${b64url(new Uint8Array(sig))}`;
}

async function accessToken(sa: ServiceAccount, f: typeof fetch, now: number): Promise<string> {
  if (cached && cached.email === sa.client_email && now < cached.expiresAt - EARLY_REFRESH_MS) return cached.token;
  const assertion = await signServiceAccountJwt(sa, now);
  const res = await f(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
  });
  if (!res.ok) throw new Error(`FCM token exchange failed: HTTP ${res.status}`);
  const j = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
  if (typeof j.access_token !== 'string' || !j.access_token) throw new Error('FCM token exchange returned no access_token');
  const ttlS = typeof j.expires_in === 'number' && j.expires_in > 0 ? j.expires_in : JWT_TTL_S;
  cached = { email: sa.client_email, token: j.access_token, expiresAt: now + ttlS * 1000 };
  return j.access_token;
}

type FcmErrorBody = {
  error?: {
    status?: string;
    message?: string;
    details?: Array<{ errorCode?: string; fieldViolations?: Array<{ field?: string }> }>;
  };
};

/**
 * Dead tokens only, judged by FCM's own error body: UNREGISTERED or SENDER_ID_MISMATCH, or NOT_FOUND /
 * INVALID_ARGUMENT that is about the token itself. A bare 404 is NOT enough: a wrong project_id also answers 404, and
 * must not wipe every token.
 */
function isInvalidToken(body: FcmErrorBody | null): boolean {
  const e = body?.error;
  if (!e) return false;
  const codes = (e.details ?? []).map((d) => d.errorCode);
  if (codes.includes('UNREGISTERED') || codes.includes('SENDER_ID_MISMATCH')) return true;
  const aboutToken =
    /registration token/i.test(e.message ?? '') ||
    (e.details ?? []).some((d) => (d.fieldViolations ?? []).some((v) => v.field === 'message.token'));
  if (!aboutToken) return false;
  return e.status === 'NOT_FOUND' || e.status === 'INVALID_ARGUMENT' || codes.includes('INVALID_ARGUMENT');
}

/**
 * Sends one notification to each token. Returns the tokens FCM reported as invalid (to be deleted). Throws only for
 * a missing or broken service account or a failed token exchange; per-token failures are logged and skipped.
 */
export async function sendPush(
  env: Pick<Env, 'FCM_SERVICE_ACCOUNT'>,
  tokens: string[],
  msg: PushPayload,
  deps: FcmDeps = {},
): Promise<{ invalid: string[] }> {
  if (!tokens.length) return { invalid: [] };
  const sa = parseServiceAccount(env.FCM_SERVICE_ACCOUNT);
  const f = deps.fetch ?? fetch;
  const now = (deps.now ?? Date.now)();
  const token = await accessToken(sa, f, now);
  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
  const invalid: string[] = [];
  await Promise.all(
    tokens.map(async (t) => {
      try {
        const res = await f(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: {
              token: t,
              notification: { title: msg.title, body: msg.body },
              ...(msg.data ? { data: msg.data } : {}),
              android: { priority: 'high' },
            },
          }),
        });
        if (res.ok) {
          deps.onResult?.(true);
          return;
        }
        deps.onResult?.(false);
        let body: FcmErrorBody | null = null;
        try {
          body = (await res.json()) as FcmErrorBody;
        } catch {
          /* not JSON */
        }
        if (isInvalidToken(body)) {
          invalid.push(t);
          return;
        }
        // A rejected access token: drop the cache so the next send fetches a fresh one.
        if (res.status === 401) cached = null;
        console.warn('fcm: send failed', res.status, body?.error?.status ?? '');
      } catch (e) {
        deps.onResult?.(false);
        console.warn('fcm: send error', e instanceof Error ? e.name : 'error');
      }
    }),
  );
  return { invalid };
}
