import { z } from 'zod';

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
