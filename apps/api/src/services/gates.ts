import { LIMITS } from '@everthere/shared';
import type { Env } from '../env';
import { apiError } from '../http';
import { getSetting } from './platform';

type E = Pick<Env, 'DB'>;

/**
 * True when the user is suspended, or is a parent or nanny of a suspended family. A teacher is checked on their own
 * account only: a suspended daycare is the owner console's org action, not a user suspension.
 */
export async function isSuspended(env: E, userId: string): Promise<boolean> {
  const row = await env.DB
    .prepare(
      `SELECT 1 AS hit FROM user WHERE id = ?1 AND suspended_at IS NOT NULL
       UNION ALL
       SELECT 1 FROM family_member fm JOIN family f ON f.id = fm.family_id WHERE fm.user_id = ?1 AND f.suspended_at IS NOT NULL
       UNION ALL
       SELECT 1 FROM nanny_login nl JOIN family f ON f.id = nl.family_id WHERE nl.user_id = ?1 AND f.suspended_at IS NOT NULL
       LIMIT 1`,
    )
    .bind(userId)
    .first();
  return row != null;
}

export type CallGateInput = {
  /** Null for an avatar's own test call (no child yet). */
  childId: string | null;
  avatarId: string;
  orgId: string | null;
  familyCall: boolean;
  kind: 'child' | 'test';
  now: number;
};

const DAY_MS = 86_400_000;

/** Seconds of today's (UTC) child calls for a family; a live call counts from its start to `now`, at most one call's maximum. */
async function usedSecondsToday(env: E, familyId: string, now: number): Promise<number> {
  const row = await env.DB
    .prepare(
      `SELECT COALESCE(SUM(
         CASE WHEN s.ended_at IS NULL THEN MIN(MAX(? - s.started_at, 0) / 1000, ?) ELSE COALESCE(s.duration_s, 0) END
       ), 0) AS secs
       FROM comfort_session s JOIN child c ON c.id = s.child_id
       WHERE c.family_id = ? AND s.kind != 'test' AND s.status != 'failed' AND s.started_at >= ?`,
    )
    .bind(now, Math.floor(LIMITS.sessionMaxMs / 1000), familyId, Math.floor(now / DAY_MS) * DAY_MS)
    .first<{ secs: number }>();
  return row?.secs ?? 0;
}

/**
 * Refuses a call the platform has switched off, in a fixed order (see the messages below). Called before a call is
 * set up, for child calls and for an avatar's own test call (a test call skips the daily cap only).
 */
export async function assertCallAllowed(env: E, a: CallGateInput): Promise<void> {
  if (await getSetting(env, 'calls_paused')) {
    throw apiError('CALLS_PAUSED', 'Calls are paused for a short while. Please try again soon.');
  }
  if (a.orgId && !a.familyCall) {
    const org = await env.DB.prepare('SELECT status FROM org WHERE id = ?').bind(a.orgId).first<{ status: string }>();
    if (org?.status !== 'approved') throw apiError('DAYCARE_NOT_APPROVED', "This daycare can't start calls yet.");
  }
  const fam = a.childId
    ? await env.DB
        .prepare('SELECT f.id, f.suspended_at, f.calls_paused_at, f.daily_minutes_cap FROM child c JOIN family f ON f.id = c.family_id WHERE c.id = ?')
        .bind(a.childId)
        .first<{ id: string; suspended_at: number | null; calls_paused_at: number | null; daily_minutes_cap: number | null }>()
    : await env.DB
        .prepare(
          `SELECT f.id, f.suspended_at, f.calls_paused_at, f.daily_minutes_cap FROM avatar av
           JOIN family_member fm ON fm.user_id = av.user_id JOIN family f ON f.id = fm.family_id WHERE av.id = ? ORDER BY f.id LIMIT 1`,
        )
        .bind(a.avatarId)
        .first<{ id: string; suspended_at: number | null; calls_paused_at: number | null; daily_minutes_cap: number | null }>();
  if (fam?.suspended_at != null) throw apiError('ACCOUNT_SUSPENDED', 'This account is paused. Please contact support.');
  if (fam?.calls_paused_at != null) throw apiError('FAMILY_CALLS_PAUSED', 'Calls are paused on this account. Please contact support.');
  const av = await env.DB.prepare('SELECT disabled_at FROM avatar WHERE id = ?').bind(a.avatarId).first<{ disabled_at: number | null }>();
  if (av?.disabled_at != null) throw apiError('AVATAR_DISABLED', "This avatar isn't available right now.");
  if (a.kind === 'test' || !fam) return;
  const cap = fam.daily_minutes_cap ?? (await getSetting(env, 'family_daily_minutes_cap'));
  if (cap != null && (await usedSecondsToday(env, fam.id, a.now)) >= cap * 60) {
    throw apiError('FAMILY_DAILY_CAP', "Today's call time is used up. Calls can start again tomorrow.");
  }
}
