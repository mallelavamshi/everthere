import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../env';
import { escapeHtml } from '../services/email';
import { declineFamilyInviteByToken, isLiveDirectorToken, isLiveFamilyInviteToken, openFamilyInvite } from '../services/familyInvites';

const PLAY_URL = 'https://play.google.com/store/apps/details?id=app.everthere';
const NO_STORE = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

const EXPIRED = 'This invite has expired. Ask the daycare to send a new one.';
const OPEN_ON_ANDROID = 'Open this email on your Android phone to join.';
const NOT_ME = "Thanks. We won't use this email again for this invite.";

/** A small mobile-friendly page. No scripts. `formHtml` is trusted markup built by the caller (escaped values only). */
function page(message: string, status = 200, formHtml = ''): Response {
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex"><title>EverThere</title>` +
    `<style>body{font-family:system-ui,sans-serif;margin:0;padding:48px 24px;text-align:center;color:#222}` +
    `h1{font-size:1.4rem;margin:0 0 16px}p{font-size:1.1rem;line-height:1.5;max-width:28rem;margin:0 auto}</style></head>` +
    `<body><h1>EverThere</h1><p>${escapeHtml(message)}</p>${formHtml}</body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...NO_STORE } });
}

const isAndroid = (c: Context<AppEnv>): boolean => /android/i.test(c.req.header('User-Agent') ?? '');

/** Send an Android phone to Google Play; the Play referrer carries the invite to the app's first launch. */
const toPlay = (referrer: string): Response =>
  new Response(null, { status: 302, headers: { Location: `${PLAY_URL}&referrer=${encodeURIComponent(referrer)}`, ...NO_STORE } });

/** The pages behind the emailed links, plus the Android App Links file. Outside /api, so no sign-in. */
export const linkRoutes = new Hono<AppEnv>();

// The director's link (7.1) is more specific than /i/:token, so it is registered first.
linkRoutes.get('/i/d/:token', async (c) => {
  const token = c.req.param('token');
  if (!(await isLiveDirectorToken(c.env, token, Date.now()))) return page(EXPIRED, 410);
  return isAndroid(c) ? toPlay(`director=${token}`) : page(OPEN_ON_ANDROID);
});

/** The "This wasn't meant for me" confirm page. A GET never cancels (mail scanners follow links): the button posts. */
async function notMePage(c: Context<AppEnv>, token: string): Promise<Response> {
  if (!(await isLiveFamilyInviteToken(c.env, token, Date.now()))) return page(EXPIRED, 410);
  const form = `<form method="post" action="/n/${escapeHtml(encodeURIComponent(token))}"><button type="submit" style="margin-top:24px;padding:12px 24px;font-size:1.1rem">Yes, this wasn't meant for me</button></form>`;
  return page('Was this invite not meant for you?', 200, form);
}
const declinePage = async (c: Context<AppEnv>, token: string): Promise<Response> =>
  (await declineFamilyInviteByToken(c.env, token, Date.now())).kind === 'cancelled' ? page(NOT_ME) : page(EXPIRED, 410);

// The email's "not meant for me" link lives under /n/, outside the app's /i/ App Link filter, so it opens in the browser.
linkRoutes.get('/n/:token', (c) => notMePage(c, c.req.param('token')));
linkRoutes.post('/n/:token', (c) => declinePage(c, c.req.param('token')));

linkRoutes.get('/i/:token', async (c) => {
  const token = c.req.param('token');
  // Older emails linked here with ?not-me=1; still honoured (the confirm form now posts to /n/).
  if (c.req.query('not-me') === '1') return notMePage(c, token);
  if ((await openFamilyInvite(c.env, token, Date.now())).kind === 'expired') return page(EXPIRED, 410);
  return isAndroid(c) ? toPlay(`invite=${token}`) : page(OPEN_ON_ANDROID);
});

linkRoutes.post('/i/:token/not-me', (c) => declinePage(c, c.req.param('token')));

linkRoutes.get('/.well-known/assetlinks.json', (c) => {
  const fingerprint = c.env.ANDROID_CERT_SHA256?.trim();
  if (!fingerprint) return c.notFound();
  return c.json(
    [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: 'app.everthere', sha256_cert_fingerprints: [fingerprint] },
      },
    ],
    200,
    { 'Cache-Control': 'public, max-age=3600' },
  );
});
