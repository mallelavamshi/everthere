import { useCallback, useEffect, useRef, useState } from 'react';
import { useClerk } from '@clerk/react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { ChildView } from '@everthere/shared';
import { api } from '../../lib/api';
import { onAppResume } from '../../lib/native';
import { qk } from '../../lib/queries';
import { signOutAndClear } from '../../lib/session';
import { useSession } from '../../shell/SessionContext';
import { Button, Sheet, toast } from '../../ui';
import {
  acceptPendingDirectorInvite,
  acceptPendingInvite,
  EXPIRED_COPY,
  maskEmail,
  wrongEmailCopy,
  EXPIRED_DIRECTOR_COPY,
  peekPendingInvite,
  type AcceptResult,
  type InvitePeek,
} from './acceptInvite';
import { getPendingToken, onPendingInvite } from './pendingInvite';

/** Which invite: the one waiting on this phone (no id), or one from the "invited you" prompt. */
interface Source {
  inviteId?: string;
}
type Ui = { kind: 'pick'; source: Source; key: string | null; names: InvitePeek; children: ChildView[] } | { kind: 'wrong'; message: string } | null;
interface MyInvite {
  id: string;
  orgName: string;
  childName: string;
}

// Remembered for this app launch only: invites that already got a "wrong email" answer, and pickers the parent closed.
// Neither is asked again until a new link arrives (a different token) or the app restarts.
const wrongEmailFor = new Set<string>();
const pickerClosedFor = new Set<string>();
// Waiting tokens the server said need the "I'm the parent" step first: not tried again until that step is done.
const consentWaitFor = new Set<string>();
const memoryKey = (userId: string, kind: 'invite' | 'director', token: string) => `${userId}:${kind}:${token}`;
/** Tests: a fresh launch. */
export function forgetInviteAnswers(): void {
  wrongEmailFor.clear();
  pickerClosedFor.clear();
  consentWaitFor.clear();
}

/**
 * Everything about taking a daycare's invite, mounted once the parent is signed in:
 *  - an invite waiting from a link or the store (runs right away, and again when the app comes back to the front),
 *  - the child picker when the family already has children,
 *  - the wrong-email message with a way to sign in with another email,
 *  - the safety-net prompt for invites addressed to this email.
 */
export function InviteBridge() {
  const { me, device } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { signOut } = useClerk();
  const userId = me.user.id;
  const myMask = maskEmail(me.user.email);
  const [ui, setUiState] = useState<Ui>(null);
  const [noneWaiting, setNoneWaiting] = useState(false);
  const [notNow, setNotNow] = useState<ReadonlySet<string>>(new Set());
  const [waitConsent, setWaitConsent] = useState<ReadonlySet<string>>(new Set());
  const [acting, setActing] = useState<string | null>(null);
  const [mineRev, setMineRev] = useState(0);
  const running = useRef(false);
  const live = useRef(true);
  // The latest of everything the long-lived effect below calls, so the effect itself never restarts.
  const uiRef = useRef<Ui>(null);
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const qcRef = useRef(qc);
  qcRef.current = qc;
  const myMaskRef = useRef(myMask);
  myMaskRef.current = myMask;
  const setUi = useCallback((u: Ui) => {
    uiRef.current = u;
    setUiState(u);
  }, []);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const wrongEmail = useCallback(
    (kind: 'invite' | 'director', token: string | null, message: string) => {
      if (token) wrongEmailFor.add(memoryKey(userId, kind, token));
      if (live.current && !uiRef.current) setUi({ kind: 'wrong', message });
    },
    [setUi, userId],
  );

  /** Shows what happened. `inviteId` is set for the safety-net prompt. */
  const finish = useCallback(
    async (r: AcceptResult, kind: 'invite' | 'director', inviteId?: string): Promise<void> => {
      switch (r.status) {
        case 'accepted':
          if (kind === 'director') {
            toast.success("You're set up to manage your daycare.");
            navigateRef.current('/', { replace: true });
          } else {
            toast.success(r.orgName ? `You're connected to ${r.orgName}.` : "You're connected.");
          }
          void qcRef.current.invalidateQueries();
          setMineRev((n) => n + 1);
          return;
        case 'expired':
          // A dead token from the store's install record (often an invite already used before a reinstall) goes quietly.
          if (!r.quiet) toast.error(kind === 'director' ? EXPIRED_DIRECTOR_COPY : EXPIRED_COPY);
          return;
        case 'wrong_email': {
          const token = await getPendingToken(kind);
          wrongEmail(kind, inviteId ? null : token, r.message);
          return;
        }
        case 'consent':
          // A waiting token is simply kept and tried again right after the consent step. A prompt's Accept can't wait that way.
          if (inviteId) {
            setWaitConsent((s) => new Set(s).add(inviteId));
            toast.info('Add your child first, then try again.');
          } else {
            const token = await getPendingToken(kind);
            if (token) consentWaitFor.add(memoryKey(userId, kind, token));
          }
          return;
        case 'failed':
          toast.error(r.message);
          return;
        default:
          return;
      }
    },
    [wrongEmail, userId],
  );

  const fetchChildren = useCallback(async (): Promise<ChildView[]> => {
    try {
      return await qcRef.current.fetchQuery({ queryKey: qk.children(), queryFn: () => api<{ children: ChildView[] }>('/children').then((r) => r.children), staleTime: 0 });
    } catch {
      return [];
    }
  }, []);

  /** Accepts, but first asks which child when the family already has some. */
  const begin = useCallback(
    async (source: Source, known?: InvitePeek): Promise<void> => {
      if (uiRef.current) return; // one sheet at a time
      const kids = await fetchChildren();
      if (kids.length > 0) {
        let names = known;
        if (!names) {
          const { peek, dead, quiet } = await peekPendingInvite(api);
          if (dead) {
            await finish(quiet ? { status: 'expired', quiet } : { status: 'expired' }, 'invite');
            return;
          }
          if (!peek) return; // can't reach us: it stays waiting for the next resume
          names = peek;
          // The invite belongs to one email: don't ask which child before we know this is the right account.
          if (peek.emailMasked && peek.emailMasked !== myMaskRef.current) {
            wrongEmail('invite', await getPendingToken('invite'), wrongEmailCopy(peek.emailMasked));
            return;
          }
        }
        const token = source.inviteId ? null : await getPendingToken('invite');
        if (live.current && !uiRef.current) setUi({ kind: 'pick', source, key: token ? memoryKey(userId, 'invite', token) : null, names, children: kids });
        return;
      }
      await finish(await acceptPendingInvite(api, source), 'invite', source.inviteId);
    },
    [fetchChildren, finish, setUi, userId, wrongEmail],
  );

  const run = useCallback(async () => {
    if (running.current || device || uiRef.current) return;
    running.current = true;
    try {
      const director = await getPendingToken('director');
      if (director && !wrongEmailFor.has(memoryKey(userId, 'director', director)) && !consentWaitFor.has(memoryKey(userId, 'director', director))) {
        await finish(await acceptPendingDirectorInvite(api), 'director');
      }
      const token = await getPendingToken('invite');
      if (token && !uiRef.current && !wrongEmailFor.has(memoryKey(userId, 'invite', token)) && !pickerClosedFor.has(memoryKey(userId, 'invite', token)) && !consentWaitFor.has(memoryKey(userId, 'invite', token))) {
        await begin({});
      }
    } finally {
      running.current = false;
      // The prompt waits for the waiting invite to be settled, unless that one has already been told it's the wrong email.
      const [fam, dir] = await Promise.all([getPendingToken('invite'), getPendingToken('director')]);
      const open = (k: 'invite' | 'director', t: string | null) => t !== null && !wrongEmailFor.has(memoryKey(userId, k, t));
      if (live.current) setNoneWaiting(!open('invite', fam) && !open('director', dir));
    }
  }, [begin, device, finish, userId]);

  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    void runRef.current();
    const offResume = onAppResume(() => void runRef.current());
    const offLink = onPendingInvite(() => {
      setWaitConsent(new Set());
      consentWaitFor.clear();
      setMineRev((n) => n + 1);
      void runRef.current();
    });
    return () => {
      offResume();
      offLink();
    };
  }, [userId, device]);

  // Kept out of the query cache on purpose: signing out clears the cache, and this must not come back after it.
  const [mine, setMine] = useState<MyInvite[]>([]);
  const idle = noneWaiting && !device && ui === null;
  useEffect(() => {
    if (!idle) return;
    let current = true;
    api<MyInvite[]>('/family-invites/mine')
      .then((list) => current && setMine(Array.isArray(list) ? list : []))
      .catch(() => current && setMine([]));
    return () => {
      current = false;
    };
  }, [idle, mineRev, userId]);
  const prompt = mine.find((i) => !notNow.has(i.id) && !waitConsent.has(i.id) && i.id !== acting);

  const accept = async (source: Source, existingChildId?: string) => {
    setUi(null);
    setActing(source.inviteId ?? null);
    try {
      await finish(await acceptPendingInvite(api, { ...source, ...(existingChildId ? { existingChildId } : {}) }), 'invite', source.inviteId);
    } finally {
      if (live.current) setActing(null);
    }
  };

  const closePicker = () => {
    const open = uiRef.current;
    if (open?.kind === 'pick') {
      if (open.key) pickerClosedFor.add(open.key);
      const id = open.source.inviteId;
      if (id) setNotNow((s) => new Set(s).add(id)); // closing a picker that came from the prompt is "Not now"
    }
    setUi(null);
    setActing(null);
  };

  return (
    <>
      <Sheet open={ui?.kind === 'pick'} onClose={closePicker} title={ui?.kind === 'pick' ? `Which child goes to ${ui.names.orgName}?` : ''}>
        {ui?.kind === 'pick' ? (
          <div className="flex flex-col gap-2 pb-2">
            {ui.children.map((c) => (
              <Button key={c.id} variant="white" fullWidth onClick={() => void accept(ui.source, c.id)}>
                {c.name}
              </Button>
            ))}
            <Button variant="sun" fullWidth onClick={() => void accept(ui.source)}>
              Add {ui.names.childName}
            </Button>
          </div>
        ) : null}
      </Sheet>

      <Sheet
        open={ui?.kind === 'wrong'}
        onClose={() => setUi(null)}
        title="Different email"
        footer={
          <Button
            fullWidth
            onClick={() => {
              setUi(null);
              void signOutAndClear(() => signOut(), qc);
            }}
          >
            Sign in with a different email
          </Button>
        }
      >
        {ui?.kind === 'wrong' ? <p className="py-2 text-[16px] leading-relaxed">{ui.message}</p> : null}
      </Sheet>

      <InvitePrompt
        invite={prompt}
        onAccept={(i) => {
          if (acting || uiRef.current) return;
          setActing(i.id); // hides the prompt at once: no second tap, and it is gone before the picker opens
          void begin({ inviteId: i.id }, { orgName: i.orgName, childName: i.childName }).finally(() => {
            if (live.current && uiRef.current?.kind !== 'pick') setActing(null);
          });
        }}
        onNotNow={(i) => setNotNow((s) => new Set(s).add(i.id))}
      />
    </>
  );
}

/** "<Daycare> invited you to connect <child>", with Accept and "Not now" (which hides it until the next launch). */
export function InvitePrompt({ invite, onAccept, onNotNow }: { invite?: MyInvite; onAccept: (i: MyInvite) => void; onNotNow: (i: MyInvite) => void }) {
  return (
    <Sheet
      open={!!invite}
      onClose={() => invite && onNotNow(invite)}
      title={invite ? `${invite.orgName} invited you to connect ${invite.childName}` : ''}
      footer={
        invite ? (
          <div className="flex flex-col gap-2">
            <Button fullWidth onClick={() => onAccept(invite)}>
              Accept
            </Button>
            <Button variant="ghost" fullWidth onClick={() => onNotNow(invite)}>
              Not now
            </Button>
          </div>
        ) : null
      }
    />
  );
}
