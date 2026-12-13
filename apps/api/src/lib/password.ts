// PBKDF2-SHA256 secrets (staff PINs, nanny passwords), stored as `pbkdf2$<iterations>$<saltB64>$<hashB64>`.

/** 100k is also the most PBKDF2 iterations the Workers runtime allows. */
export const PBKDF2_ITERATIONS = 100_000;

export const b64 = (buf: ArrayBuffer | Uint8Array): string => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
export const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));

async function derive(secret: string, salt: Uint8Array, iterations: number): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** A fresh salted hash of `secret`. */
export async function pbkdf2Hash(secret: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(secret, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

/** Constant-time check of `secret` against a stored hash. False (never a throw) for a malformed stored value. */
export async function pbkdf2Verify(secret: string, stored: string): Promise<boolean> {
  const [scheme, iters, salt, hash, extra] = stored.split('$');
  if (scheme !== 'pbkdf2' || !iters || !salt || !hash || extra !== undefined) return false;
  const n = Number(iters);
  if (!Number.isInteger(n) || n < 1 || n > PBKDF2_ITERATIONS) return false;
  try {
    const got = new Uint8Array(await derive(secret, unb64(salt), n));
    return timingSafeEqual(got, unb64(hash));
  } catch {
    return false;
  }
}

export const hashPassword = (pw: string): Promise<string> => pbkdf2Hash(pw);
export const verifyPassword = (pw: string, stored: string): Promise<boolean> => pbkdf2Verify(pw, stored);
