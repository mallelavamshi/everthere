import type { Env } from '../env';
import { newId } from '../lib/ids';

type E = Pick<Env, 'DB'>;

export type OpsSource = 'api' | 'napster' | 'clerk' | 'fcm' | 'revenuecat' | 'email' | 'cron' | 'access';
export const OPS_SOURCES: OpsSource[] = ['api', 'napster', 'clerk', 'fcm', 'revenuecat', 'email', 'cron', 'access'];

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
export const OPS_KEEP_MS = 30 * DAY_MS;
const DETAIL_MAX = 200;

/** Hourly push counters live in ops_event under these kinds; they are counts, not errors. */
export const PUSH_SENT = 'push_sent';
export const PUSH_FAILED = 'push_failed';

/** Writes one ops_event row. Never throws; `detail` is cut to 200 characters. Never put secrets or bodies in it. */
export async function recordOps(
  env: E,
  e: { source: OpsSource; kind: string; statusCode?: number; route?: string; detail?: string },
  now = Date.now(),
): Promise<void> {
  try {
    await env.DB
      .prepare('INSERT INTO ops_event (id, at, source, kind, status_code, route, detail) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(newId(), now, e.source, e.kind, e.statusCode ?? null, e.route ?? null, e.detail === undefined ? null : e.detail.slice(0, DETAIL_MAX))
      .run();
  } catch (err) {
    console.error('ops: could not record event', err instanceof Error ? err.message : 'error');
  }
}

/**
 * Runs one cron job and writes a cron_run row (ok + counts). A throw is recorded as a cron ops_event and gives null.
 * Never throws, and a failure to write the row never changes the result.
 */
export async function runCron<T extends Record<string, number>>(env: E, name: string, job: () => Promise<T>): Promise<T | null> {
  const startedAt = Date.now();
  let result: T | null = null;
  let failure: unknown = null;
  try {
    result = await job();
  } catch (e) {
    failure = e;
  }
  try {
    await env.DB
      .prepare('INSERT INTO cron_run (id, name, started_at, finished_at, ok, counts_json) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(newId(), name, startedAt, Date.now(), failure === null ? 1 : 0, result ? JSON.stringify(result) : null)
      .run();
  } catch (e) {
    console.error('ops: could not record cron run', e instanceof Error ? e.message : 'error');
  }
  if (failure !== null) {
    console.error(`cron: ${name} failed`, failure);
    await recordOps(env, { source: 'cron', kind: name, detail: failure instanceof Error ? failure.name : 'error' });
    return null;
  }
  return result;
}

/** Adds to this hour's push counters (one row per counter per hour). Never throws. */
export async function recordPushCounts(env: E, sent: number, failed: number, now = Date.now()): Promise<void> {
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
  for (const [kind, n] of [[PUSH_SENT, sent], [PUSH_FAILED, failed]] as const) {
    if (!(n > 0)) continue;
    try {
      await env.DB
        .prepare(
          `INSERT INTO ops_event (id, at, source, kind, status_code, route, detail) VALUES (?, ?, 'fcm', ?, ?, NULL, NULL)
           ON CONFLICT(id) DO UPDATE SET status_code = COALESCE(status_code, 0) + excluded.status_code, at = excluded.at`,
        )
        .bind(`${kind}:${hour}`, now, kind, n)
        .run();
    } catch (e) {
      console.error('ops: could not record push counts', e instanceof Error ? e.message : 'error');
    }
  }
}

/** Deletes ops events and cron runs older than 30 days. Never throws. */
export async function pruneOps(env: E, now = Date.now()): Promise<void> {
  const cutoff = now - OPS_KEEP_MS;
  try {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM ops_event WHERE at < ?').bind(cutoff),
      env.DB.prepare('DELETE FROM cron_run WHERE started_at < ?').bind(cutoff),
    ]);
  } catch (e) {
    console.error('ops: prune failed', e instanceof Error ? e.message : 'error');
  }
}

export type SourceColour = 'green' | 'amber' | 'red';

/** Red for any event in the last hour, amber for the last 24 hours, else green. Push counters are not errors. */
export async function sourceColours(env: E, now = Date.now()): Promise<Record<OpsSource, SourceColour>> {
  const { results } = await env.DB
    .prepare('SELECT source, MAX(at) AS last FROM ops_event WHERE at >= ? AND kind NOT IN (?, ?) GROUP BY source')
    .bind(now - DAY_MS, PUSH_SENT, PUSH_FAILED)
    .all<{ source: OpsSource; last: number }>();
  const out = Object.fromEntries(OPS_SOURCES.map((s) => [s, 'green'])) as Record<OpsSource, SourceColour>;
  for (const r of results) {
    if (r.source in out) out[r.source] = r.last >= now - HOUR_MS ? 'red' : 'amber';
  }
  return out;
}
