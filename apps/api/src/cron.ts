import { LIMITS } from '@everthere/shared';
import type { Env } from './env';
import { napster as makeNapster, type NapsterClient } from './napster/client';
import { advanceAvatar, deleteDueRawFiles, finishDeferredRetirements, type AvatarNapster, type AvatarRow } from './services/avatars';
import { pruneRateLimits, resetDemoWorld } from './services/demo';
import { closeLiveSession } from './services/sessions';
import { finalizeSession } from './services/finalize';
import { abortStaleUploads } from './services/uploads';
import type { SummaryDeps } from './services/summary';
import { notifier, type PushSender } from './services/notify';
import { evaluateOpenReferrals } from './services/referrals';
import { findCleanupCandidates } from './services/cleanup';
import { pruneOps, runCron as recordCronRun } from './services/ops';

export const CRON_SWEEP = '*/2 * * * *';
export const CRON_DAILY = '0 8 * * *';

/** Sessions ended longer ago than this without a summary are finalized by the sweep (the webhook normally wins). */
export const FINALIZE_AFTER_MS = 2 * 60_000;
/** ...and given up on after this long (e.g. Napster never reports a cost), so they can't crowd out newer ones. */
export const FINALIZE_GIVE_UP_MS = 24 * 60 * 60_000;
/** A live session is closed this long after its own call length (the parent's rule, default 10 min) has run out. */
export const CAP_GRACE_MS = 60_000;
export const SWEEP_LIMIT = 20;
const CAP_LIMIT = 50;

export type CronNapster = AvatarNapster & Pick<NapsterClient, 'getSession' | 'deleteConnection'>;
export type CronDeps = SummaryDeps & {
  napster?: CronNapster;
  resetDemoWorld?: (env: Env) => Promise<void>;
  /** Push sender (tests); defaults to FCM. Sends are awaited here, and never throw. */
  push?: PushSender;
};

/** (a) Finalize ended, unsummarized sessions (child and test). Each session is isolated. */
export async function finalizeEnded(env: Env, deps: CronDeps, napster: CronNapster, now: number): Promise<number> {
  const { results } = await env.DB
    .prepare(
      `SELECT id FROM comfort_session
       WHERE summary IS NULL AND ended_at IS NOT NULL AND ended_at <= ? AND ended_at > ?
         AND napster_session_id IS NOT NULL AND status != 'failed'
       ORDER BY ended_at DESC LIMIT ${SWEEP_LIMIT}`,
    )
    .bind(now - FINALIZE_AFTER_MS, now - FINALIZE_GIVE_UP_MS)
    .all<{ id: string }>();
  let done = 0;
  for (const r of results) {
    try {
      if ((await finalizeSession(env, r.id, { ...deps, napster })) === 'done') done++;
    } catch (e) {
      console.error('cron: finalizeSession failed', r.id, e);
    }
  }
  return done;
}

/** (b) Close live sessions past the cap: drop the Napster connection (errors ignored), then mark ended_reason 'cap'. */
export async function capOverdue(env: Env, napster: CronNapster, now: number): Promise<number> {
  const { results } = await env.DB
    .prepare(
      `SELECT id, napster_session_id, max_call_ms FROM comfort_session
       WHERE status IN ('pending', 'started', 'active') AND ended_at IS NULL
         AND started_at + COALESCE(max_call_ms, ${LIMITS.sessionMaxMs}) + ${CAP_GRACE_MS} < ?
       ORDER BY started_at LIMIT ${CAP_LIMIT}`,
    )
    .bind(now)
    .all<{ id: string; napster_session_id: string | null; max_call_ms: number | null }>();
  let closed = 0;
  for (const r of results) {
    const maxS = Math.round((r.max_call_ms ?? LIMITS.sessionMaxMs) / 1000);
    if (await closeLiveSession(env, napster, r, 'cap', now, maxS)) closed++;
  }
  return closed;
}

/** (c) Nudge avatars still generating (and time out stuck ones), like GET /avatars/:id does. */
export async function advanceCreating(env: Env, napster: CronNapster, push?: PushSender): Promise<number> {
  const { results } = await env.DB
    .prepare(`SELECT * FROM avatar WHERE status = 'creating' ORDER BY created_at LIMIT ${SWEEP_LIMIT}`)
    .all<AvatarRow>();
  for (const a of results) {
    try {
      await advanceAvatar(env, napster, a, Date.now(), notifier(env, push));
    } catch (e) {
      console.error('cron: advanceAvatar failed', a.id, e);
    }
  }
  return results.length;
}

/** (d) Clear expired Today notes. */
export async function clearExpiredNotes(env: Env, now: number): Promise<number> {
  const res = await env.DB
    .prepare(
      `UPDATE comfort_plan SET today_note = NULL, today_note_expires_at = NULL
       WHERE today_note_expires_at IS NOT NULL AND today_note_expires_at <= ?`,
    )
    .bind(now)
    .run();
  return res.meta.changes ?? 0;
}

/** One step: its cron_run row is written, and a failure is recorded and swallowed so the next step still runs. */
async function isolated(env: Env, name: string, fn: () => Promise<number | void>): Promise<void> {
  await recordCronRun(env, name, async () => {
    const n = await fn();
    const counts: Record<string, number> = typeof n === 'number' ? { count: n } : {};
    return counts;
  });
}

/** Runs the job for one cron expression. Every step is isolated: one failing never stops the others. */
export async function runCron(cron: string, env: Env, deps: CronDeps = {}): Promise<void> {
  if (cron === CRON_DAILY) {
    // The demo world exists only where DEMO_ENABLED is "1" (the hackathon stack sets it in wrangler.toml); production never resets it.
    if (env.DEMO_ENABLED === '1') await isolated(env, 'resetDemoWorld', () => (deps.resetDemoWorld ?? resetDemoWorld)(env));
    // Finds files nobody uses and lists them for the owner; it never deletes anything.
    await isolated(env, 'findCleanupCandidates', async () => (await findCleanupCandidates(env, Date.now())).found);
    // Daycare referrals re-checked against the call and billing history: production too.
    await isolated(env, 'evaluateOpenReferrals', () => evaluateOpenReferrals(env, Date.now()));
    // Old rate-limit windows go on every stack (some keys are public and per IP, so the table would only grow).
    await isolated(env, 'pruneRateLimits', () => pruneRateLimits(env, Date.now()));
    return;
  }
  if (cron !== CRON_SWEEP) {
    console.warn('cron: unknown schedule', cron);
    return;
  }
  const napster = deps.napster ?? (makeNapster(env.NAPSTER_API_KEY) as CronNapster);
  const now = Date.now();
  await isolated(env, 'finalizeEnded', () => finalizeEnded(env, deps, napster, now));
  await isolated(env, 'capOverdue', () => capOverdue(env, napster, now));
  await isolated(env, 'advanceCreating', () => advanceCreating(env, napster, deps.push));
  await isolated(env, 'clearExpiredNotes', () => clearExpiredNotes(env, now));
  await isolated(env, 'abortStaleUploads', () => abortStaleUploads(env, now));
  await isolated(env, 'deleteDueRawFiles', () => deleteDueRawFiles(env, now));
  await isolated(env, 'finishDeferredRetirements', () => finishDeferredRetirements(env, napster));
  await isolated(env, 'pruneOps', () => pruneOps(env, now));
}

/** Workers `scheduled` handler: the work runs under ctx.waitUntil so the invocation stays alive until it's done. */
export async function scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext, deps: CronDeps = {}): Promise<void> {
  ctx.waitUntil(runCron(controller.cron, env, deps));
}
