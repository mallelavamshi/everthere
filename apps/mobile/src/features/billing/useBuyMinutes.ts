import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from '../../ui';
import { refreshUsageSoon, PLANS_UNAVAILABLE } from './billingApi';
import * as purchases from './purchases';

/** Buys the 60-minute pack for this family. `busy` while the store sheet is up. */
export function useBuyMinutes(familyId: string | undefined, onBought?: () => void) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  async function buy() {
    if (!familyId || busy) return;
    setBusy(true);
    try {
      await purchases.configure(familyId);
      if (await purchases.buyMinutes()) {
        toast.success('Added 60 minutes 💛');
        refreshUsageSoon(qc, familyId);
        onBought?.();
      }
    } catch (err) {
      toast.error(err instanceof purchases.BillingUnavailableError ? PLANS_UNAVAILABLE : "That didn't go through. You haven't been charged. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  return { buy, busy };
}
