import { FAMILY_CALL_SQL } from '../lib/familyCall';
import type { Context } from 'hono';
import type { AppEnv, Env } from '../env';
import { sendPush, type FcmDeps, type PushPayload } from '../lib/fcm';
import { recordOps, recordPushCounts } from './ops';

export type PushMessage = PushPayload;
export type PushEnv = Pick<Env, 'DB' | 'FCM_SERVICE_ACCOUNT'>;
/** Push to every device of these users. Injectable in createApp (`push`); the default is notifyUsers. */
export type PushSender = (env: PushEnv, userIds: string[], msg: PushMessage) => Promise<void>;
/** A hook's handle on push: recipients and message only. Never throws. */
export type Notify = (userIds: string[], msg: PushMessage) => Promise<void>;

/** Every push carries the app name as its title; the line itself is the body. */
export const PUSH_TITLE = 'EverThere';
export const AVATAR_READY_BODY = 'Your avatar is ready. Try a test call.';
export const callStartedBody = (caregiver: string, child: string): string => `${caregiver} started a call with ${child}`;

let warnedNoFcm = false;

/**
 * Looks up the users' push tokens, sends, and deletes the tokens FCM reports as gone. A quiet no-op (logged once per
 * isolate) without FCM_SERVICE_ACCOUNT. Never throws, and never logs a token or the service account.
 */
export async function notifyUsers(env: PushEnv, userIds: string[], msg: PushMessage, deps: FcmDeps = {}): Promise<void> {
  if (!env.FCM_SERVICE_ACCOUNT) {
    if (!warnedNoFcm) {
      warnedNoFcm = true;
      console.log('push: FCM_SERVICE_ACCOUNT is not set; push notifications are off');
    }
    return;
  }
  const ids = [...new Set(userIds)].filter(Boolean);
  if (!ids.length) return;
  try {
    const { results } = await env.DB
      .prepare(`SELECT token FROM push_token WHERE user_id IN (${ids.map(() => '?').join(',')})`)
      .bind(...ids)
      .all<{ token: string }>();
    const tokens = results.map((r) => r.token);
    if (!tokens.length) return;
    // Count each per-device send for the health page, without changing what sendPush returns.
    let sent = 0;
    let failed = 0;
    const real = deps.fetch ?? fetch;
    const counting: typeof fetch = async (input, init) => {
      const isSend = String(input instanceof Request ? input.url : input).includes('messages:send');
      try {
        const res = await real(input, init);
        if (isSend) res.ok ? sent++ : failed++;
        return res;
      } catch (e) {
        if (isSend) failed++;
        throw e;
      }
    };
    const { invalid } = await sendPush(env, tokens, msg, { ...deps, fetch: counting });
    await recordPushCounts(env, sent, failed);
    if (invalid.length) {
      await env.DB
        .prepare(`DELETE FROM push_token WHERE token IN (${invalid.map(() => '?').join(',')})`)
        .bind(...invalid)
        .run();
    }
  } catch (e) {
    console.error('push: notifyUsers failed', e instanceof Error ? e.message : 'error');
    await recordOps(env, { source: 'fcm', kind: 'send_failed', detail: e instanceof Error ? e.name : 'error' });
  }
}

/**
 * A Notify over `push` (default notifyUsers). With `defer` (a request's waitUntil), the send runs after the response;
 * without it, it is awaited. Either way errors are logged, never thrown.
 */
export function notifier(env: PushEnv, push: PushSender = notifyUsers, defer?: (p: Promise<unknown>) => void): Notify {
  return async (userIds, msg) => {
    const ids = [...new Set(userIds)].filter(Boolean);
    if (!ids.length) return;
    const p = Promise.resolve()
      .then(() => push(env, ids, msg))
      .catch((e) => console.error('push: send failed', e instanceof Error ? e.message : 'error'));
    if (defer) defer(p);
    else await p;
  };
}

/** The request's waitUntil, or undefined where there is no ExecutionContext (tests: the work is awaited inline). */
export function waitUntilOf(c: Context<AppEnv>): ((p: Promise<unknown>) => void) | undefined {
  try {
    const ctx = c.executionCtx;
    return (p) => ctx.waitUntil(p);
  } catch {
    return undefined;
  }
}

/** Notify for a request handler: sends after the response (waitUntil) so a push never slows or breaks it. */
export const requestNotifier = (c: Context<AppEnv>, push?: PushSender): Notify => notifier(c.env, push, waitUntilOf(c));

/** Runs `work` after the response (or inline without an ExecutionContext); errors are logged, never thrown. */
export async function afterResponse(c: Context<AppEnv>, work: () => Promise<unknown>): Promise<void> {
  const p = Promise.resolve()
    .then(work)
    .catch((e) => console.error('push: background work failed', e instanceof Error ? e.message : 'error'));
  const defer = waitUntilOf(c);
  if (defer) defer(p);
  else await p;
}

/**
 * "{caregiver} started a call with {child}" to the child's parents: family calls only (no org, kind 'child'), only
 * when the child's notify_on_start is on (default on without a rules row), never to the person who started it.
 */
export async function notifyCallStarted(env: PushEnv, sessionId: string, notify: Notify): Promise<void> {
  const s = await env.DB
    .prepare(
      `SELECT s.caregiver_user_id, c.name AS child_name, c.family_id, u.name AS caregiver_name,
              COALESCE(r.notify_on_start, 1) AS notify_on_start
       FROM comfort_session s
       JOIN child c ON c.id = s.child_id
       LEFT JOIN user u ON u.id = s.caregiver_user_id
       LEFT JOIN child_rules r ON r.child_id = s.child_id
       WHERE s.id = ? AND s.kind = 'child' AND ${FAMILY_CALL_SQL}`,
    )
    .bind(sessionId)
    .first<{ caregiver_user_id: string; child_name: string; family_id: string; caregiver_name: string | null; notify_on_start: number }>();
  if (!s || s.notify_on_start !== 1) return;
  const { results } = await env.DB
    .prepare('SELECT DISTINCT user_id FROM family_member WHERE family_id = ? AND user_id != ?')
    .bind(s.family_id, s.caregiver_user_id)
    .all<{ user_id: string }>();
  if (!results.length) return;
  await notify(
    results.map((r) => r.user_id),
    {
      title: PUSH_TITLE,
      body: callStartedBody(s.caregiver_name?.trim() || 'Your caregiver', s.child_name),
      data: { route: '/parent', kind: 'call_started', sessionId },
    },
  );
}
