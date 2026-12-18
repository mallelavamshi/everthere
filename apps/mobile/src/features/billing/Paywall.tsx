import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { Button, Screen, Skeleton, toast } from '../../ui';
import { PLANS_UNAVAILABLE, refreshUsageSoon, useFamilyId } from './billingApi';
import { PRIVACY_URL, TERMS_URL } from './links';
import * as purchases from './purchases';
import type { PlanKind } from './purchases';

const FALLBACK_PRICE: Record<PlanKind, string> = { monthly: '$39.00', yearly: '' };
const LABEL: Record<PlanKind, string> = { monthly: 'Monthly', yearly: 'Yearly' };
const PER: Record<PlanKind, string> = { monthly: '/month', yearly: '/year' };

/**
 * Which plans this family gets. Asked twice at most; null when we still can't ask. Never guessed: a daycare family
 * must not be shown the free-trial plans just because the question failed.
 */
async function whichOffering(): Promise<purchases.OfferingId | null> {
  for (let tries = 0; tries < 2; tries++) {
    try {
      const r = await api<{ offering?: string }>('/billing/offering');
      return r?.offering === 'daycare' ? 'daycare' : 'default';
    } catch {
      /* once more, then give up */
    }
  }
  return null;
}

/**
 * Shown, with no purchase button, when we can't tell which plans this family gets or a daycare family's no-trial
 * plans are missing: they are never shown the trial plans instead.
 */
export const DAYCARE_PLANS_MISSING = "Plans aren't available right now. Please try again in a little while.";

export function Paywall() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { familyId, pending } = useFamilyId();
  const [plans, setPlans] = useState<purchases.Offerings | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [daycareMissing, setDaycareMissing] = useState(false);
  const [kind, setKind] = useState<PlanKind>('monthly');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!familyId) return;
    let live = true;
    void (async () => {
      try {
        await purchases.configure(familyId);
        // Which plans: families who joined through a daycare invite get the one without a free trial. If we can't ask,
        // no plans at all (never the default, which would sell the trial to a daycare family).
        const which = await whichOffering();
        if (which === null) {
          if (live) {
            setDaycareMissing(true);
            setUnavailable(true);
          }
          return;
        }
        const o = await purchases.offerings(which);
        if (!live) return;
        if (!o.monthly && !o.yearly) {
          setDaycareMissing(which === 'daycare');
          setUnavailable(true);
        }
        else {
          setPlans(o);
          if (!o.monthly) setKind('yearly');
        }
      } catch {
        if (live) setUnavailable(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [familyId]);

  async function start() {
    const chosen = plans?.[kind];
    if (!chosen || !familyId || busy) return;
    setBusy(true);
    try {
      if (await purchases.buy(chosen.id)) {
        toast.success("You're all set 💛");
        refreshUsageSoon(qc, familyId);
        navigate('/parent/plan', { replace: true });
      }
    } catch {
      toast.error("That didn't go through. You haven't been charged. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const kinds = (['monthly', 'yearly'] as const).filter((k) => !plans || plans[k]);
  const price = (k: PlanKind) => plans?.[k]?.price ?? FALLBACK_PRICE[k];
  // Trial words only when the store says this family can still get the trial (Google gives it once per account).
  const trialDays = plans?.[kind]?.freeTrialDays ?? null;
  const trial = trialDays !== null;
  const cta = !trial ? 'Subscribe' : trialDays > 0 ? `Start ${trialDays}-day free trial` : 'Start free trial';
  const disclosure = trial
    ? `Free ${trialDays > 0 ? `for ${trialDays} days` : 'at first'}, then ${price(kind)}${PER[kind]}. Renews automatically until you cancel in Google Play.`
    : `You're charged ${price(kind)} today. Renews automatically at ${price(kind)}${PER[kind]} until you cancel in Google Play.`;

  return (
    <Screen title="Plans" back={() => navigate(-1)}>
      <div className="flex flex-col gap-4 pt-1">
        <div>
          <h2 className="text-[24px] font-semibold text-ink">EverThere Family</h2>
          <p className="mt-1 text-[16px] leading-snug text-ink">About 45 calls a month. Both parents, unlimited kids, up to 3 nannies.</p>
        </div>

        {pending || (!plans && !unavailable && familyId) ? (
          <Skeleton shape="card" count={2} />
        ) : unavailable || !familyId ? (
          <p role="status" className="rounded-[20px] bg-white p-4 text-[16px] text-ink">
            {daycareMissing ? DAYCARE_PLANS_MISSING : PLANS_UNAVAILABLE}
          </p>
        ) : (
          <>
            <div role="radiogroup" aria-label="Choose a plan" className="flex flex-col gap-2">
              {kinds.map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={kind === k}
                  onClick={() => setKind(k)}
                  className={`flex min-h-[56px] items-center justify-between rounded-[20px] border-btn px-4 text-left text-[16px] text-ink ${kind === k ? 'border-ink bg-sun' : 'border-ink/20 bg-white'}`}
                >
                  <span className="font-semibold">{LABEL[k]}</span>
                  <span>
                    {price(k)}
                    {PER[k]}
                  </span>
                </button>
              ))}
            </div>
            <Button fullWidth size="lg" loading={busy} onClick={() => void start()}>
              {cta}
            </Button>
            <p className="text-[13px] leading-snug text-mutedText">{disclosure}</p>
          </>
        )}

        {plans ? null : (
          <p className="text-[13px] leading-snug text-mutedText">
            The plan renews automatically at $39/month until you cancel in Google Play.
          </p>
        )}
        <div className="flex justify-center gap-6 text-[14px]">
          <a href={TERMS_URL} target="_blank" rel="noreferrer" className="min-h-[44px] py-3 text-mutedText underline underline-offset-4">
            Terms
          </a>
          <a href={PRIVACY_URL} target="_blank" rel="noreferrer" className="min-h-[44px] py-3 text-mutedText underline underline-offset-4">
            Privacy
          </a>
        </div>
      </div>
    </Screen>
  );
}
