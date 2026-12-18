/** The owner console Worker: serves the built app and forwards /owner-api/* to the API's OwnerApi service binding. */
export type ConsoleEnv = {
  ASSETS: Fetcher;
  OWNER_API: Fetcher;
};

const API_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH']);

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob: https:",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function withSecurityHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  out.headers.set('X-Frame-Options', 'DENY');
  out.headers.set('Referrer-Policy', 'no-referrer');
  out.headers.set('X-Content-Type-Options', 'nosniff');
  out.headers.set('Content-Security-Policy', CSP);
  return out;
}

/**
 * A change (anything but GET) must come from the console's own pages: the browser says so with Sec-Fetch-Site
 * (same-origin, or no header at all from an older browser) or with an Origin equal to the console's. A form or script
 * on another site is refused here, before the Access cookie can carry it to the API.
 */
function fromConsole(req: Request, url: URL): boolean {
  if (req.method === 'GET') return true;
  const site = req.headers.get('Sec-Fetch-Site');
  return site === null || site === 'same-origin' || req.headers.get('Origin') === url.origin;
}

const json = (status: number, code: string, message: string) =>
  new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { 'content-type': 'application/json; charset=UTF-8', 'Cache-Control': 'no-store' },
  });

export default {
  async fetch(req: Request, env: ConsoleEnv): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/owner-api' || url.pathname.startsWith('/owner-api/')) {
      if (!API_METHODS.has(req.method)) return new Response('Method not allowed', { status: 405, headers: { 'Cache-Control': 'no-store' } });
      if (!fromConsole(req, url)) return json(403, 'FORBIDDEN', 'Changes can only be made from the console itself. Open the console and try again.');
      // Headers (including Cf-Access-Jwt-Assertion) and body pass through untouched; the API checks the token itself.
      url.pathname = url.pathname.replace(/^\/owner-api/, '/owner');
      let res: Response;
      try {
        res = await env.OWNER_API.fetch(new Request(url, req));
      } catch {
        return json(502, 'UPSTREAM', "The console couldn't reach the service. Try again in a minute.");
      }
      const out = new Response(res.body, res);
      out.headers.set('Cache-Control', 'no-store');
      return out;
    }
    return withSecurityHeaders(await env.ASSETS.fetch(req));
  },
};
