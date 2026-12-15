// Monthly windows counted from an anchor time (UTC). A leaf module: billing and the daycare demo both use it.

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
