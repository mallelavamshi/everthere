import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Card, ErrorState, Screen, Skeleton, toast } from '../../ui';
import { useUsage } from '../../lib/queries';
import { MINUTES_PRICE, PLANS_UNAVAILABLE, refreshUsageSoon, useFamilyId, usageLines } from './billingApi';
import { MANAGE_SUBSCRIPTIONS_URL } from './links';
import * as purchases from './purchases';
import { useBuyMinutes } from './useBuyMinutes';
import { BuyMinutesSheet } from './BuyMinutesSheet';

export function UsageScreen() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { familyId, pending } = useFamilyId();
  const usage = useUsage(familyId);
  const { buy, busy } = useBuyMinutes(familyId);
  const [restoring, setRestoring] = useState(false);
  // "Call minutes used up" (alert or push) lands here with ?buy=1: open the one-tap buy sheet once the plan is known.
  const [params] = useSearchParams();
  const [sheet, setSheet] = useState(false);

  async function restore() {
    if (!familyId) return;
    setRestoring(true);
    try {
      await purchases.configure(familyId);
      await purchases.restore();
      toast.success('We checked Google Play for your purchases.');
      refreshUsageSoon(qc, familyId);
    } catch (err) {
      toast.error(err instanceof purchases.BillingUnavailableError ? PLANS_UNAVAILABLE : "We couldn't check Google Play just now. Please try again.");
    } finally {
      setRestoring(false);
    }
  }

  const u = usage.data;
  const hasPlan = !!u && u.status !== 'none' && u.status !== 'expired';
  const total = u ? u.includedSeconds : 0;
  const pct = total > 0 ? Math.min(100, Math.round((u!.usedSeconds / total) * 100)) : 0;
  const wantBuy = params.get('buy') === '1';
  useEffect(() => {
    if (wantBuy && hasPlan) setSheet(true);
  }, [wantBuy, hasPlan]);

  return (
    <Screen title="Plan" back={() => navigate('/parent', { replace: true })}>
      {pending || usage.isPending ? (
        familyId || pending ? <Skeleton shape="card" count={2} /> : <p className="pt-4 text-[16px] text-mutedText">Add your little one first, then pick a plan.</p>
      ) : usage.isError || !u ? (
        <ErrorState onRetry={() => void usage.refetch()} retrying={usage.isFetching} />
      ) : (
        <div className="flex flex-col gap-3 pt-1">
          <Card>
            <p className="text-[18px] font-semibold text-ink">EverThere Family</p>
            {hasPlan ? (
              <>
                <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-ink/10" role="presentation">
                  <div className="h-full rounded-full bg-sun" style={{ width: `${pct}%` }} />
                </div>
                {usageLines(u).map((line) => (
                  <p key={line} className="mt-2 text-[15px] leading-snug text-ink">
                    {line}
                  </p>
                ))}
              </>
            ) : (
              <>
                <p className="mt-1 text-[15px] leading-snug text-mutedText">
                  {u.status === 'expired' ? 'Your plan has ended.' : "You don't have a plan yet."} Start one to make comfort calls.
                </p>
                <Button fullWidth className="mt-3" onClick={() => navigate('/parent/paywall')}>
                  See plans
                </Button>
              </>
            )}
          </Card>

          {hasPlan ? (
            <Button variant="white" fullWidth loading={busy} onClick={() => void buy()}>
              Buy 60 minutes ({MINUTES_PRICE})
            </Button>
          ) : null}
          <a
            href={MANAGE_SUBSCRIPTIONS_URL}
            target="_blank"
            rel="noreferrer"
            className="flex min-h-[48px] items-center justify-center rounded-[20px] border-btn border-ink bg-white px-5 text-[15px] font-semibold text-ink"
          >
            Manage in Google Play
          </a>
          <Button variant="ghost" fullWidth loading={restoring} onClick={() => void restore()}>
            Restore purchases
          </Button>
        </div>
      )}
      <BuyMinutesSheet open={sheet} onClose={() => setSheet(false)} />
    </Screen>
  );
}
