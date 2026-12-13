import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { NANNY_USERNAME_RE, type ChildView } from '@everthere/shared';
import { ApiError, friendlyMessage } from '../../lib/api';
import { haptics } from '../../lib/native';
import { qk } from '../../lib/queries';
import { Avatar, Button, Chip, Field, Sheet } from '../../ui';
import { generatePassword, nannyApi, suggestUsername } from './nannyApi';
import { NannyCredentialsCard, type NannyCredentials } from './NannyCredentialsCard';

export interface AddNannySheetProps {
  open: boolean;
  onClose: () => void;
  familyId: string;
  kids: ChildView[];
  /** The child the Caregivers tab is showing: preselected. */
  focusChild?: ChildView;
  /** Called once the nanny is saved, so the list can refresh. */
  onCreated?: () => void;
}

/** Make a login for a nanny: name, username, password and which little ones she can comfort. */
export function AddNannySheet({ open, onClose, familyId, kids, focusChild, onCreated }: AddNannySheetProps) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [edited, setEdited] = useState(false);
  const [password, setPassword] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creds, setCreds] = useState<NannyCredentials | null>(null);
  const inFlight = useRef(false);
  const kidsKey = kids.map((k) => k.id).join(',');

  useEffect(() => {
    if (!open) return;
    setName('');
    setUsername('');
    setEdited(false);
    setPassword(generatePassword());
    const first = focusChild?.id ?? (kids.length === 1 ? kids[0]!.id : undefined);
    setPicked(first ? [first] : []);
    setError(null);
    setCreds(null);
    setBusy(false);
    inFlight.current = false;
  }, [open, kidsKey, focusChild?.id]);

  const cleanName = name.trim();
  const cleanUser = username.trim().toLowerCase();
  const userOk = NANNY_USERNAME_RE.test(cleanUser);
  const ready = cleanName !== '' && userOk && password.length >= 8 && picked.length > 0;

  const save = async () => {
    if (!ready || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await nannyApi.create(familyId, { name: cleanName, username: cleanUser, password, childIds: picked });
      haptics.success();
      setCreds({ name: res.name, username: res.username, password });
      onCreated?.();
      void qc.invalidateQueries({ queryKey: qk.nannies(familyId) });
    } catch (e) {
      haptics.error();
      setError(e instanceof ApiError ? (e.code === 'INVALID' && e.message ? e.message : friendlyMessage(e.code)) : friendlyMessage('INTERNAL'));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={creds ? `${creds.name} can sign in` : 'Add a nanny'}
      footer={
        creds ? (
          <Button fullWidth variant="white" onClick={onClose}>
            Done
          </Button>
        ) : (
          <Button fullWidth loading={busy} disabled={!ready} onClick={() => void save()}>
            {error ? 'Try again' : 'Save'}
          </Button>
        )
      }
    >
      {creds ? (
        <NannyCredentialsCard creds={creds} />
      ) : (
        <div className="flex flex-col gap-4 py-2">
          <Field
            label="Name"
            autoComplete="off"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (!edited) setUsername(suggestUsername(e.target.value));
            }}
          />
          <Field
            label="Username"
            hint="4 to 20 letters, numbers or dots"
            autoComplete="off"
            autoCapitalize="none"
            value={username}
            error={username && !userOk ? 'Use 4 to 20 letters, numbers or dots' : undefined}
            onChange={(e) => {
              setEdited(true);
              setUsername(e.target.value);
            }}
          />
          <div className="flex items-end gap-2">
            <Field
              className="min-w-0 flex-1"
              label="Password"
              hint="We made one for you. You can change it."
              autoComplete="off"
              autoCapitalize="none"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <Button variant="white" size="sm" onClick={() => setPassword(generatePassword())}>
              New one
            </Button>
          </div>
          <div className="flex flex-col gap-2">
            <p className="text-[15px] text-ink">Which little ones can they comfort?</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Choose children">
              {kids.map((c) => (
                <Chip
                  key={c.id}
                  selected={picked.includes(c.id)}
                  icon={<Avatar src={c.photoUrl} emoji={c.photoUrl ? undefined : c.name.charAt(0).toUpperCase()} size={24} />}
                  onClick={() => setPicked((p) => (p.includes(c.id) ? p.filter((x) => x !== c.id) : [...p, c.id]))}
                >
                  {c.name}
                </Chip>
              ))}
            </div>
          </div>
          {error ? (
            <p role="alert" className="rounded-card bg-flag p-3 text-[14px] text-ink">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </Sheet>
  );
}
