import type { QueryClient } from '@tanstack/react-query';
import type { UsageView } from '@everthere/shared';
import { useChildren, qk } from '../../lib/queries';
import { useSelectedChild } from '../../lib/selectedChild';

/** The Plan screens are shown only in builds made with VITE_BILLING_ENABLED=1. */
export const billingEnabled = () => import.meta.env.VITE_BILLING_ENABLED === '1';

export const PLANS_UNAVAILABLE = "Plans aren't available yet. Please try again later.";
export const MINUTES_PRICE = '$7.99';

/** The family this parent pays for: the selected child's, else the first child's. */
export function useFamilyId(): { familyId?: string; pending: boolean } {
  const children = useChildren();
  const [pick] = useSelectedChild();
  const list = children.data ?? [];
  const focus = list.find((c) => c.id === pick) ?? list[0];
  return { familyId: focus?.familyId, pending: children.isPending };
}

/**
 * The server learns about a purchase by webhook, a moment after the store confirms it. Refetch now and a few
 * times over the next ~10 seconds so the new plan or minutes show up on their own.
 */
export function refreshUsageSoon(qc: QueryClient, familyId: string): void {
  const go = () => void qc.invalidateQueries({ queryKey: qk.usage(familyId) });
  go();
  for (const s of [2, 4, 6, 8, 10]) setTimeout(go, s * 1000);
}

const mins = (seconds: number) => Math.max(0, Math.floor(seconds / 60));
const dateOf = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** The lines under the usage bar. Minutes round down. */
export function usageLines(u: UsageView): string[] {
  const used = mins(u.usedSeconds);
  const lines: string[] = [];
  if (u.status === 'trial') lines.push(`${used} of ${mins(u.includedSeconds)} trial minutes used`);
  else lines.push(`${used} of ${mins(u.includedSeconds)} minutes used · refreshes ${dateOf(u.windowEnd)}`);
  if (u.packSeconds > 0) lines.push(`+ ${mins(u.packSeconds)} extra minutes`);
  if (u.status === 'cancelled') lines.push(`Your plan ends ${dateOf(u.renewsAt ?? u.windowEnd)}.`);
  return lines;
}
