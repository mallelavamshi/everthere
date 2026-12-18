import { z } from 'zod';
import type { ChildRulesView, PlanStatus, UsageView } from './api';

export const STAFF_ROLES = ['owner', 'support'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

const Reason = z.string().trim().min(5).max(500);

export const AddStaffBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  role: z.enum(STAFF_ROLES),
  reason: Reason,
});

export const ChangeStaffRoleBody = z.object({ role: z.enum(STAFF_ROLES), reason: Reason });

export const RemoveStaffBody = z.object({ reason: Reason });

/** Body of an owner action that needs only a reason (unsuspend, calls on, sign out, nanny reset). */
export const ReasonBody = z.object({ reason: Reason });
/** Body of an owner action that also needs a typed confirmation (suspend, calls off). */
export const ConfirmedReasonBody = z.object({ reason: Reason, confirm: z.string().max(254).optional() });
/** Minutes a day a family may call; null clears the override. */
export const DailyCapBody = z.object({ minutes: z.number().int().min(1).max(1440).nullable(), reason: Reason });

export const OVERVIEW_DAYS = [7, 30, 90] as const;
export type OverviewDays = (typeof OVERVIEW_DAYS)[number];

/** Everything on the owner Overview page (UTC days as YYYY-MM-DD, money in US dollars except commission in cents). */
export type OverviewView = {
  signupsByDay: { day: string; n: number }[];
  activeFamilies7: number;
  activeFamilies30: number;
  trialsStarted: number;
  /** Share of the period's trials that later had a paid period; null with no trials. */
  trialToPaid: number | null;
  paying: number;
  onTrial: number;
  comped: number;
  mrrGross: number;
  mrrNet: number;
  packSales: { count: number; usd: number };
  /** Paying families that expired in the period, over paying families at its start; null when none were paying. */
  churn: number | null;
  callsByDay: { day: string; calls: number; minutes: number; costUsd: number; revenueUsd: number }[];
  costPerMinute: number | null;
  pricePerIncludedMinute: number;
  avatarBuilds: { started: number; ready: number; failed: number; failureRate: number | null };
  push: { sent: number; failed: number };
  daycares: { pending: number; approved: number; familiesBrought: number; commissionOwedCents: number };
  deletionOverdue: number;
  capWarn: boolean;
};

export type OwnerSearchResult = {
  families: { id: string; parentEmails: string[]; childNames: string[] }[];
  people: { id: string; name: string; email: string; kind: 'parent' | 'nanny' | 'teacher' }[];
  daycares: { id: string; name: string; status: string }[];
};

export type FamilyTimelineItem = {
  at: number;
  source: 'alert' | 'billing' | 'audit';
  /** The alert kind, the store event type or the audit action. */
  kind: string;
  /** Audit: the staff member's reason. Billing: the store product, when there is one. Alerts carry none. */
  detail: string | null;
};

/** Everything on the owner's family page. Times are epoch ms. */
export type FamilyView = {
  id: string;
  createdAt: number;
  suspendedAt: number | null;
  callsPausedAt: number | null;
  dailyMinutesCap: number | null;
  parents: { id: string; name: string; email: string; suspendedAt: number | null }[];
  nannies: { id: string; name: string; username: string; suspendedAt: number | null; lastCallAt: number | null; lastSignInAt: number | null }[];
  daycares: { id: string; name: string; status: string }[];
  children: { id: string; name: string; /** Whole years, or null when no birthday is saved. */ age: number | null; rules: ChildRulesView }[];
  avatars: {
    id: string;
    userId: string;
    status: string;
    kind: string;
    approvedAt: number | null;
    napsterAgentId: string | null;
    disabledAt: number | null;
    /** A staff account made it and it is approved and on: it may be put in the demo library. A family's never is. */
    demoEligible: boolean;
  }[];
  plan: { usage: UsageView; effectiveStatus: PlanStatus };
  recentCalls: {
    id: string;
    childId: string | null;
    caregiverUserId: string;
    kind: string;
    status: string;
    startedAt: number;
    endedAt: number | null;
    durationS: number | null;
    endedReason: string | null;
  }[];
  flags: { id: string; sessionId: string; category: string; severity: string; createdAt: number; acknowledgedAt: number | null }[];
  timeline: FamilyTimelineItem[];
};

export const FLAG_REVIEW_STATUSES = ['resolved', 'dismissed', 'escalated'] as const;
export type FlagReviewStatus = (typeof FLAG_REVIEW_STATUSES)[number];
/** Reviewing a safety flag: the outcome, a note kept only on the review, and the reason staff acted. */
export const FlagReviewBody = z.object({
  status: z.enum(FLAG_REVIEW_STATUSES),
  note: z.string().trim().max(2000).nullish(),
  reason: Reason,
});

/** One parent report or serious concern in the safety queue. */
export type SafetyItem = {
  flagId: string;
  sessionId: string;
  at: number;
  category: string;
  severity: string;
  quote: string | null;
  /** 'open' until staff review it. */
  status: 'open' | FlagReviewStatus;
  familyId: string | null;
  avatarId: string;
  childFirstName: string | null;
};
export type SafetyItemView = SafetyItem & { context: { speaker: string; text: string }[] };

// ---- billing, avatar queue and calls (owner console) ----------------------------------------------------------------

/** Add this many minutes to a family (owner only). */
export const GrantMinutesBody = z.object({ minutes: z.number().int().min(1).max(1000), reason: Reason });
/**
 * Comp a plan for N days. `confirm` is the days typed back; a typed "30" counts as 30 (the console sends what was typed).
 */
export const CompBody = z.object({
  days: z.number().int().min(1).max(365),
  reason: Reason,
  confirm: z.union([z.number(), z.string().max(20)]).optional(),
});

export type BillingEventView = {
  at: number;
  /** Plain words, e.g. "Renewed" or "Refunded by Google". */
  label: string;
  priceUsd: number | null;
  outcome: string | null;
  storeOrderId?: string;
};
export type BillingGrantView = { id: string; startsAt: number; endsAt: number; reason: string; createdBy: string; createdAt: number; revokedAt: number | null; active: boolean };
export type BillingPackView = { id: string; minutes: number; purchasedAt: number; source: 'bought' | 'grant' | 'goodwill'; storeOrderId?: string };
export type FamilyBillingView = {
  plan: { usage: UsageView; effectiveStatus: PlanStatus; productId: string | null; periodEnd: number | null; isTrial: boolean };
  grants: BillingGrantView[];
  packs: BillingPackView[];
  events: BillingEventView[];
};
/** An ignored webhook event: a problem staff should see. */
export type BillingErrorView = { at: number; eventId: string; familyId: string | null; label: string; reason: string };

export type AvatarQueueItem = {
  id: string;
  familyId: string | null;
  kind: string;
  status: string;
  ageMs: number;
  napsterCompanionId: string | null;
  napsterAgentId: string | null;
  canRetry: boolean;
};

export type LiveCallView = {
  id: string;
  startedAt: number;
  caregiverName: string;
  childFirstName: string | null;
  avatarId: string;
  orgName: string | null;
  capMs: number;
};
export type CallHistoryItem = {
  id: string;
  startedAt: number;
  durationS: number | null;
  costUsd: number | null;
  /** child, test, or demo (a child of a daycare demo family). */
  kind: 'child' | 'test' | 'demo';
  endedReason: string | null;
  hasSummary: boolean;
  flagCount: number;
  familyId: string | null;
  orgId: string | null;
  avatarId: string;
};
export type CallHistoryView = { items: CallHistoryItem[]; nextCursor: string | null; totals: { calls: number; minutes: number; costUsd: number } };

// ---- daycares and money -------------------------------------------------------------------------------------------

export const DAYCARE_STATUSES = ['pending', 'approved', 'rejected', 'suspended'] as const;

export type OwnerDaycareRow = {
  id: string;
  name: string;
  status: string;
  state: string | null;
  directorName: string | null;
  createdByOwner: boolean;
  approvedAt: number | null;
  families: number;
};

export type OwnerDaycareDetail = {
  id: string;
  name: string;
  address: string | null;
  timezone: string;
  status: string;
  licenceNumber: string | null;
  state: string | null;
  phone: string | null;
  website: string | null;
  directorName: string | null;
  directorEmail: string | null;
  rejectedReason: string | null;
  createdByOwner: boolean;
  approvedAt: number | null;
  approvedBy: string | null;
  commissionCents: number | null;
  staff: { userId: string; role: string; name: string; email: string }[];
  classrooms: { id: string; name: string; children: number }[];
  invites: { id: string; childName: string; status: string; sentAt: number; expiresAt: number }[];
  directorInvite: 'sent' | 'used' | 'expired' | null;
  referrals: Record<string, number>;
  demo: {
    familyId: string | null;
    hasAvatar: boolean;
    enabled: boolean;
    minutesUsed: number;
    minutesIncluded: number;
    minutesMonthly: number | null;
    topupSeconds: number;
  };
  ledgerTotalCents: number;
};

export type OwnerLedgerLine = { id: string; familyId: string | null; familyLabel: string; kind: string; amountCents: number; createdAt: number };

export type OwnerDaycareMoney = {
  settings: { commissionDefaultCents: number; realCallsRequired: number; paidMonthsRequired: number; demoMinutesDefault: number };
  referrals: { familyId: string; familyLabel: string; status: string; realCalls: number; paidMonths: number; amountCents: number | null }[];
  unassigned: OwnerLedgerLine[];
  statements: {
    id: string;
    periodMonth: string;
    totalCents: number;
    status: string;
    paidAt: number | null;
    paidReference: string | null;
    paidBy: string | null;
    lines: OwnerLedgerLine[];
  }[];
};

/** One daycare on the Money overview: owedCents is negative when clawbacks outweigh commission (a credit). */
export type OwnerMoneyRow = {
  orgId: string;
  name: string;
  owedCents: number;
  unpaidStatements: { id: string; periodMonth: string; totalCents: number }[];
};
