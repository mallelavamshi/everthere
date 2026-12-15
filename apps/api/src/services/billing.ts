import type { PlanStatus, UsageView } from '@everthere/shared';
import type { Env } from '../env';
import { apiError } from '../http';
import { newId } from '../lib/ids';
import { activeGrant } from './grants';
import type { Notify } from './notify';
import { assertDemoMinutes, demoAllowanceOfFamily } from './daycareDemo';
import { evaluateReferralSafe } from './referrals';

type E = Pick<Env, 'DB'>;

const DAY_MS = 86_400_000;

/** 200 minutes a month on the plan ($39/month, owner decision 2026-12-14; was 150 in design 7.5). */
export const PLAN_SECONDS = 200 * 60;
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

/**
 * `effectiveStatus` written in SQL, for a row aliased `s` (a LEFT JOIN of family_subscription) and a bound time
 * `now` (e.g. '?1'). Metrics and the daycare roster gate use it; metrics.test.ts checks it agrees with the function.
 */
export const effectiveStatusSql = (s: string, now: string): string => `CASE
      WHEN ${s}.family_id IS NULL THEN 'none'
      WHEN ${s}.status = 'cancelled' THEN CASE WHEN ${s}.period_end IS NOT NULL AND ${now} < ${s}.period_end THEN 'cancelled' ELSE 'expired' END
      WHEN ${s}.status IN ('trial', 'active', 'grace') THEN CASE WHEN ${s}.period_end IS NOT NULL AND ${now} - ${s}.period_end > ${LAPSE_MS} THEN 'expired' ELSE ${s}.status END
      ELSE 'expired'
    END`;

type PlanWindow = { start: number; end: number; included: number; trial: boolean; comp?: boolean };

/**
 * The minutes window holding `at`, and what it includes (0 when the plan isn't usable at `at`).
 *
 * Windows (design 7.5 and ruling 3):
 * - A trial (is_trial = 1, also while cancelled or in grace) has ONE window for the whole trial,
 *   [sub_started_at, period_end), with 30 minutes in total.
 * - A paid plan has monthly windows from sub_started_at, with 200 minutes each, on monthly and yearly plans alike.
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

/**
 * A comp's window at `at`: monthly windows anchored at the comp's start (never past its end), 200 minutes each. Null
 * when the store plan is usable (it always wins) or no comp is in force.
 */
async function compWindow(env: E, familyId: string, row: SubscriptionRow | null, at: number): Promise<PlanWindow | null> {
  if (usable(effectiveStatus(row, at))) return null;
  const g = await activeGrant(env, familyId, at);
  if (!g) return null;
  return { start: windowStart(g.startsAt, at), end: Math.min(windowEnd(g.startsAt, at), g.endsAt), included: PLAN_SECONDS, trial: false, comp: true };
}

/** The window holding `at`: the store plan's, or a comp's when the store plan isn't usable. Null with neither. */
async function windowAt(env: E, familyId: string, row: SubscriptionRow | null, at: number): Promise<PlanWindow | null> {
  return (await compWindow(env, familyId, row, at)) ?? (row ? planWindow(row, at) : null);
}

async function usedIn(env: E, familyId: string, start: number, end: number): Promise<number> {
  const r = await env.DB
    .prepare('SELECT COALESCE(SUM(seconds), 0) AS s FROM usage_entry WHERE family_id = ? AND window_start >= ? AND window_start < ?')
    .bind(familyId, start, end)
    .first<{ s: number }>();
  return r?.s ?? 0;
}

type PackLedger = { available: number; left: number };

/**
 * Pack seconds: what's available for the current window [w.start, w.end) and what's left after its own overflow.
 *
 * Overage is forgiven, never a debt. A pack covers only overflow (seconds past a window's included seconds) that
 * happens while it is owned, up to its balance; overflow beyond the balance is free. Windows are walked oldest first:
 *   balance(window) = Σ seconds of packs bought before the window's end − consumed so far
 *   consumed       += min(overflow(window), max(0, balance(window)))
 * Each earlier window's included seconds come from its entries (usage_entry.included_s); a window counted without a
 * usable plan (included 0) uses no packs. An earlier window ends at its next monthly anniversary, or at the next
 * window's start if that comes first (a trial window ends where the paid windows begin). The current window applies
 * the same cap, with every pack bought so far.
 */
async function packLedger(env: E, familyId: string, w: PlanWindow, used: number, now: number): Promise<PackLedger> {
  const [{ results: windows }, { results: packs }] = await Promise.all([
    env.DB
      .prepare(
        `SELECT window_start AS start, SUM(seconds) AS used, MAX(included_s) AS included FROM usage_entry
         WHERE family_id = ? AND window_start < ? GROUP BY window_start ORDER BY window_start`,
      )
      .bind(familyId, w.start)
      .all<{ start: number; used: number; included: number }>(),
    env.DB.prepare('SELECT minutes, purchased_at FROM minute_pack WHERE family_id = ?').bind(familyId).all<{ minutes: number; purchased_at: number }>(),
  ]);
  if (!packs.length) return { available: 0, left: 0 };
  const boughtBefore = (t: number) => packs.reduce((sum, p) => (p.purchased_at < t ? sum + p.minutes * 60 : sum), 0);
  let consumed = 0;
  windows.forEach((win, i) => {
    if (win.included <= 0) return;
    const end = Math.min(addMonths(win.start, 1), windows[i + 1]?.start ?? w.start);
    const overflow = Math.max(0, win.used - win.included);
    consumed += Math.min(overflow, Math.max(0, boughtBefore(end) - consumed));
  });
  const available = Math.max(0, boughtBefore(Math.max(w.end, now + 1)) - consumed);
  const overflow = w.included > 0 ? Math.max(0, used - w.included) : 0;
  return { available, left: available - Math.min(overflow, available) };
}

/** Internal: the allowance plus the pack seconds available before this window's own overflow. */
async function compute(env: E, familyId: string, now: number) {
  // A daycare's demo family has its own monthly demo minutes instead of a plan.
  const demo = await demoAllowanceOfFamily(env, familyId, now);
  if (demo) {
    const allowance: UsageAllowance = {
      status: 'active',
      includedSeconds: demo.included,
      packSeconds: 0,
      usedSeconds: demo.used,
      windowStart: demo.start,
      windowEnd: demo.end,
    };
    return { row: null, allowance, available: 0 };
  }
  const row = await loadSubscription(env, familyId);
  const w: PlanWindow = (await windowAt(env, familyId, row, now)) ?? { start: now, end: now, included: 0, trial: false };
  const status = w.comp ? 'active' : effectiveStatus(row, now);
  const used = await usedIn(env, familyId, w.start, w.end);
  const packs = await packLedger(env, familyId, w, used, now);
  const allowance: UsageAllowance = {
    status,
    includedSeconds: w.included,
    packSeconds: packs.left,
    usedSeconds: used,
    windowStart: w.start,
    windowEnd: w.end,
    ...(w.comp ? { comp: true } : {}),
  };
  return { row, allowance, available: packs.available };
}

export type UsageAllowance = Omit<UsageView, 'renewsAt'>;

/**
 * The family's minutes now.
 * - includedSeconds: 12000 while active, in grace or cancelled-but-paid; 1800 on a trial (also a cancelled trial);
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
  const renews = !a.comp && (a.status === 'trial' || a.status === 'active' || a.status === 'grace');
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
  // A daycare's demo family has demo minutes (DEMO_MINUTES_USED), whether or not billing is on.
  const demo = await demoAllowanceOfFamily(env, familyId, now);
  if (demo) return assertDemoMinutes(demo);
  if (!billingEnabled(env)) return;
  if (await isDemoFamily(env, familyId)) return;
  const { allowance: a, available } = await compute(env, familyId, now);
  if (!usable(a.status)) throw apiError('NO_SUBSCRIPTION', 'EverThere needs an active plan for calls.');
  if (a.usedSeconds >= a.includedSeconds + available) throw apiError('OUT_OF_MINUTES', 'No call minutes left this month.');
}

/** True when the family may use paid features now: trial, active, grace, or cancelled but paid through period end. */
export async function hasActivePlan(env: E, familyId: string, now = Date.now()): Promise<boolean> {
  const row = await loadSubscription(env, familyId);
  return usable(effectiveStatus(row, now)) || (await compWindow(env, familyId, row, now)) != null;
}

export async function familyOfChild(env: E, childId: string): Promise<string | null> {
  const r = await env.DB.prepare('SELECT family_id FROM child WHERE id = ?').bind(childId).first<{ family_id: string }>();
  return r?.family_id ?? null;
}

// ---- the usage ledger -------------------------------------------------------------------------------------------

/**
 * Counts a finalized child call (kind 'child'; daycare teacher calls too, since a daycare has no minutes of its own)
 * once, in the window that held its start, with that window's included seconds (a daycare's demo family is never
 * counted: its minutes are the demo's own). Idempotent (session_id is the key). Usage is recorded even with
 * billing off; erasing an account never deletes it. Returns whether this call added the entry.
 */
export async function recordUsage(env: E, sessionId: string, now = Date.now(), notify?: Notify): Promise<boolean> {
  const s = await env.DB
    .prepare(
      `SELECT s.started_at, s.duration_s, s.org_id, c.family_id FROM comfort_session s JOIN child c ON c.id = s.child_id
       JOIN family f ON f.id = c.family_id
       WHERE s.id = ? AND s.kind = 'child' AND f.kind <> 'daycare_demo'`,
    )
    .bind(sessionId)
    .first<{ started_at: number; duration_s: number | null; org_id: string | null; family_id: string }>();
  if (!s) return false;
  const row = await loadSubscription(env, s.family_id);
  // Without a plan the entry's window is just the call's start (before any later plan's windows; never uses packs).
  const w = await windowAt(env, s.family_id, row, s.started_at);
  const seconds = Math.max(0, Math.round(s.duration_s ?? 0));
  const ins = await env.DB
    .prepare(
      `INSERT OR IGNORE INTO usage_entry (session_id, family_id, seconds, window_start, included_s, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(sessionId, s.family_id, seconds, w?.start ?? s.started_at, w?.included ?? 0, now)
    .run();
  if (!ins.meta.changes) return false;
  // A daycare's call may complete a referral's real-call count.
  if (s.org_id) await evaluateReferralSafe(env, s.family_id, now);
  if (w && w.included > 0 && now < w.end) await alertIfRunningLow(env, s.family_id, w, now, notify);
  return true;
}

export const USAGE_ALERT_TITLE = 'Minutes running low';

/**
 * One `usage` alert per parent per window once 80% of the included minutes are used. ref_id `${familyId}:${start}`
 * marks the window, and each insert checks it, so concurrent finalizes can't alert twice.
 */
async function alertIfRunningLow(env: E, familyId: string, w: PlanWindow, now: number, notify?: Notify): Promise<void> {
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
  const inserted = await env.DB.batch(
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
  // Push only to the parents this call alerted (once per window, like the alert itself).
  const fresh = results.filter((_, i) => (inserted[i]?.meta.changes ?? 0) > 0).map((r) => r.user_id);
  if (fresh.length) await notify?.(fresh, { title: USAGE_ALERT_TITLE, body, data: { route: '/parent/plan', kind: 'usage' } });
}

export const MINUTES_OUT_TITLE = 'Call minutes used up';
export const PLAN_NEEDED_TITLE = 'Comfort calls need a plan';
const firstWord = (name: string | null | undefined): string => name?.trim().split(/\s+/)[0] || '';

/**
 * A family call was refused for the plan (NO_SUBSCRIPTION) or the minutes (OUT_OF_MINUTES): tell the child's parents,
 * so they can fix it with one tap (design 7.5). One `minutes` alert per parent per minutes window, or one `plan`
 * alert per parent per UTC day; each insert checks its ref, so repeated taps alert once. Push goes to the parents this
 * refusal alerted, never to the parent whose own call it was (their screen already offers the fix).
 */
export async function alertCallRefused(
  env: E,
  familyId: string,
  childId: string,
  actorUserId: string,
  code: 'NO_SUBSCRIPTION' | 'OUT_OF_MINUTES',
  now: number,
  notify?: Notify,
): Promise<void> {
  const out = code === 'OUT_OF_MINUTES';
  const [{ results }, who] = await Promise.all([
    env.DB.prepare('SELECT DISTINCT user_id FROM family_member WHERE family_id = ?').bind(familyId).all<{ user_id: string }>(),
    env.DB
      .prepare('SELECT (SELECT name FROM child WHERE id = ?) AS child_name, (SELECT name FROM user WHERE id = ?) AS caller_name')
      .bind(childId, actorUserId)
      .first<{ child_name: string | null; caller_name: string | null }>(),
  ]);
  if (!results.length) return;
  const child = firstWord(who?.child_name) || 'your little one';
  const caller = firstWord(who?.caller_name) || 'Your caregiver';
  const kind = out ? 'minutes' : 'plan';
  const ref = out ? `${familyId}:${(await compute(env, familyId, now)).allowance.windowStart}` : `${familyId}:${now - (now % DAY_MS)}`;
  const title = out ? MINUTES_OUT_TITLE : PLAN_NEEDED_TITLE;
  const body = out
    ? `${caller} couldn't start a call with ${child}: this month's minutes are used up. Add 60 more to keep calls going.`
    : `${caller} couldn't start a call with ${child}: comfort calls need an EverThere plan.`;
  const inserted = await env.DB.batch(
    results.map((r) =>
      env.DB
        .prepare(
          `INSERT INTO alert (id, user_id, kind, ref_id, title, body, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM alert WHERE user_id = ? AND kind = ? AND ref_id = ?)`,
        )
        .bind(newId(), r.user_id, kind, ref, title, body, now, r.user_id, kind, ref),
    ),
  );
  const fresh = results.filter((r, i) => (inserted[i]?.meta.changes ?? 0) > 0 && r.user_id !== actorUserId).map((r) => r.user_id);
  if (fresh.length) await notify?.(fresh, { title, body, data: { route: out ? '/parent/plan?buy=1' : '/parent/plan', kind } });
}

/** The plan refusal an assertCanCall error carries, or null for anything else. */
export async function planRefusalOf(e: unknown): Promise<'NO_SUBSCRIPTION' | 'OUT_OF_MINUTES' | null> {
  const res = (e as { res?: Response } | null)?.res;
  if (!(res instanceof Response) || res.status !== 402) return null;
  try {
    const code = ((await res.clone().json()) as { error?: { code?: string } }).error?.code;
    return code === 'NO_SUBSCRIPTION' || code === 'OUT_OF_MINUTES' ? code : null;
  } catch {
    return null;
  }
}

// ---- RevenueCat -------------------------------------------------------------------------------------------------

const SUBSCRIPTION_TYPES = new Set(['INITIAL_PURCHASE', 'RENEWAL', 'CANCELLATION', 'UNCANCELLATION', 'EXPIRATION', 'BILLING_ISSUE', 'PRODUCT_CHANGE']);
export const HANDLED_EVENT_TYPES = new Set([...SUBSCRIPTION_TYPES, 'NON_RENEWING_PURCHASE']);

export type RevenueCatOutcome =
  | { result: 'applied' }
  | { result: 'duplicate' }
  | { result: 'ignored'; reason: 'malformed' | 'type' | 'family' | 'product' };

export { isRefund } from './refund';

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
  /** 'initial' / 'renewal': INITIAL_PURCHASE / RENEWAL, the only events that may move the anchor or end a trial. */
  kind: 'initial' | 'renewal' | 'other';
  /** period_type NORMAL: a paid period that can end a trial (re-anchor). */
  normal: boolean;
};

function stateFromEvent(type: string, e: Record<string, unknown>, familyId: string): SubscriptionState | null {
  // Events are ordered by their own event time; without one an event can't be ordered, so it's malformed.
  if (!isNum(e.purchased_at_ms) || !isNum(e.expiration_at_ms) || !isNum(e.event_timestamp_ms)) return null;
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
    eventAt: e.event_timestamp_ms,
    kind: type === 'INITIAL_PURCHASE' ? 'initial' : type === 'RENEWAL' ? 'renewal' : 'other',
    normal: e.period_type === 'NORMAL',
  };
}

/**
 * Upserts the family's subscription from one event, so deliveries in any order converge:
 * - State (status, period_end, product): the event with the latest event_timestamp_ms wins (ties: the later delivery).
 *   `updated_at` holds that event time. A stale event (e.g. INITIAL_PURCHASE delivered after RENEWAL) changes no state.
 * - is_trial: set by the first event seen, then only by a winning INITIAL_PURCHASE or NORMAL RENEWAL. So a BILLING_ISSUE,
 *   CANCELLATION or PRODUCT_CHANGE can't end a trial: e.g. a failed first charge leaves a trial in grace on the trial
 *   allowance, and the RENEWAL that finally charges still converts it.
 * - sub_started_at (the windows' anchor):
 *   - the first event seen sets it to its purchase time (a trial's INITIAL_PURCHASE sets the trial start; its window
 *     is [trial start, period_end));
 *   - INITIAL_PURCHASE: the newest event: a new subscription starts here (after an earlier one expired). A late one
 *     moves the anchor back to the original start, unless the plan began with this trial and has already converted;
 *   - a trial converts once: a winning RENEWAL with period_type NORMAL while the row is still a trial re-anchors it
 *     to that paid period's purchase time, so the paid monthly windows run from the conversion. No other event type
 *     re-anchors.
 */
function applySubscriptionEventStmt(env: E, s: SubscriptionState): D1PreparedStatement {
  const wins = 'excluded.updated_at >= family_subscription.updated_at';
  return env.DB
    .prepare(
      `INSERT INTO family_subscription (family_id, status, is_trial, sub_started_at, period_end, product_id, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT (family_id) DO UPDATE SET
         status = CASE WHEN ${wins} THEN excluded.status ELSE family_subscription.status END,
         is_trial = CASE WHEN ${wins} AND (?8 = 'initial' OR (?8 = 'renewal' AND ?9 = 1)) THEN excluded.is_trial ELSE family_subscription.is_trial END,
         period_end = CASE WHEN ${wins} THEN excluded.period_end ELSE family_subscription.period_end END,
         product_id = CASE WHEN ${wins} THEN COALESCE(excluded.product_id, family_subscription.product_id) ELSE family_subscription.product_id END,
         sub_started_at = CASE
           WHEN family_subscription.sub_started_at IS NULL THEN excluded.sub_started_at
           WHEN ?8 = 'initial' AND ${wins} THEN excluded.sub_started_at
           WHEN ?8 = 'initial' AND (family_subscription.is_trial = 1 OR excluded.is_trial = 0)
             THEN MIN(family_subscription.sub_started_at, excluded.sub_started_at)
           WHEN ?8 = 'renewal' AND ?9 = 1 AND ${wins} AND family_subscription.is_trial = 1 THEN excluded.sub_started_at
           ELSE family_subscription.sub_started_at
         END,
         updated_at = MAX(family_subscription.updated_at, excluded.updated_at)`,
    )
    .bind(s.familyId, s.status, s.isTrial ? 1 : 0, s.purchasedAt, s.periodEnd, s.productId, s.eventAt, s.kind, s.normal ? 1 : 0);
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
  // Without an id there is nothing to key the history row on: not stored.
  if (!id) return { result: 'ignored', reason: 'malformed' };
  const type = str(ev.type);
  const familyId = str(ev.app_user_id);

  const seen = () => env.DB.prepare('SELECT 1 FROM revenuecat_event WHERE event_id = ?').bind(id).first();
  if (await seen()) return { result: 'duplicate' };

  /** The history row (billing history for the owner console), with what RevenueCat told us about the event. */
  const history = (outcome: string, verb: 'INSERT' | 'INSERT OR IGNORE') =>
    env.DB
      .prepare(
        `${verb} INTO revenuecat_event
           (event_id, received_at, family_id, type, product_id, period_type, price_usd, cancel_reason, event_at, outcome, store_order_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, now, familyId, type, str(ev.product_id), str(ev.period_type), isNum(ev.price) ? ev.price : null, str(ev.cancel_reason), isNum(ev.event_timestamp_ms) ? ev.event_timestamp_ms : null, outcome, str(ev.transaction_id));
  // Ignored events are stored too (outcome ignored:<reason>), so RevenueCat's retry of one is a duplicate.
  const ignore = async (reason: 'malformed' | 'type' | 'family' | 'product'): Promise<RevenueCatOutcome> => {
    await history(`ignored:${reason}`, 'INSERT OR IGNORE').run();
    return { result: 'ignored', reason };
  };

  if (!type || !familyId) return ignore('malformed');
  if (!HANDLED_EVENT_TYPES.has(type)) return ignore('type');
  if (!(await env.DB.prepare('SELECT 1 FROM family WHERE id = ?').bind(familyId).first())) return ignore('family');

  let change: D1PreparedStatement;
  if (type === 'NON_RENEWING_PURCHASE') {
    if (ev.product_id !== PACK_PRODUCT_ID) return ignore('product');
    const txn = str(ev.transaction_id);
    if (!txn) return ignore('malformed');
    // store_txn_id is unique: the same purchase sent as two events credits once.
    change = env.DB
      .prepare('INSERT OR IGNORE INTO minute_pack (id, family_id, minutes, purchased_at, store_txn_id) VALUES (?, ?, ?, ?, ?)')
      .bind(newId(), familyId, PACK_MINUTES, isNum(ev.purchased_at_ms) ? ev.purchased_at_ms : now, txn);
  } else {
    // A pack is a one-time product: an event for it can never touch the plan row. Pack refunds (RevenueCat sends a
    // CANCELLATION for the refunded purchase) are deliberately not revoked: the minutes stay credited.
    if (ev.product_id === PACK_PRODUCT_ID) return ignore('product');
    const state = stateFromEvent(type, ev, familyId);
    if (!state) return ignore('malformed');
    change = applySubscriptionEventStmt(env, state);
  }

  try {
    // A plain INSERT: a concurrent delivery that won makes it fail, rolling the batch back as a whole.
    await env.DB.batch([history('applied', 'INSERT'), change]);
  } catch (err) {
    if (await seen()) return { result: 'duplicate' };
    throw err;
  }
  // A paid period or a refund can change a daycare referral. A failure here never breaks the webhook.
  if (type !== 'NON_RENEWING_PURCHASE') await evaluateReferralSafe(env, familyId, now);
  return { result: 'applied' };
}
