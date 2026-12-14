import type { PlanStatus, UsageView } from '@everthere/shared';
import type { Env } from '../env';
import { apiError } from '../http';
import { newId } from '../lib/ids';

type E = Pick<Env, 'DB'>;

const DAY_MS = 86_400_000;

/** 150 minutes a month on both plans (design 7.5). */
export const PLAN_SECONDS = 150 * 60;
/** 30 minutes for the whole trial. */
export const TRIAL_SECONDS = 30 * 60;
/** The one-time Play product that adds a minute pack. */
export const PACK_PRODUCT_ID = 'minutes_60';
export const PACK_MINUTES = 60;
export const PACK_SECONDS = PACK_MINUTES * 60;
/** An active/trial/grace plan whose period ended longer ago than this counts as expired (a missed webhook). */
export const LAPSE_MS = 3 * DAY_MS;
/** Parents get one "minutes running low" alert per window at this share of the included minutes. */
export const USAGE_ALERT_SHARE = 0.8;
/** Test calls during avatar setup: free, at most this many per avatar, each this long (BILLING_ENABLED only). */
export const TEST_CALLS_PER_AVATAR = 3;
export const TEST_CALL_MAX_MS = 120_000;

/** Statuses that may call (cancelled only until its period ends: see effectiveStatus). */
export const USABLE_STATUSES: readonly PlanStatus[] = ['trial', 'active', 'grace', 'cancelled'];
const usable = (s: PlanStatus): boolean => USABLE_STATUSES.includes(s);

/**
 * Billing is enforced only where BILLING_ENABLED = '1' (production). The hackathon stack deploys the same code with a
 * public judges' demo and no subscriptions, so there it stays off. Usage is still recorded either way.
 */
export const billingEnabled = (env: Pick<Env, 'BILLING_ENABLED'>): boolean => env.BILLING_ENABLED === '1';

export type SubscriptionRow = {
  status: string;
  is_trial: number;
  sub_started_at: number | null;
  period_end: number | null;
  product_id: string | null;
  /** The event time of the RevenueCat event whose state the row holds (orders out-of-order deliveries). */
  updated_at: number;
};

export function loadSubscription(env: E, familyId: string): Promise<SubscriptionRow | null> {
  return env.DB
    .prepare('SELECT status, is_trial, sub_started_at, period_end, product_id, updated_at FROM family_subscription WHERE family_id = ?')
    .bind(familyId)
    .first<SubscriptionRow>();
}

// ---- monthly windows --------------------------------------------------------------------------------------------

const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/** `anchor` moved `k` calendar months on (UTC, time of day kept); a day past the month's end falls on its last day. */
export function addMonths(anchor: number, k: number): number {
  const d = new Date(anchor);
  const total = d.getUTCMonth() + k;
  const y = d.getUTCFullYear() + Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12;
  return Date.UTC(y, m, Math.min(d.getUTCDate(), daysInMonth(y, m)), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}

/** How many whole months after `anchor` the window holding `now` starts (0 when `now` is before `anchor`). */
function monthsIn(anchor: number, now: number): number {
  if (now <= anchor) return 0;
  const a = new Date(anchor);
  const n = new Date(now);
  let k = (n.getUTCFullYear() - a.getUTCFullYear()) * 12 + (n.getUTCMonth() - a.getUTCMonth());
  while (k > 0 && addMonths(anchor, k) > now) k--;
  return k;
}

/**
 * The most recent monthly anniversary of `subStartedAt` at or before `now`, in UTC. Every anniversary is counted from
 * the start itself, so a start on the 31st falls on each month's last day without drifting (Jan 31, Feb 28, Mar 31).
 * Before the start: the start.
 */
export function windowStart(subStartedAt: number, now: number): number {
  return addMonths(subStartedAt, monthsIn(subStartedAt, now));
}

/** The anniversary after windowStart: when this window's minutes reset. */
export function windowEnd(subStartedAt: number, now: number): number {
  return addMonths(subStartedAt, monthsIn(subStartedAt, now) + 1);
}

// ---- status and allowance ---------------------------------------------------------------------------------------

/**
 * The status that applies at `at`, from the stored one:
 * - cancelled: Google Play keeps access until the paid period ends, so it stays 'cancelled' (usable) until period_end,
 *   then it's 'expired';
 * - trial / active / grace: 'expired' once period_end is more than 3 days past (a missed RENEWAL or EXPIRATION);
 * - expired (or anything unknown): 'expired'.
 */
export function effectiveStatus(row: SubscriptionRow | null, at: number): PlanStatus {
  if (!row) return 'none';
  const end = row.period_end;
  switch (row.status) {
    case 'cancelled':
      return end != null && at < end ? 'cancelled' : 'expired';
    case 'trial':
    case 'active':
    case 'grace':
      return end != null && at - end > LAPSE_MS ? 'expired' : row.status;
    default:
      return 'expired';
  }
}

type PlanWindow = { start: number; end: number; included: number; trial: boolean };

/**
 * The minutes window holding `at`, and what it includes (0 when the plan isn't usable at `at`).
 *
 * Windows (design 7.5 and ruling 3):
 * - A trial (is_trial = 1, also while cancelled or in grace) has ONE window for the whole trial,
 *   [sub_started_at, period_end), with 30 minutes in total.
 * - A paid plan has monthly windows from sub_started_at, with 150 minutes each, on monthly and yearly plans alike.
 *   When a trial converts, the webhook re-anchors sub_started_at once, to the first paid period's purchase time, so
 *   the paid windows run monthly from the conversion (see applySubscriptionEventStmt).
 */
function planWindow(row: SubscriptionRow, at: number): PlanWindow {
  const anchor = row.sub_started_at ?? row.updated_at;
  const ok = usable(effectiveStatus(row, at));
  if (row.is_trial === 1) {
    return { start: anchor, end: row.period_end ?? addMonths(anchor, 1), included: ok ? TRIAL_SECONDS : 0, trial: true };
  }
  return { start: windowStart(anchor, at), end: windowEnd(anchor, at), included: ok ? PLAN_SECONDS : 0, trial: false };
}

async function usedIn(env: E, familyId: string, start: number, end: number): Promise<number> {
  const r = await env.DB
    .prepare('SELECT COALESCE(SUM(seconds), 0) AS s FROM usage_entry WHERE family_id = ? AND window_start >= ? AND window_start < ?')
    .bind(familyId, start, end)
    .first<{ s: number }>();
  return r?.s ?? 0;
}

/**
 * Pack seconds still available at the start of the window [start, end): every pack bought (60 min each) minus what
 * earlier windows used. A window uses pack seconds only past its own included seconds:
 * Σ over earlier windows of max(0, used − included), with each window's included as recorded on its entries
 * (usage_entry.included_s). A window counted without a usable plan (included 0) used no packs.
 */
async function packSecondsBefore(env: E, familyId: string, start: number, end: number): Promise<number> {
  const r = await env.DB
    .prepare(
      `SELECT
         (SELECT COALESCE(SUM(minutes), 0) * 60 FROM minute_pack WHERE family_id = ?1) AS pool,
         (SELECT COALESCE(SUM(over), 0) FROM (
            SELECT MAX(0, SUM(seconds) - MAX(included_s)) AS over FROM usage_entry
            WHERE family_id = ?1 AND (window_start < ?2 OR window_start >= ?3)
            GROUP BY window_start HAVING MAX(included_s) > 0)) AS used`,
    )
    .bind(familyId, start, end)
    .first<{ pool: number; used: number }>();
  return Math.max(0, (r?.pool ?? 0) - (r?.used ?? 0));
}

/** Internal: the allowance plus the pack seconds available before this window's own overflow. */
async function compute(env: E, familyId: string, now: number) {
  const row = await loadSubscription(env, familyId);
  const status = effectiveStatus(row, now);
  const w: PlanWindow = row ? planWindow(row, now) : { start: now, end: now, included: 0, trial: false };
  const [used, available] = await Promise.all([usedIn(env, familyId, w.start, w.end), packSecondsBefore(env, familyId, w.start, w.end)]);
  // This window's own overflow (calls past the included minutes) comes out of the packs too.
  const overflow = w.included > 0 ? Math.max(0, used - w.included) : 0;
  const allowance: UsageAllowance = {
    status,
    includedSeconds: w.included,
    packSeconds: Math.max(0, available - overflow),
    usedSeconds: used,
    windowStart: w.start,
    windowEnd: w.end,
  };
  return { row, allowance, available };
}

export type UsageAllowance = Omit<UsageView, 'renewsAt'>;

/**
 * The family's minutes now.
 * - includedSeconds: 9000 while active, in grace or cancelled-but-paid; 1800 on a trial (also a cancelled trial);
 *   otherwise 0.
 * - usedSeconds: everything counted in the current window (it can pass includedSeconds when packs were used, or when
 *   a running call went on after the minutes ran out: running calls are never cut off).
 * - packSeconds: the pack seconds LEFT after this window's own overflow, so a parent's numbers add up:
 *   minutes left = max(0, included − used) + packSeconds.
 */
export async function allowance(env: E, familyId: string, now: number): Promise<UsageAllowance> {
  return (await compute(env, familyId, now)).allowance;
}

/** GET /families/:id/usage: the allowance plus renewsAt (the store renewal date; null when the plan won't renew). */
export async function usageView(env: E, familyId: string, now: number): Promise<UsageView> {
  const { row, allowance: a } = await compute(env, familyId, now);
  const renews = a.status === 'trial' || a.status === 'active' || a.status === 'grace';
  return { ...a, renewsAt: renews ? (row?.period_end ?? null) : null };
}

/** A demo family (every member is a demo user, the same rule as the demo reset) is never billed. */
async function isDemoFamily(env: E, familyId: string): Promise<boolean> {
  const r = await env.DB
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN u.is_demo = 1 THEN 1 ELSE 0 END), 0) AS demo
       FROM family_member fm JOIN user u ON u.id = fm.user_id WHERE fm.family_id = ?`,
    )
    .bind(familyId)
    .first<{ n: number; demo: number }>();
  return r != null && r.n > 0 && r.demo === r.n;
}

/**
 * Gate for a family call (parent or nanny; never a daycare call). Only with BILLING_ENABLED = '1', and never for a
 * demo family. NO_SUBSCRIPTION without a usable plan (packs alone don't allow calls); OUT_OF_MINUTES once
 * used ≥ included + available pack seconds (packs are used only after the included minutes).
 */
export async function assertCanCall(env: Pick<Env, 'DB' | 'BILLING_ENABLED'>, familyId: string, now: number): Promise<void> {
  if (!billingEnabled(env)) return;
  if (await isDemoFamily(env, familyId)) return;
  const { allowance: a, available } = await compute(env, familyId, now);
  if (!usable(a.status)) throw apiError('NO_SUBSCRIPTION', 'EverThere needs an active plan for calls.');
  if (a.usedSeconds >= a.includedSeconds + available) throw apiError('OUT_OF_MINUTES', 'No call minutes left this month.');
}

/** True when the family may use paid features now: trial, active, grace, or cancelled but paid through period end. */
export async function hasActivePlan(env: E, familyId: string, now = Date.now()): Promise<boolean> {
  return usable(effectiveStatus(await loadSubscription(env, familyId), now));
}

export async function familyOfChild(env: E, childId: string): Promise<string | null> {
  const r = await env.DB.prepare('SELECT family_id FROM child WHERE id = ?').bind(childId).first<{ family_id: string }>();
  return r?.family_id ?? null;
}

// ---- the usage ledger -------------------------------------------------------------------------------------------

/**
 * Counts a finalized family call (kind 'child', no org: daycare calls are never counted) once, in the window that
 * held its start, with that window's included seconds. Idempotent (session_id is the key). Usage is recorded even with
 * billing off; erasing an account never deletes it. Returns whether this call added the entry.
 */
export async function recordUsage(env: E, sessionId: string, now = Date.now()): Promise<boolean> {
  const s = await env.DB
    .prepare(
      `SELECT s.started_at, s.duration_s, c.family_id FROM comfort_session s JOIN child c ON c.id = s.child_id
       WHERE s.id = ? AND s.kind = 'child' AND s.org_id IS NULL`,
    )
    .bind(sessionId)
    .first<{ started_at: number; duration_s: number | null; family_id: string }>();
  if (!s) return false;
  const row = await loadSubscription(env, s.family_id);
  // Without a plan the entry's window is just the call's start (before any later plan's windows; never uses packs).
  const w = row ? planWindow(row, s.started_at) : null;
  const seconds = Math.max(0, Math.round(s.duration_s ?? 0));
  const ins = await env.DB
    .prepare(
      `INSERT OR IGNORE INTO usage_entry (session_id, family_id, seconds, window_start, included_s, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(sessionId, s.family_id, seconds, w?.start ?? s.started_at, w?.included ?? 0, now)
    .run();
  if (!ins.meta.changes) return false;
  if (w && w.included > 0 && now < w.end) await alertIfRunningLow(env, s.family_id, w, now);
  return true;
}

export const USAGE_ALERT_TITLE = 'Minutes running low';

/**
 * One `usage` alert per parent per window once 80% of the included minutes are used. ref_id `${familyId}:${start}`
 * marks the window, and each insert checks it, so concurrent finalizes can't alert twice.
 */
async function alertIfRunningLow(env: E, familyId: string, w: PlanWindow, now: number): Promise<void> {
  const used = await usedIn(env, familyId, w.start, w.end);
  if (used < w.included * USAGE_ALERT_SHARE) return;
  const { results } = await env.DB
    .prepare('SELECT DISTINCT user_id FROM family_member WHERE family_id = ?')
    .bind(familyId)
    .all<{ user_id: string }>();
  if (!results.length) return;
  const ref = `${familyId}:${w.start}`;
  const usedMin = Math.min(Math.floor(used / 60), w.included / 60);
  const body = w.trial
    ? `${usedMin} of your ${w.included / 60} free trial minutes used.`
    : `${usedMin} of ${w.included / 60} minutes used this month.`;
  await env.DB.batch(
    results.map((r) =>
      env.DB
        .prepare(
          `INSERT INTO alert (id, user_id, kind, ref_id, title, body, created_at)
           SELECT ?, ?, 'usage', ?, ?, ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM alert WHERE user_id = ? AND kind = 'usage' AND ref_id = ?)`,
        )
        .bind(newId(), r.user_id, ref, USAGE_ALERT_TITLE, body, now, r.user_id, ref),
    ),
  );
}

// ---- RevenueCat -------------------------------------------------------------------------------------------------

const SUBSCRIPTION_TYPES = new Set(['INITIAL_PURCHASE', 'RENEWAL', 'CANCELLATION', 'UNCANCELLATION', 'EXPIRATION', 'BILLING_ISSUE', 'PRODUCT_CHANGE']);
export const HANDLED_EVENT_TYPES = new Set([...SUBSCRIPTION_TYPES, 'NON_RENEWING_PURCHASE']);

export type RevenueCatOutcome =
  | { result: 'applied' }
  | { result: 'duplicate' }
  | { result: 'ignored'; reason: 'malformed' | 'type' | 'family' | 'product' };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

type SubscriptionState = {
  familyId: string;
  status: 'trial' | 'active' | 'grace' | 'cancelled' | 'expired';
  isTrial: boolean;
  purchasedAt: number;
  periodEnd: number;
  productId: string | null;
  eventAt: number;
  initial: boolean;
};

function stateFromEvent(type: string, e: Record<string, unknown>, familyId: string): SubscriptionState | null {
  if (!isNum(e.purchased_at_ms) || !isNum(e.expiration_at_ms)) return null;
  const isTrial = e.period_type === 'TRIAL';
  const status =
    type === 'CANCELLATION' ? 'cancelled'
    : type === 'EXPIRATION' ? 'expired'
    : type === 'BILLING_ISSUE' ? 'grace'
    : isTrial ? 'trial' : 'active';
  const periodEnd = type === 'BILLING_ISSUE' && isNum(e.grace_period_expiration_at_ms) ? e.grace_period_expiration_at_ms : e.expiration_at_ms;
  return {
    familyId,
    status,
    isTrial,
    purchasedAt: e.purchased_at_ms,
    periodEnd,
    productId: (type === 'PRODUCT_CHANGE' ? str(e.new_product_id) : null) ?? str(e.product_id),
    eventAt: isNum(e.event_timestamp_ms) ? e.event_timestamp_ms : e.purchased_at_ms,
    initial: type === 'INITIAL_PURCHASE',
  };
}

/**
 * Upserts the family's subscription from one event, so deliveries in any order converge:
 * - State (status, is_trial, period_end, product): the event with the latest event time wins (ties: the later
 *   delivery). `updated_at` holds that event time. A stale event (e.g. INITIAL_PURCHASE delivered after RENEWAL)
 *   changes no state.
 * - sub_started_at (the windows' anchor):
 *   - the first event seen sets it to its purchase time;
 *   - INITIAL_PURCHASE: the newest event: a new subscription starts here (after an earlier one expired). A late one
 *     moves the anchor back to the original start, unless the plan began with this trial and has already converted;
 *   - a trial that converts (a newer non-trial event while the row is a trial) re-anchors it once, to that paid
 *     period's purchase time, so the paid monthly windows run from the conversion. A trial's INITIAL_PURCHASE
 *     (period_type TRIAL) sets the trial start; its window is [trial start, period_end).
 */
function applySubscriptionEventStmt(env: E, s: SubscriptionState): D1PreparedStatement {
  const wins = 'excluded.updated_at >= family_subscription.updated_at';
  return env.DB
    .prepare(
      `INSERT INTO family_subscription (family_id, status, is_trial, sub_started_at, period_end, product_id, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT (family_id) DO UPDATE SET
         status = CASE WHEN ${wins} THEN excluded.status ELSE family_subscription.status END,
         is_trial = CASE WHEN ${wins} THEN excluded.is_trial ELSE family_subscription.is_trial END,
         period_end = CASE WHEN ${wins} THEN excluded.period_end ELSE family_subscription.period_end END,
         product_id = CASE WHEN ${wins} THEN COALESCE(excluded.product_id, family_subscription.product_id) ELSE family_subscription.product_id END,
         sub_started_at = CASE
           WHEN family_subscription.sub_started_at IS NULL THEN excluded.sub_started_at
           WHEN ?8 = 1 AND ${wins} THEN excluded.sub_started_at
           WHEN ?8 = 1 AND (family_subscription.is_trial = 1 OR excluded.is_trial = 0)
             THEN MIN(family_subscription.sub_started_at, excluded.sub_started_at)
           WHEN ?8 = 0 AND ${wins} AND family_subscription.is_trial = 1 AND excluded.is_trial = 0 THEN excluded.sub_started_at
           ELSE family_subscription.sub_started_at
         END,
         updated_at = MAX(family_subscription.updated_at, excluded.updated_at)`,
    )
    .bind(s.familyId, s.status, s.isTrial ? 1 : 0, s.purchasedAt, s.periodEnd, s.productId, s.eventAt, s.initial ? 1 : 0);
}

/**
 * Applies one RevenueCat webhook body (`{ api_version, event: {...} }`). `app_user_id` is the family id. Idempotent on
 * event.id: the revenuecat_event row is inserted in the same batch (transaction) as the state change, so a duplicate
 * delivery changes nothing. Malformed events, unhandled types and unknown families are ignored (the caller still
 * answers 200, so RevenueCat doesn't retry them forever).
 */
export async function applyRevenueCatEvent(env: E, body: unknown, now: number): Promise<RevenueCatOutcome> {
  const e = (body as { event?: unknown } | null)?.event;
  if (!e || typeof e !== 'object') return { result: 'ignored', reason: 'malformed' };
  const ev = e as Record<string, unknown>;
  const id = str(ev.id);
  const type = str(ev.type);
  const familyId = str(ev.app_user_id);
  if (!id || !type || !familyId) return { result: 'ignored', reason: 'malformed' };
  if (!HANDLED_EVENT_TYPES.has(type)) return { result: 'ignored', reason: 'type' };
  if (!(await env.DB.prepare('SELECT 1 FROM family WHERE id = ?').bind(familyId).first())) return { result: 'ignored', reason: 'family' };

  let change: D1PreparedStatement;
  if (type === 'NON_RENEWING_PURCHASE') {
    if (ev.product_id !== PACK_PRODUCT_ID) return { result: 'ignored', reason: 'product' };
    const txn = str(ev.transaction_id);
    if (!txn) return { result: 'ignored', reason: 'malformed' };
    // store_txn_id is unique: the same purchase sent as two events credits once.
    change = env.DB
      .prepare('INSERT OR IGNORE INTO minute_pack (id, family_id, minutes, purchased_at, store_txn_id) VALUES (?, ?, ?, ?, ?)')
      .bind(newId(), familyId, PACK_MINUTES, isNum(ev.purchased_at_ms) ? ev.purchased_at_ms : now, txn);
  } else {
    const state = stateFromEvent(type, ev, familyId);
    if (!state) return { result: 'ignored', reason: 'malformed' };
    change = applySubscriptionEventStmt(env, state);
  }

  const seen = () => env.DB.prepare('SELECT 1 FROM revenuecat_event WHERE event_id = ?').bind(id).first();
  if (await seen()) return { result: 'duplicate' };
  try {
    await env.DB.batch([env.DB.prepare('INSERT INTO revenuecat_event (event_id, received_at) VALUES (?, ?)').bind(id, now), change]);
  } catch (err) {
    // A concurrent delivery of the same event won the insert: the batch rolled back as a whole.
    if (await seen()) return { result: 'duplicate' };
    throw err;
  }
  return { result: 'applied' };
}
