import { HTTPException } from 'hono/http-exception';
import type { ErrorHandler, NotFoundHandler } from 'hono';
import { ZodError } from 'zod';
import type { AppEnv } from './env';
import { recordOps } from './services/ops';

export const ERROR_STATUS = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID: 400,
  SESSION_ACTIVE: 409,
  AVATARS_BUSY: 503,
  RESTING: 503,
  DEMO_READ_ONLY: 403,
  INVITE_INVALID: 400,
  PIN_LOCKED: 429,
  /** The shared tablet's device id is not registered to this org (any more): the app must set the tablet up again. */
  DEVICE_UNKNOWN: 403,
  RATE_LIMITED: 429,
  /** A parent rule (quiet hours, calls per day) says not now. */
  QUIET_HOURS: 409,
  DAILY_LIMIT: 409,
  NO_SUBSCRIPTION: 402,
  OUT_OF_MINUTES: 402,
  /** The 3 free test calls for this build of the avatar are used: the parent can approve it now. */
  TEST_CALLS_USED: 409,
  CONFIRM_REQUIRED: 400,
  ACCOUNT_SUSPENDED: 403,
  CALLS_PAUSED: 503,
  FAMILY_CALLS_PAUSED: 403,
  AVATAR_DISABLED: 409,
  FAMILY_DAILY_CAP: 409,
  DAYCARE_NOT_APPROVED: 403,
  DEMO_MINUTES_USED: 402,
  INVITE_WRONG_EMAIL: 403,
  INTERNAL: 502, // deliberate upstream (Napster) failure; unhandled errors use 500 in onError
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export type ErrorBody = { error: { code: ErrorCode; message: string } };

function jsonResponse(code: ErrorCode, message: string): Response {
  const body: ErrorBody = { error: { code, message } };
  return new Response(JSON.stringify(body), {
    status: ERROR_STATUS[code],
    headers: { 'content-type': 'application/json; charset=UTF-8' },
  });
}

export function apiError(code: ErrorCode, message: string): HTTPException {
  return new HTTPException(ERROR_STATUS[code], { res: jsonResponse(code, message), message });
}

/** Parsed JSON body, or INVALID. */
export async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw apiError('INVALID', 'Invalid JSON body');
  }
}

export const onError: ErrorHandler<AppEnv> = (err, c) => {
  if (err instanceof ZodError) {
    return jsonResponse('INVALID', err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  }
  if (err instanceof HTTPException) {
    if (err.res) return err.res;
    const code: ErrorCode =
      err.status === 401 ? 'UNAUTHENTICATED' : err.status === 403 ? 'FORBIDDEN' : err.status === 404 ? 'NOT_FOUND' : 'INVALID';
    return jsonResponse(code, err.message || code);
  }
  console.error(err);
  // Record the failure (kind and route only: never the message, which may hold request data). Never changes the response.
  try {
    const rec = recordOps(c.env, { source: 'api', kind: 'unhandled', statusCode: 500, route: c.req.routePath });
    try {
      c.executionCtx.waitUntil(rec);
    } catch {
      void rec;
    }
  } catch {
    /* recording never breaks the error response */
  }
  return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Something went wrong' } }), {
    status: 500,
    headers: { 'content-type': 'application/json; charset=UTF-8' },
  });
};

export const onNotFound: NotFoundHandler<AppEnv> = () => jsonResponse('NOT_FOUND', 'Not found');
