/** Where a tapped alert (or its notification) goes. */
export function routeForAlert(kind: string, refId: string | null | undefined): string {
  if ((kind === 'summary' || kind === 'flag') && refId) return `/parent/sessions/${encodeURIComponent(refId)}`;
  if (kind === 'avatar_ready') return '/parent/avatar';
  if (kind === 'invite') return '/parent/caregivers';
  // A family call was refused: minutes used up (straight to buying more) or no plan. Plan screens exist only in
  // billing builds.
  if (import.meta.env.VITE_BILLING_ENABLED === '1') {
    if (kind === 'minutes') return '/parent/plan?buy=1';
    if (kind === 'plan') return '/parent/plan';
  }
  return '/parent/alerts';
}
