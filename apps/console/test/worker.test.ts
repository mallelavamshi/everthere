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

  it('refuses a change sent from another site, and lets the console own pages through', async () => {
    const { env, seen } = makeEnv();
    const post = (headers: Record<string, string>, method = 'POST') =>
      worker.fetch(new Request('https://console.test/owner-api/families/f1/grant-minutes', { method, headers, body: '{"minutes":5}' }), env);
    for (const headers of <Record<string, string>[]>[
      { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.test' },
      { 'Sec-Fetch-Site': 'same-site', Origin: 'https://other.console.test' },
      { 'Sec-Fetch-Site': 'none' },
    ]) {
      const res = await post(headers);
      expect(res.status).toBe(403);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(await res.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'Changes can only be made from the console itself. Open the console and try again.' } });
    }
    expect((await post({ 'Sec-Fetch-Site': 'cross-site' }, 'DELETE')).status).toBe(403);
    expect(seen.api).toHaveLength(0);

    expect((await post({ 'Sec-Fetch-Site': 'same-origin', Origin: 'https://console.test' })).status).toBe(200);
    expect((await post({ Origin: 'https://console.test' })).status).toBe(200); // older browser: no Sec-Fetch-Site
    expect((await post({})).status).toBe(200);
    expect(seen.api).toHaveLength(3);
    // Reads are never refused here (a link to a console page is fine).
    const read = await worker.fetch(new Request('https://console.test/owner-api/me', { headers: { 'Sec-Fetch-Site': 'cross-site' } }), env);
    expect(read.status).toBe(200);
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

  it('forwards a bare /owner-api to /owner', async () => {
    const { env, seen } = makeEnv();
    await worker.fetch(new Request('https://console.test/owner-api'), env);
    expect(new URL(seen.api[0]!.url).pathname).toBe('/owner');
  });

  it('sends /owner-apix to assets, not the API', async () => {
    const { env, seen } = makeEnv();
    await worker.fetch(new Request('https://console.test/owner-apix'), env);
    expect(seen.api).toHaveLength(0);
    expect(seen.assets).toHaveLength(1);
  });

  it('returns a 502 JSON error when the binding fails', async () => {
    const { env } = makeEnv();
    (env as unknown as { OWNER_API: { fetch: () => never } }).OWNER_API = { fetch: () => { throw new Error('down'); } };
    const res = await worker.fetch(new Request('https://console.test/owner-api/me'), env);
    expect(res.status).toBe(502);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: { code: 'UPSTREAM', message: "The console couldn't reach the service. Try again in a minute." } });
  });

  it('marks the 405 no-store and sets base-uri and form-action in the CSP', async () => {
    const { env } = makeEnv();
    const res = await worker.fetch(new Request('https://console.test/owner-api/me', { method: 'OPTIONS' }), env);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const page = await worker.fetch(new Request('https://console.test/'), env);
    const csp = page.headers.get('Content-Security-Policy')!;
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
  });
});
