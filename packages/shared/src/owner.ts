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
