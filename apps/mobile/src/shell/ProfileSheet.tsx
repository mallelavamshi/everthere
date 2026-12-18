import { useState } from 'react';
import { useClerk } from '@clerk/react';
import { useQueryClient } from '@tanstack/react-query';
import type { MeResponse } from '@everthere/shared';
import { useNavigate } from 'react-router-dom';
import { billingEnabled } from '../features/billing/billingApi';
import { Avatar, Badge, Button, Segmented, Sheet, toast } from '../ui';
import { availableRoles, type Role } from '../lib/role';
import { signOutAndClear } from '../lib/session';
import { api, ApiError, friendlyMessage } from '../lib/api';
import type { DeviceRegistration } from '../lib/storage';
import { PRIVACY_URL } from '../features/billing/links';

const LABELS: Record<Role, string> = { parent: 'Parent', admin: 'Daycare admin', caregiver: 'Caregiver' };

export interface ProfileSheetProps {
  open: boolean;
  onClose: () => void;
  me: MeResponse;
  /** The role whose screens are showing now. */
  current?: Role;
  /** This device's validated tablet registration (SessionProvider). */
  device?: DeviceRegistration | null;
  onSwitchRole: (role: Role) => void;
}

function PlanEntry({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <Button
      variant="white"
      fullWidth
      className="mb-3"
      onClick={() => {
        onClose();
        navigate('/parent/plan');
      }}
    >
      Plan
    </Button>
  );
}

export function ProfileSheet({ open, onClose, me, current, device, onSwitchRole }: ProfileSheetProps) {
  const { signOut } = useClerk();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const roles = availableRoles(me, { device });

  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState('');
  const [deleting, setDeleting] = useState(false);

  async function doDelete() {
    setDeleting(true);
    try {
      await api('/me', { method: 'DELETE', json: { confirm: 'DELETE' } });
    } catch (err) {
      toast.error(err instanceof ApiError ? friendlyMessage(err.code) : "We couldn't delete your account just now. Please try again.");
      setDeleting(false);
      return;
    }
    // The account is gone at the server: clear this device too (Clerk's own sign-out may fail, the user no longer exists).
    await signOutAndClear(signOut, qc);
    toast.success('Your account and its data have been deleted.');
    setDeleting(false);
    onClose();
  }

  async function doSignOut() {
    setBusy(true);
    // Whatever the outcome, nothing from this person may linger on the device.
    const ok = await signOutAndClear(signOut, qc);
    if (!ok) toast.error("We couldn't sign you out just now. Please try again.");
    setBusy(false);
    onClose();
  }

  return (
    <Sheet open={open} onClose={onClose} title="Your profile">
      <div className="flex items-center gap-3 pb-4">
        <Avatar name={me.user.name} size={56} ring />
        <div className="min-w-0">
          <p className="truncate text-[18px] font-semibold text-ink">{me.user.name}</p>
          <p className="truncate text-[14px] text-mutedText">{me.user.email}</p>
          {me.user.isDemo ? <Badge tone="sun" className="mt-1">Demo account</Badge> : null}
        </div>
      </div>

      {roles.length > 1 ? (
        <div className="pb-4">
          <p className="mb-2 text-[14px] font-semibold text-ink">Switch view</p>
          <Segmented<Role>
            aria-label="Switch view"
            options={roles.map((r) => ({ value: r, label: LABELS[r] }))}
            value={current && roles.includes(current) ? current : roles[0]!}
            onChange={onSwitchRole}
          />
        </div>
      ) : null}

      {billingEnabled() && me.roles.parent && !me.user.isDemo ? <PlanEntry onClose={onClose} /> : null}

      <Button variant="white" fullWidth loading={busy} onClick={doSignOut}>
        Sign out
      </Button>

      {/* Google Play requires an in-app way to delete the account. The shared demo account can't be deleted. */}
      {me.user.isDemo ? null : confirming ? (
        <div className="mt-5 rounded-[20px] border-2 border-danger/40 bg-danger/5 p-4" data-testid="delete-account-confirm">
          <p className="text-[16px] font-semibold text-ink">Delete your account?</p>
          {me.roles.parent || me.roles.adminOrgs.length ? (
            <p className="mt-1 text-[14px] leading-snug text-mutedText">
              This permanently erases your avatar, your children’s profiles and comfort sessions (unless another parent
              shares them), and any daycare you run alone. It can’t be undone.
            </p>
          ) : (
            <p className="mt-1 text-[14px] leading-snug text-mutedText">This permanently erases your account. It can’t be undone.</p>
          )}
          {billingEnabled() && me.roles.parent ? (
            <p className="mt-3 rounded-[14px] bg-white px-3 py-2 text-[14px] font-semibold leading-snug text-ink" role="note">
              Cancel your subscription in Google Play first. Deleting your account doesn&apos;t stop billing.
            </p>
          ) : null}
          <label className="mt-3 block text-[14px] font-semibold text-ink" htmlFor="delete-confirm">
            Type DELETE to confirm
          </label>
          <input
            id="delete-confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoCapitalize="characters"
            autoComplete="off"
            className="mt-1 min-h-[44px] w-full rounded-[14px] border-2 border-ink/20 bg-white px-3 text-[16px] text-ink"
          />
          <div className="mt-3 flex gap-3">
            <Button variant="white" size="sm" fullWidth disabled={deleting} onClick={() => (setConfirming(false), setTyped(''))}>
              Keep it
            </Button>
            <Button variant="coral" size="sm" fullWidth loading={deleting} disabled={typed.trim().toUpperCase() !== 'DELETE'} onClick={doDelete}>
              Delete forever
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="mx-auto mt-4 block min-h-[44px] px-3 text-[14px] font-semibold text-danger underline underline-offset-4"
        >
          Delete my account
        </button>
      )}
      <a
        href={PRIVACY_URL}
        target="_blank"
        rel="noreferrer"
        className="mx-auto mt-1 block w-fit min-h-[44px] px-3 py-3 text-[13px] text-mutedText underline underline-offset-4"
      >
        Privacy policy
      </a>
    </Sheet>
  );
}
