/** Plain-English names for the codes the server stores. Anything unknown falls back to a readable version of the code. */

export function humanize(code: string): string {
  const s = code.replace(/[._]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const lookup = (map: Record<string, string>) => (code: string | null | undefined): string => {
  if (code === null || code === undefined || code === '') return '—';
  return map[code] ?? humanize(code);
};

export const callKind = lookup({ child: 'Child call', test: 'Test call', demo: 'Daycare demo' });
export const callStatus = lookup({ pending: 'Starting', started: 'In progress', active: 'In progress', ended: 'Finished', closed: 'Finished', failed: "Didn't connect" });
export const endedReason = lookup({
  ended: 'Hung up',
  closed: 'Closed by the system',
  cap: 'Reached the time limit',
  db_error: "Couldn't start (our fault)",
  failed: "Couldn't connect",
  owner: 'Ended by staff',
});
export const avatarStatus = lookup({ creating: 'Being made', ready: 'Waiting for approval', approved: 'Approved', failed: 'Failed', retired: 'Retired' });
export const avatarKind = lookup({ photo_stock: 'Photo with a stock voice', photo_voice: 'Photo with their own voice', video: 'Video' });
export const severity = lookup({ low: 'Low', medium: 'Medium', high: 'High', critical: 'Very serious' });
export const flagCategory = lookup({
  injury: 'Injury',
  illness: 'Illness',
  hurt_by_someone: 'Hurt by someone',
  scared_of_person: 'Scared of someone',
  unsafe: 'Unsafe situation',
  reported: 'Reported by a parent',
  other: 'Other concern',
});
export const daycareStatus = lookup({ pending: 'Waiting for approval', approved: 'Approved', rejected: 'Turned down', suspended: 'Paused' });
export const referralStatus = lookup({
  waiting: 'Working toward it',
  qualified: 'Working toward it',
  payable: 'Earned, not paid yet',
  paid: 'Paid',
  clawed_back: 'Taken back after a refund',
  void: 'Ended',
  ineligible: 'Already a customer',
});
export const inviteStatus = lookup({ sent: 'Sent', opened: 'Opened, not joined yet', joined: 'Joined', cancelled: 'Cancelled', declined: 'Declined', expired: 'Expired' });
export const directorInviteStatus = lookup({ sent: 'Sent, waiting for the director', used: 'Accepted', expired: 'Expired' });
export const ledgerKind = lookup({ commission: 'Commission earned', clawback: 'Taken back after a refund' });
export const statementStatus = lookup({ open: 'Not paid yet', paid: 'Paid' });

/** A referral's progress, for example "2 of 3 calls, 1 of 2 paid months". */
export function referralProgress(r: { realCalls: number; paidMonths: number }, need: { realCallsRequired: number; paidMonthsRequired: number }): string {
  return `${r.realCalls} of ${need.realCallsRequired} calls, ${r.paidMonths} of ${need.paidMonthsRequired} paid months`;
}

/** "2026-01" as "January 2026". */
export function monthLabel(key: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  if (!m) return key;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function productName(id: string | null | undefined): string {
  if (!id) return '—';
  if (id === 'minutes_60') return 'Minute pack';
  const lc = id.toLowerCase();
  if (/year|annual/.test(lc)) return 'Yearly plan';
  if (/month/.test(lc)) return 'Monthly plan';
  return humanize(id);
}

const AUDIT: Record<string, string> = {
  'family.suspend': 'Family paused',
  'family.unsuspend': 'Family unpaused',
  'family.calls_off': 'Calls turned off',
  'family.calls_on': 'Calls turned on',
  'family.daily_cap': 'Daily call limit changed',
  'family.export': 'Data exported',
  'user.suspend': 'Person paused',
  'user.unsuspend': 'Person unpaused',
  'user.sign_out': 'Signed out of all devices',
  'suspend.revoke': 'Signed out because of a pause',
  'nanny.reset_password': 'Nanny password reset',
  'nanny.reset_password.revoke': 'Nanny signed out after a password reset',
  'grant.minutes': 'Free minutes given',
  'grant.goodwill': 'Free minute pack given',
  'grant.comp': 'Free days given',
  'grant.revoke': 'Free time taken back',
  'avatar.disable': 'Avatar turned off',
  'avatar.enable': 'Avatar turned back on',
  'avatar.retire': 'Avatar retired',
  'avatar.retry': 'Avatar build tried again',
  'call.end': 'Call ended by staff',
  'call.end_all': 'All calls ended by staff',
  'flag.review': 'Report reviewed',
  'flag.view': 'Report opened',
  'transcript.read': 'Call transcript read',
  'deletion_request.create': 'Deletion request logged',
  'deletion_request.carry_out': 'Data deleted',
  'deletion_request.carry_out_started': 'Data deletion started',
  'deletion_request.refuse': 'Deletion request turned down',
  'daycare.approve': 'Daycare approved',
  'daycare.reject': 'Daycare turned down',
  'daycare.suspend': 'Daycare paused',
  'daycare.unsuspend': 'Daycare unpaused',
  'daycare.create': 'Daycare added',
  'daycare.terms': 'Daycare terms changed',
  'daycare.demo_setup': 'Daycare demo set up',
  'daycare.demo_topup': 'Daycare demo minutes added',
  'daycare.director_invite': 'Director invited',
  'demo_avatar.add': 'Demo avatar added',
  'demo_avatar.remove': 'Demo avatar removed',
  'statement.create': 'Statement created',
  'statement.paid': 'Statement marked paid',
  'switch.cap': 'Monthly spending cap changed',
  'switch.calls_paused': 'Calls paused or resumed',
  'switch.banner': 'Banner changed',
  'switch.maintenance': 'Maintenance mode changed',
  'settings.update': 'Program setting changed',
  'staff.add': 'Staff member added',
  'staff.role': 'Staff role changed',
  'staff.remove': 'Staff member removed',
  'cleanup.delete': 'Old recordings deleted',
};
const ALERT: Record<string, string> = {
  summary: 'Call summary sent to parents',
  flag: 'Concern flagged to parents',
  usage: 'Running low on minutes',
  minutes: 'Out of minutes',
  plan: 'Plan needed',
};
const BILLING: Record<string, string> = {
  INITIAL_PURCHASE: 'Started paying',
  RENEWAL: 'Plan renewed',
  CANCELLATION: 'Plan cancelled',
  UNCANCELLATION: 'Plan turned back on',
  EXPIRATION: 'Plan ended',
  BILLING_ISSUE: 'Payment problem',
  PRODUCT_CHANGE: 'Plan changed',
  NON_RENEWING_PURCHASE: 'Minute pack bought',
  SUBSCRIPTION_PAUSED: 'Plan paused',
  TRANSFER: 'Moved to another account',
};

/** An audit action in words. */
export const auditAction = (code: string | null | undefined): string => (code ? (AUDIT[code] ?? humanize(code)) : '—');
/** Every audit action we know, as [code, words], for a filter list. */
export const AUDIT_ACTION_OPTIONS: [string, string][] = Object.entries(AUDIT).sort((a, b) => a[1].localeCompare(b[1]));
/** What an audit row was about, in a word. */
export const auditTarget = lookup({
  platform: 'Platform', session: 'Call', statement: 'Statement', family: 'Family', flag: 'Report', deletion_request: 'Deletion request',
  org: 'Daycare', grant: 'Free time', avatar: 'Avatar', user: 'Person', staff: 'Staff member', cleanup: 'Recording cleanup', demo_avatar: 'Demo avatar',
});
export const AUDIT_TARGET_OPTIONS: [string, string][] = ['family', 'user', 'org', 'avatar', 'session', 'flag', 'grant', 'statement', 'deletion_request', 'staff', 'platform', 'cleanup', 'demo_avatar'].map((t) => [t, auditTarget(t)]);
export const deletionChannel = lookup({ in_app: 'In the app', email: 'By email', other: 'Another way' });
export const deletionStatus = lookup({ open: 'Waiting', done: 'Done', refused: 'Turned down' });
export const cleanupReason = lookup({ 'upload never used': 'Upload never used', 'avatar failed': 'Avatar failed', 'avatar never approved': 'Avatar never approved' });
export const staffRole = lookup({ owner: 'Owner', support: 'Support' });

/** One timeline line: what happened, in a sentence. */
export function timelineLabel(source: 'alert' | 'billing' | 'audit', kind: string): string {
  if (source === 'audit') return `Staff: ${AUDIT[kind] ?? humanize(kind)}`;
  if (source === 'billing') return `Billing: ${BILLING[kind] ?? humanize(kind)}`;
  return ALERT[kind] ?? humanize(kind);
}

export const flagStatus = lookup({ open: 'Needs a look', escalated: 'Escalated', resolved: 'Resolved', dismissed: 'Dismissed' });

/** Who said a line in a call, in plain words (the call service calls them User and Assistant). */
export function speakerLabel(role: string | null | undefined): string {
  const r = (role ?? '').trim().toLowerCase();
  if (r === 'user' || r === 'child') return 'Child';
  if (r === 'assistant' || r === 'agent' || r === 'avatar' || r === 'ai') return 'Avatar';
  return r ? humanize(r) : 'Someone';
}

type FamilyNames = { id: string; children: { name: string }[]; parents: { name: string; email: string }[] };

/**
 * A family in words: "Mia's family", else the first parent's name, else (never when `forUrl`) their email, else "Family 1a2b3c4d".
 * Pass `forUrl` for anything put in an address, which must never carry an email.
 */
export function familyLabel(f: FamilyNames, forUrl = false): string {
  const first = (s: string | undefined) => s?.trim().split(/\s+/)[0] || '';
  const child = first(f.children[0]?.name);
  if (child) return `${child}'s family`;
  const parent = f.parents[0];
  const name = parent?.name.trim();
  if (name) return `${name}'s family`;
  if (!forUrl && parent?.email.trim()) return `${parent.email.trim()}'s family`;
  return `Family ${f.id.slice(0, 8)}`;
}
