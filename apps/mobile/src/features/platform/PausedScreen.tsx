import { useState } from 'react';
import { useClerk } from '@clerk/react';
import { useQueryClient } from '@tanstack/react-query';
import type { MeResponse } from '@everthere/shared';
import { signOutAndClear } from '../../lib/session';
import { ProfileSheet } from '../../shell/ProfileSheet';
import { Button, EmptyState, Screen, toast } from '../../ui';

/**
 * Replaces the app when the account is paused. Signing out and deleting the account stay possible
 * (the delete button opens the usual profile sheet, where the account is deleted).
 */
export function PausedScreen({ me }: { me: MeResponse }) {
  const { signOut } = useClerk();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState(false);
  const email = (import.meta.env.VITE_SUPPORT_EMAIL ?? '').trim();

  async function doSignOut() {
    setBusy(true);
    const ok = await signOutAndClear(signOut, qc);
    if (!ok) toast.error("We couldn't sign you out just now. Please try again.");
    setBusy(false);
  }

  return (
    <Screen>
      <EmptyState
        asset="empty.resting"
        title="Things are on pause"
        body={email ? `Your account is paused. Please contact ${email}.` : 'Your account is paused. Please contact support.'}
        action={
          <Button variant="white" loading={busy} onClick={doSignOut}>
            Sign out
          </Button>
        }
      />
      <button
        type="button"
        onClick={() => setSheet(true)}
        className="mx-auto mt-2 block min-h-[44px] px-3 text-[14px] font-semibold text-danger underline underline-offset-4"
      >
        Delete my account
      </button>
      <ProfileSheet open={sheet} onClose={() => setSheet(false)} me={me} onSwitchRole={() => {}} />
    </Screen>
  );
}
