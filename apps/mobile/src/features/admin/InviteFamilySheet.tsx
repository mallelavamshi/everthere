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

/** The server's own words for limits and refusals (they are plain English); our wording for everything else. */
const SERVER_WORDS: ReadonlySet<string> = new Set(['RATE_LIMITED', 'INVALID', 'INTERNAL']);
export const inviteError = (e: unknown): string =>
  e instanceof ApiError ? (SERVER_WORDS.has(e.code) && e.message ? e.message : friendlyMessage(e.code)) : friendlyMessage('INTERNAL');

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
          <Field label="Parent’s email" type="email" inputMode="email" autoComplete="off" autoCapitalize="none" value={email} maxLength={254} onChange={(e) => setEmail(e.target.value)} />
          <Field label="Child’s name" value={childName} maxLength={60} autoCapitalize="words" enterKeyHint="done" onChange={(e) => setChildName(e.target.value)} />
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
