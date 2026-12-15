import { useRef, useState } from 'react';
import clsx from 'clsx';
import { useQueryClient } from '@tanstack/react-query';
import type { ClassroomView, FamilyInviteView } from '@everthere/shared';
import { api, ApiError, friendlyMessage } from '../../lib/api';
import { haptics } from '../../lib/native';
import { qk } from '../../lib/queries';
import { Button, Field, Sheet } from '../../ui';
import { Emblem } from './Emblem';

/** What we send: trimmed and lowercased, like the server does. */
export const cleanEmail = (s: string) => s.trim().toLowerCase();
export const looksLikeEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail(s)) && cleanEmail(s).length <= 254;

/** Server text that is for developers: a `field:` prefix, a camelCase name, or a body-parsing complaint. */
const technical = (m: string) => /^\s*[\w.]+\s*:/.test(m) || /[a-z][A-Z]/.test(m) || /json|zod|undefined|null|\{|\}/i.test(m);

/**
 * What the daycare reads when something goes wrong. The server's own wording (daily cap, resend limit, "can't be sent
 * again") is plain English and shown as-is; anything technical becomes a plain sentence about email or the classroom.
 */
export const inviteError = (e: unknown): string => {
  if (!(e instanceof ApiError)) return friendlyMessage('INTERNAL');
  const m = (e.message ?? '').trim();
  const server = new Set(['RATE_LIMITED', 'INVALID', 'INTERNAL']).has(e.code);
  if (server && m && !technical(m)) return m;
  if (e.code === 'INVALID') {
    if (/email/i.test(m)) return 'Check the email address and try again.';
    if (/classroom/i.test(m)) return "That classroom isn't available any more. Pick another one.";
  }
  if (e.code === 'RATE_LIMITED' || e.code === 'INVALID' || e.code === 'INTERNAL') return 'Something went wrong. Please try again.';
  return friendlyMessage(e.code);
};

export interface InviteFamilySheetProps {
  open: boolean;
  onClose: () => void;
  orgId: string;
  classrooms: ClassroomView[];
}

/**
 * Invite a family by email: the parent's email, the child's name and the classroom. Then "Invite sent to p•••@gmail.com".
 * Mount it with a fresh `key` per opening, so it starts clean.
 */
export function InviteFamilySheet({ open, onClose, orgId, classrooms }: InviteFamilySheetProps) {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [childName, setChildName] = useState('');
  const [classroomId, setClassroomId] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const name = childName.trim();
  const canSend = looksLikeEmail(email) && name.length > 0 && classrooms.some((c) => c.id === classroomId);

  const send = async () => {
    if (!canSend || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ invite: FamilyInviteView }>(`/orgs/${encodeURIComponent(orgId)}/family-invites`, {
        method: 'POST',
        json: { email: cleanEmail(email), childName: name, classroomId },
      });
      setSentTo(res.invite.emailMasked);
      haptics.success();
      void qc.invalidateQueries({ queryKey: qk.familyInvites(orgId) });
    } catch (e) {
      haptics.error();
      setError(inviteError(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const noRooms = classrooms.length === 0;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Invite a family"
      footer={
        sentTo ? (
          <Button fullWidth onClick={onClose}>
            Done
          </Button>
        ) : noRooms ? null : (
          <Button fullWidth loading={busy} disabled={!canSend} onClick={() => void send()}>
            {error ? 'Try again' : 'Send invite'}
          </Button>
        )
      }
    >
      {sentTo ? (
        <p role="status" className="py-4 text-center text-[17px] font-semibold">
          Invite sent to {sentTo}
        </p>
      ) : noRooms ? (
        <p className="py-4 text-[15px] text-mutedText">Add a classroom first.</p>
      ) : (
        <form
          className="flex flex-col gap-4 py-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <Field label="Parent’s email" type="email" inputMode="email" autoComplete="off" autoCapitalize="none" value={email} maxLength={254} onChange={(e) => {
              setEmail(e.target.value);
              setError(null);
            }} />
          <Field label="Child’s name" value={childName} maxLength={60} autoCapitalize="words" enterKeyHint="done" onChange={(e) => {
              setChildName(e.target.value);
              setError(null);
            }} />
          <div className="flex flex-col gap-2">
            <p className="text-[14px] font-semibold">Classroom</p>
            <div role="radiogroup" aria-label="Classroom" className="grid grid-cols-2 gap-2">
              {classrooms.map((c) => {
                const on = c.id === classroomId;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    aria-label={c.name}
                    onClick={() => {
                      setClassroomId(c.id);
                      setError(null);
                      haptics.light();
                    }}
                    className={clsx('flex min-h-[56px] items-center gap-2 rounded-seg border-2 px-3 text-left', on ? 'border-ink bg-sun shadow-chunky' : 'border-line bg-white')}
                  >
                    <Emblem assetKey={c.assetKey} emoji={c.emoji} size={32} />
                    <span aria-hidden="true" className="min-w-0 truncate text-[15px] font-medium">
                      {c.name}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          {error ? (
            <p role="alert" className="rounded-card bg-flag p-3 text-[14px]">
              {error}
            </p>
          ) : null}
          <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
        </form>
      )}
    </Sheet>
  );
}
