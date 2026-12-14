import { Button, Sheet } from '../../ui';
import { MINUTES_PRICE, useFamilyId } from './billingApi';
import { useBuyMinutes } from './useBuyMinutes';

export function BuyMinutesSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { familyId } = useFamilyId();
  const { buy, busy } = useBuyMinutes(familyId, onClose);
  return (
    <Sheet open={open} onClose={onClose} title="Add call minutes">
      <p className="pb-4 text-[16px] leading-snug text-ink">This month's minutes are all used. Add 60 more to keep comfort calls going.</p>
      <Button fullWidth loading={busy} disabled={!familyId} onClick={() => void buy()}>
        Buy 60 minutes ({MINUTES_PRICE})
      </Button>
      <Button variant="ghost" fullWidth className="mt-2" onClick={onClose}>
        Not now
      </Button>
    </Sheet>
  );
}
