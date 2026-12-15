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
  nannies: { id: string; name: string; username: string; suspendedAt: number | null; lastCallAt: number | null }[];
  daycares: { id: string; name: string; status: string }[];
  children: { id: string; name: string; rules: ChildRulesView }[];
  avatars: { id: string; userId: string; status: string; kind: string; approvedAt: number | null; napsterAgentId: string | null; disabledAt: number | null }[];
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
