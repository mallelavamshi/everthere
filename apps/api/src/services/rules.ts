import { FAMILY_CALL_SQL } from '../lib/familyCall';
import type { ChildRulesView } from '@everthere/shared';
import type { Env } from '../env';
import { apiError } from '../http';
import { orgDayStart } from '../lib/orgTime';

type E = Pick<Env, 'DB'>;

type RulesRow = {
  max_call_min: number;
  calls_per_day: number | null;
  quiet_start: string | null;
  quiet_end: string | null;
  notify_on_start: number;
};

export const DEFAULT_RULES: ChildRulesView = { maxCallMin: 10, callsPerDay: 3, quietStart: null, quietEnd: null, notifyOnStart: true };

export async function loadRules(env: E, childId: string): Promise<ChildRulesView> {
  const r = await env.DB.prepare('SELECT * FROM child_rules WHERE child_id = ?').bind(childId).first<RulesRow>();
  if (!r) return { ...DEFAULT_RULES };
  return {
    maxCallMin: r.max_call_min as ChildRulesView['maxCallMin'],
    callsPerDay: r.calls_per_day as ChildRulesView['callsPerDay'],
    quietStart: r.quiet_start,
    quietEnd: r.quiet_end,
    notifyOnStart: r.notify_on_start === 1,
  };
}

export async function saveRules(env: E, childId: string, b: ChildRulesView): Promise<void> {
  await env.DB
    .prepare(
      `INSERT INTO child_rules (child_id, max_call_min, calls_per_day, quiet_start, quiet_end, notify_on_start)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (child_id) DO UPDATE SET max_call_min = excluded.max_call_min, calls_per_day = excluded.calls_per_day,
         quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, notify_on_start = excluded.notify_on_start`,
    )
    .bind(childId, b.maxCallMin, b.callsPerDay, b.quietStart, b.quietEnd, b.notifyOnStart ? 1 : 0)
    .run();
}

const toMin = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Local wall-clock minutes since midnight in `timezone`. */
export function localMinutes(timezone: string, ms: number): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return (get('hour') % 24) * 60 + get('minute');
}

/** In [start, end) on the local clock; the window may wrap midnight; start == end means no quiet hours. */
export function inQuietHours(start: string, end: string, timezone: string, ms: number): boolean {
  const s = toMin(start);
  const e = toMin(end);
  if (s === e) return false;
  const m = localMinutes(timezone, ms);
  return s < e ? m >= s && m < e : m >= s || m < e;
}

/**
 * Parent rules for a family call (never for a daycare teacher's). Throws QUIET_HOURS or DAILY_LIMIT; otherwise
 * returns the call length to freeze on the session.
 */
export async function assertRulesAllow(env: E, childId: string, now: number): Promise<{ maxCallMs: number }> {
  const child = await env.DB.prepare('SELECT name, timezone FROM child WHERE id = ?').bind(childId).first<{ name: string; timezone: string }>();
  const rules = await loadRules(env, childId);
  const maxCallMs = rules.maxCallMin * 60_000;
  if (!child) return { maxCallMs };
  const tz = child.timezone || 'UTC';
  if (rules.quietStart && rules.quietEnd && inQuietHours(rules.quietStart, rules.quietEnd, tz, now)) {
    throw apiError('QUIET_HOURS', `It's quiet hours for ${child.name} right now.`);
  }
  if (rules.callsPerDay != null) {
    // Family calls that actually started today (local day); daycare sessions and failed starts don't count.
    const row = await env.DB
      .prepare(
        `SELECT COUNT(*) AS n FROM comfort_session s
         WHERE s.child_id = ? AND ${FAMILY_CALL_SQL} AND s.kind = 'child' AND s.status != 'failed' AND s.started_at >= ? AND s.started_at <= ?`,
      )
      .bind(childId, orgDayStart(tz, now), now)
      .first<{ n: number }>();
    const n = row?.n ?? 0;
    if (n >= rules.callsPerDay) throw apiError('DAILY_LIMIT', `${child.name} has had ${n} calls today. That's the limit set at home.`);
  }
  return { maxCallMs };
}
