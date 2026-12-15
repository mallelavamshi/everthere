import type { OrgView } from '@everthere/shared';
import { Card, Illustration } from '../../ui';

type Status = OrgView['status'];

/** What the daycare reads while it waits, was turned down, or is paused. Null when all is well. */
export function statusNotice(org: Pick<OrgView, 'status' | 'rejectedReason'> | undefined): string | null {
  switch (org?.status) {
    case 'pending':
      return "Waiting for approval. We'll let you know.";
    case 'rejected':
      return org.rejectedReason ? `We couldn't approve this daycare: ${org.rejectedReason}` : "We couldn't approve this daycare.";
    case 'suspended':
      return 'This daycare is paused. Contact support.';
    default:
      return null;
  }
}

/** Families can only be invited once the daycare is approved. A daycare we haven't heard about yet counts as approved. */
export const canInviteFamilies = (status: Status | undefined) => !status || status === 'approved';

/** A calm card at the top of the daycare screens while the daycare isn't approved. */
export function DaycareStatusCard({ org }: { org: Pick<OrgView, 'status' | 'rejectedReason'> | undefined }) {
  const text = statusNotice(org);
  if (!text) return null;
  return (
    <Card tone={org?.status === 'pending' ? 'sun' : 'flag'} role="status" className="flex items-center gap-3">
      <Illustration asset={org?.status === 'pending' ? 'sticker.sun' : 'sticker.cloud'} size={44} alt="" />
      <p className="text-[16px] font-semibold leading-snug">{text}</p>
    </Card>
  );
}
