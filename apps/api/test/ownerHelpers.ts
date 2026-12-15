import type { Jwks } from '../src/owner/accessJwt';

export const TEST_TEAM = 'team.cloudflareaccess.com';
export const TEST_AUD = 'test-aud-tag';

const b64u = (b: ArrayBuffer | string): string => {
  const bytes = typeof b === 'string' ? new TextEncoder().encode(b) : new Uint8Array(b);
  let s = '';
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export type AccessKeys = { jwks: Jwks; mint: (claims?: Record<string, unknown>, o?: { kid?: string }) => Promise<string> };

/** A throwaway RS256 key pair plus a minter of Cloudflare-Access-shaped tokens. Test use only. */
export async function makeAccessKeys(kid = 'k1'): Promise<AccessKeys> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey & { kid?: string };
  pub.kid = kid;
  return {
    jwks: { keys: [pub] },
    async mint(claims = {}, o = {}) {
      const now = Math.floor(Date.now() / 1000);
      const payload = {
        iss: `https://${TEST_TEAM}`,
        aud: [TEST_AUD],
        email: 'someone@example.com',
        iat: now,
        nbf: now - 5,
        exp: now + 600,
        ...claims,
      };
      const head = b64u(JSON.stringify({ alg: 'RS256', kid: o.kid ?? kid, typ: 'JWT' }));
      const body = b64u(JSON.stringify(payload));
      const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(`${head}.${body}`));
      return `${head}.${body}.${b64u(sig)}`;
    },
  };
}
