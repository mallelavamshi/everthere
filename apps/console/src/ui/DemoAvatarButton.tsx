import { useState } from 'react';
import { api } from '../api';
import { ConfirmDialog } from './ConfirmDialog';

/** "Use as a demo avatar" for an approved avatar (owners only; the caller decides who sees it). */
export function DemoAvatarButton({ avatarId, onAdded }: { avatarId: string; onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Use as a demo avatar</button>
      <ConfirmDialog
        open={open}
        title="Use as a demo avatar"
        description="Adds this avatar to the demo library. Daycare demos can then use it. It is only added once."
        onClose={() => setOpen(false)}
        onConfirm={async (v) => {
          await api('/owner-api/owner/demo-avatars', { method: 'POST', body: { avatarId, reason: v.reason } });
          onAdded();
        }}
      />
    </>
  );
}
