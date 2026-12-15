import { LIMITS } from '@everthere/shared';
import type { Env } from '../env';
import { apiError } from '../http';
import { newId } from '../lib/ids';

type E = Pick<Env, 'DB' | 'CREDIT_GUARD_PERIOD'>;

const DAY_MS = 86_400_000;

/** Start of the current UTC day, in ms. */
export const utcDayStart = (now = Date.now()): number => Math.floor(now / DAY_MS) * DAY_MS;

/**
 * SQL predicate (bind: caregiverUserId, dayStart) matching the child sessions that count toward the daily limit:
 * kind 'child', started since UTC midnight, by that caregiver. Failed starts (Napster refused, nothing spent) don't count.
 */
export const DAILY_COUNT_SQL = `SELECT COUNT(*) AS n FROM comfort_session
  WHERE caregiver_user_id = ? AND kind = 'child' AND started_at >= ? AND status != 'failed'`;

const resting = () => apiError('RESTING', 'The avatars are resting right now. Please try again later.');

type GuardRow = { capUsd: number; spentUsd: number; periodStart: number | null };

/** The one credit_guard read: cap, spend and (monthly mode) when the current month began. */
export async function readGuard(env: E): Promise<GuardRow> {
  const row = await env.DB
    .prepare('SELECT cap_usd, spent_usd, period_start FROM credit_guard WHERE id = 1')
    .first<{ cap_usd: number; spent_usd: number; period_start: number | null }>();
  return { capUsd: row?.cap_usd ?? LIMITS.creditCapUsd, spentUsd: row?.spent_usd ?? 0, periodStart: row?.period_start ?? null };
}

/** The share of the cap at which the owner is warned. */
export const WARN_SHARE = 0.8;

export const guardPeriod = (env: E): 'lifetime' | 'monthly' => (env.CREDIT_GUARD_PERIOD === 'monthly' ? 'monthly' : 'lifetime');

/** UTC month of `ms` as 'YYYY-MM'. */
export const monthKey = (ms: number): string => new Date(ms).toISOString().slice(0, 7);

const monthStart = (ms: number): number => {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};

/**
 * Monthly mode only: when the spend belongs to an earlier month, files it under that month in credit_guard_month and
 * starts this month from 0. Both writes are one batch, and the UPDATE only fires for the period_start that was read,
 * so racing rolls (and records) file one history row and never reset twice. The very first roll (no period_start yet)
 * just adopts the spend so far as this month's. Call before check/record and before building a recordIfChangedStmt batch.
 */
export async function rollMonthIfNeeded(env: E, now = Date.now()): Promise<void> {
  if (guardPeriod(env) !== 'monthly') return;
  const { periodStart } = await readGuard(env);
  const start = monthStart(now);
  if (periodStart !== null && periodStart >= start) return;
  if (periodStart === null) {
    await env.DB.prepare('UPDATE credit_guard SET period_start = ? WHERE id = 1 AND period_start IS NULL').bind(start).run();
    return;
  }
  await env.DB.batch([
    env.DB
      .prepare(
        `INSERT OR IGNORE INTO credit_guard_month (month, spent_usd, cap_usd)
         SELECT ?, spent_usd, cap_usd FROM credit_guard WHERE id = 1 AND period_start IS ?`,
      )
      .bind(monthKey(periodStart), periodStart),
    env.DB.prepare('UPDATE credit_guard SET spent_usd = 0, period_start = ? WHERE id = 1 AND period_start IS ?').bind(start, periodStart),
  ]);
}

async function overSpend(env: E): Promise<boolean> {
  const { capUsd, spentUsd } = await readGuard(env);
  return spentUsd >= capUsd;
}

/** Past months, newest first (at most 12). */
export async function guardHistory(env: E): Promise<{ month: string; spentUsd: number; capUsd: number }[]> {
  const { results } = await env.DB
    .prepare('SELECT month, spent_usd, cap_usd FROM credit_guard_month ORDER BY month DESC LIMIT 12')
    .all<{ month: string; spent_usd: number; cap_usd: number | null }>();
  return results.map((r) => ({ month: r.month, spentUsd: r.spent_usd, capUsd: r.cap_usd ?? LIMITS.creditCapUsd }));
}

/**
 * The spend cap for the health page (lifetime total, or this month's on production); warn at 80%. The first warning
 * of each UTC month also writes one cap_warning ops event.
 */
export async function guardStatus(
  env: E,
  now = Date.now(),
): Promise<{ capUsd: number; spentUsd: number; period: 'lifetime' | 'monthly'; warn: boolean; warnShare: number }> {
  await rollMonthIfNeeded(env, now);
  const { capUsd, spentUsd } = await readGuard(env);
  const warn = spentUsd >= WARN_SHARE * capUsd;
  if (warn) {
    try {
      // One statement: the NOT EXISTS check and the insert cannot interleave with another request's.
      await env.DB
        .prepare(
          `INSERT INTO ops_event (id, at, source, kind, detail)
           SELECT ?, ?, 'api', 'cap_warning', ?
           WHERE NOT EXISTS (SELECT 1 FROM ops_event WHERE kind = 'cap_warning' AND at >= ?)`,
        )
        .bind(newId(), now, `spent ${spentUsd.toFixed(2)} of ${capUsd.toFixed(2)} USD`, monthStart(now))
        .run();
    } catch (err) {
      console.error('creditGuard: could not record cap warning', err instanceof Error ? err.message : 'error');
    }
  }
  return { capUsd, spentUsd, period: guardPeriod(env), warn, warnShare: WARN_SHARE };
}

export async function dailyCount(env: E, userId: string, now = Date.now()): Promise<number> {
  const row = await env.DB.prepare(DAILY_COUNT_SQL).bind(userId, utcDayStart(now)).first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * Child sessions `userId` may start per UTC day: LIMITS.demoSessionsPerUserPerDay for demo accounts (shared by many
 * judges; the spend cap still guards money), else LIMITS.sessionsPerUserPerDay.
 */
export async function dailyLimitFor(env: E, userId: string): Promise<number> {
  const row = await env.DB.prepare('SELECT is_demo FROM user WHERE id = ?').bind(userId).first<{ is_demo: number }>();
  return row?.is_demo === 1 ? LIMITS.demoSessionsPerUserPerDay : LIMITS.sessionsPerUserPerDay;
}

/**
 * Throws RESTING when the global spend cap is reached, or (child sessions only) when `userId` has already started
 * their daily limit of child sessions (see dailyLimitFor) in the current UTC day. Test sessions check spend only.
 */
export async function check(env: E, userId: string, opts: { kind?: 'child' | 'test' } = {}, now = Date.now()): Promise<void> {
  await rollMonthIfNeeded(env, now);
  if (await overSpend(env)) throw resting();
  if ((opts.kind ?? 'child') === 'child' && (await dailyCount(env, userId, now)) >= (await dailyLimitFor(env, userId))) throw resting();
}

/** Adds a session's cost to the running total, atomically. Non-positive or non-finite costs are ignored. */
export async function record(env: E, costUsd: number, now = Date.now()): Promise<void> {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return;
  await rollMonthIfNeeded(env, now);
  await env.DB.prepare('UPDATE credit_guard SET spent_usd = spent_usd + ? WHERE id = 1').bind(costUsd).run();
}

/**
 * A statement that adds `costUsd` to the running total only when the statement run just before it in the same
 * `db.batch` changed exactly one row (SQLite `changes()`): idempotent cost recording guarded by a conditional
 * UPDATE. Null for non-positive or non-finite costs (nothing to record). Callers `await rollMonthIfNeeded` first.
 */
export function recordIfChangedStmt(env: E, costUsd: number): D1PreparedStatement | null {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return null;
  return env.DB.prepare('UPDATE credit_guard SET spent_usd = spent_usd + ? WHERE id = 1 AND changes() = 1').bind(costUsd);
}
