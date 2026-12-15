export type Jwks = { keys: JsonWebKey[] };

export type AccessJwtOptions = { teamDomain: string; aud: string; now: number; jwks: () => Promise<Jwks> };

const SKEW_S = 60;
const JWKS_TTL_MS = 10 * 60 * 1000;

function b64uToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parsePart(s: string): Record<string, unknown> {
  const v: unknown = JSON.parse(new TextDecoder().decode(b64uToBytes(s)));
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('bad token part');
  return v as Record<string, unknown>;
}

/** Verifies a Cloudflare Access JWT (RS256) and returns the signed-in email, lowercased. Throws on any failure. */
export async function verifyAccessJwt(token: string, o: AccessJwtOptions): Promise<{ email: string }> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const [h, p, s] = parts as [string, string, string];
  const header = parsePart(h);
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new Error('bad header');
  const jwk = (await o.jwks()).keys.find((k) => (k as { kid?: string }).kid === header.kid);
  if (!jwk) throw new Error('unknown kid');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64uToBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error('bad signature');

  const c = parsePart(p);
  if (c.iss !== `https://${o.teamDomain}`) throw new Error('bad iss');
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!aud.includes(o.aud)) throw new Error('bad aud');
  const nowS = Math.floor(o.now / 1000);
  if (typeof c.exp !== 'number' || c.exp <= nowS) throw new Error('expired');
  if (c.nbf !== undefined && (typeof c.nbf !== 'number' || c.nbf > nowS + SKEW_S)) throw new Error('not yet valid');
  if (typeof c.email !== 'string' || !c.email) throw new Error('no email');
  return { email: c.email.toLowerCase() };
}

let cache: { domain: string; at: number; jwks: Jwks } | null = null;

/** Access signing keys for a team, cached per isolate for 10 minutes. */
export async function accessJwks(teamDomain: string): Promise<Jwks> {
  if (cache && cache.domain === teamDomain && Date.now() - cache.at < JWKS_TTL_MS) return cache.jwks;
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`certs fetch failed: ${res.status}`);
  const jwks = (await res.json()) as Jwks;
  if (!Array.isArray(jwks.keys)) throw new Error('bad certs body');
  cache = { domain: teamDomain, at: Date.now(), jwks };
  return jwks;
}
