import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ClassroomView, FamilyInviteView } from '@everthere/shared';
import { api } from '../../lib/api';
import { haptics } from '../../lib/native';
import { qk, useFamilyInvites } from '../../lib/queries';
import { Badge, Button, EmptyState, ErrorState, Field, Sheet, Skeleton, toast, type BadgeTone } from '../../ui';
import { cleanEmail, inviteError, looksLikeEmail } from './InviteFamilySheet';

export const statusChip = (i: Pick<FamilyInviteView, 'status' | 'paying'>): { text: string; tone: BadgeTone } => {
  switch (i.status) {
    case 'sent':
      return { text: 'Sent', tone: 'neutral' };
    case 'opened':
      return { text: 'Opened', tone: 'sky' };
    case 'joined':
      return i.paying ? { text: 'Paying', tone: 'mint' } : { text: 'Joined, plan not started', tone: 'sun' };
    case 'declined':
      return { text: "They said it wasn't for them", tone: 'neutral' };
    case 'expired':
      return { text: 'Expired', tone: 'flag' };
    default:
      return { text: 'Closed', tone: 'neutral' };
  }
};

/** Open and expired invites can be sent again, fixed or cancelled; joined and declined ones are done. */
const canAct = (i: FamilyInviteView) => i.status === 'sent' || i.status === 'opened' || i.status === 'expired';

type Panel = { kind: 'fix' | 'cancel'; invite: FamilyInviteView };

/** The daycare's emailed invites with their status, and Resend, Fix email and Cancel. */
export function FamilyInvites({ orgId, classrooms, canManage = true }: { orgId: string; classrooms: ClassroomView[]; canManage?: boolean }) {
  const qc = useQueryClient();
  const invites = useFamilyInvites(orgId);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  // Keep the last panel's wording while the sheet slides away.
  const last = useRef<Panel | null>(null);
  if (panel) last.current = panel;
  const shown = panel ?? last.current;

  const roomName = (id: string | null) => classrooms.find((c) => c.id === id)?.name ?? '';
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.familyInvites(orgId) });

  /** One request at a time. Returns the invite the server answered with, or null after showing why not. */
  const run = async (key: string, call: () => Promise<{ invite: FamilyInviteView }>, onError: (m: string) => void) => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(key);
    try {
      const res = await call();
      haptics.success();
      refresh();
      return res.invite;
    } catch (e) {
      haptics.error();
      onError(inviteError(e));
      return null;
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  const resend = async (i: FamilyInviteView) => {
    const sent = await run(`resend:${i.id}`, () => api<{ invite: FamilyInviteView }>(`/family-invites/${encodeURIComponent(i.id)}/resend`, { method: 'POST' }), (m) => toast.error(m));
    if (sent) toast.success(`Invite sent to ${sent.emailMasked}`);
  };

  const closePanel = () => {
    if (busy) return;
    setPanel(null);
    setError(null);
    setEmail('');
  };

  const fix = async () => {
    if (!panel || !looksLikeEmail(email)) return;
    const id = panel.invite.id;
    const sent = await run(`fix:${id}`, () => api<{ invite: FamilyInviteView }>(`/family-invites/${encodeURIComponent(id)}/email`, { method: 'PUT', json: { email: cleanEmail(email) } }), setError);
    if (sent) {
      toast.success(`Invite sent to ${sent.emailMasked}`);
      setPanel(null);
      setEmail('');
    }
  };

  const cancel = async () => {
    if (!panel) return;
    const id = panel.invite.id;
    const done = await run(`cancel:${id}`, () => api<{ invite: FamilyInviteView }>(`/family-invites/${encodeURIComponent(id)}/cancel`, { method: 'POST' }), setError);
    if (done) {
      toast.success('Invite cancelled');
      setPanel(null);
    }
  };

  if (invites.isPending) return <Skeleton shape="card" count={3} />;
  if (invites.isError) return <ErrorState onRetry={() => void invites.refetch()} retrying={invites.isFetching} />;

  return (
    <>
      {invites.data.length === 0 ? (
        <EmptyState asset="empty.noChildren" title="No invites yet" body="Invite a family by email. You can see here when they open it and join." />
      ) : (
        <ul className="grid grid-cols-1 gap-2 min-[900px]:grid-cols-2">
          {invites.data.map((i) => {
            const chip = statusChip(i);
            return (
              <li key={i.id} aria-label={i.childName} className="flex flex-col gap-2 rounded-card border-card border-line bg-white p-3">
                <div className="min-w-0">
                  <p className="truncate text-[17px] font-semibold leading-tight">{i.childName}</p>
                  <p className="truncate text-[13px] text-mutedText">{[roomName(i.classroomId), i.emailMasked].filter(Boolean).join(' · ') || i.emailMasked}</p>
                  <div className="mt-1">
                    <Badge tone={chip.tone}>{chip.text}</Badge>
                  </div>
                </div>
                {canManage && canAct(i) ? (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="white" aria-label={`Resend invite for ${i.childName}`} loading={busy === `resend:${i.id}`} disabled={!!busy} onClick={() => void resend(i)}>
                      Resend
                    </Button>
                    <Button size="sm" variant="white" aria-label={`Fix email for ${i.childName}`} disabled={!!busy} onClick={() => setPanel({ kind: 'fix', invite: i })}>
                      Fix email
                    </Button>
                    <Button size="sm" variant="ghost" aria-label={`Cancel invite for ${i.childName}`} disabled={!!busy} onClick={() => setPanel({ kind: 'cancel', invite: i })}>
                      Cancel
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <Sheet
        open={panel?.kind === 'fix'}
        onClose={closePanel}
        title="Fix email"
        footer={
          <Button fullWidth loading={busy?.startsWith('fix:')} disabled={!looksLikeEmail(email)} onClick={() => void fix()}>
            Send to this email
          </Button>
        }
      >
        <form
          className="flex flex-col gap-3 py-2"
          onSubmit={(e) => {
            e.preventDefault();
            void fix();
          }}
        >
          <p className="text-[15px]">
            {shown ? `We'll stop the old invite for ${shown.invite.childName} and send a new one.` : ''}
          </p>
          <Field label="Correct email" type="email" inputMode="email" autoComplete="off" autoCapitalize="none" value={email} maxLength={254} onChange={(e) => {
              setEmail(e.target.value);
              setError(null);
            }} />
          {error ? (
            <p role="alert" className="rounded-card bg-flag p-3 text-[14px]">
              {error}
            </p>
          ) : null}
          <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
        </form>
      </Sheet>

      <Sheet
        open={panel?.kind === 'cancel'}
        onClose={closePanel}
        title="Cancel this invite?"
        footer={
          <div className="flex gap-2">
            <Button fullWidth variant="white" onClick={closePanel} disabled={!!busy}>
              Keep it
            </Button>
            <Button fullWidth variant="coral" loading={busy?.startsWith('cancel:')} onClick={() => void cancel()}>
              Yes, cancel it
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3 py-2">
          <p className="text-[15px]">{shown ? `The link we emailed for ${shown.invite.childName} will stop working.` : ''}</p>
          {error ? (
            <p role="alert" className="rounded-card bg-flag p-3 text-[14px]">
              {error}
            </p>
          ) : null}
        </div>
      </Sheet>
    </>
  );
}
