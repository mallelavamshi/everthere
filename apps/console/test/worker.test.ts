// @vitest-environment node
import { describe, it, expect } from 'vitest';
import worker, { type ConsoleEnv } from '../src/worker';

function makeEnv() {
  const seen: { api: Request[]; assets: Request[] } = { api: [], assets: [] };
  const env = {
    OWNER_API: { fetch: async (r: Request) => (seen.api.push(r), new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } })) },
    ASSETS: { fetch: async (r: Request) => (seen.assets.push(r), new Response('<html></html>', { headers: { 'content-type': 'text/html' } })) },
  } as unknown as ConsoleEnv;
  return { env, seen };
}

describe('console worker', () => {
  it('forwards /owner-api/me to the binding as /owner/me with the Access header', async () => {
    const { env, seen } = makeEnv();
    const res = await worker.fetch(
      new Request('https://console.test/owner-api/me?x=1', { headers: { 'Cf-Access-Jwt-Assertion': 'tok' } }),
      env,
    );
    expect(res.status).toBe(200);
    expect(seen.api).toHaveLength(1);
    const forwarded = seen.api[0]!;
    expect(new URL(forwarded.url).pathname).toBe('/owner/me');
    expect(new URL(forwarded.url).search).toBe('?x=1');
    expect(forwarded.headers.get('Cf-Access-Jwt-Assertion')).toBe('tok');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(seen.assets).toHaveLength(0);
  });

  it('passes the body and method through on writes', async () => {
    const { env, seen } = makeEnv();
    await worker.fetch(new Request('https://console.test/owner-api/families/f1/suspend', { method: 'POST', body: '{"reason":"abcde"}' }), env);
    expect(seen.api[0]!.method).toBe('POST');
    expect(await seen.api[0]!.text()).toBe('{"reason":"abcde"}');
  });

  it('refuses methods other than GET/POST/PUT/DELETE/PATCH on the API path', async () => {
    const { env, seen } = makeEnv();
    const res = await worker.fetch(new Request('https://console.test/owner-api/me', { method: 'OPTIONS' }), env);
    expect(res.status).toBe(405);
    expect(seen.api).toHaveLength(0);
  });

  it('serves assets for /families, with security headers', async () => {
    const { env, seen } = makeEnv();
    const res = await worker.fetch(new Request('https://console.test/families'), env);
    expect(seen.assets).toHaveLength(1);
    expect(seen.api).toHaveLength(0);
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
  });
});
