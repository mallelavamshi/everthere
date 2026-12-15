import { useCallback, useEffect, useRef, useState } from 'react';
import { useClerk } from '@clerk/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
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
type Ui = { kind: 'pick'; source: Source; names: InvitePeek; children: ChildView[] } | { kind: 'wrong'; message: string; director: boolean } | null;
interface MyInvite {
  id: string;
  orgName: string;
  childName: string;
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
  const [ui, setUi] = useState<Ui>(null);
  const [noneWaiting, setNoneWaiting] = useState(false);
  const [notNow, setNotNow] = useState<ReadonlySet<string>>(new Set());
  const [acting, setActing] = useState<string | null>(null);
  const running = useRef(false);
  const wrongShown = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const fresh = useCallback(() => {
    void qc.invalidateQueries();
  }, [qc]);

  /** Shows what happened. Returns true when the invite is settled (nothing more to do with it now). */
  const finish = useCallback(
    (r: AcceptResult, director: boolean): boolean => {
      switch (r.status) {
        case 'accepted':
          if (director) {
            toast.success("You're set up to manage your daycare.");
            fresh();
            navigate('/', { replace: true });
          } else {
            toast.success(r.orgName ? `You're connected to ${r.orgName}.` : "You're connected.");
            fresh();
          }
          return true;
        case 'expired':
          toast.error(director ? EXPIRED_DIRECTOR_COPY : EXPIRED_COPY);
          return true;
        case 'wrong_email':
          if (!wrongShown.current && live.current) {
            wrongShown.current = true;
            setUi({ kind: 'wrong', message: r.message, director });
          }
          return false;
        case 'failed':
          toast.error(r.message);
          return true;
        default:
          return false;
      }
    },
    [fresh, navigate],
  );

  const fetchChildren = useCallback(async (): Promise<ChildView[]> => {
    try {
      return await qc.fetchQuery({ queryKey: qk.children(), queryFn: () => api<{ children: ChildView[] }>('/children').then((r) => r.children), staleTime: 0 });
    } catch {
      return [];
    }
  }, [qc]);

  /** Accepts, but first asks which child when the family already has some. */
  const begin = useCallback(
    async (source: Source, known?: InvitePeek): Promise<void> => {
      const kids = await fetchChildren();
      if (kids.length > 0) {
        let names = known;
        if (!names) {
          const { peek, dead } = await peekPendingInvite(api);
          if (dead) {
            finish({ status: 'expired' }, false);
            return;
          }
          if (!peek) return; // can't reach us: it stays waiting for the next resume
          names = peek;
        }
        if (live.current) setUi({ kind: 'pick', source, names, children: kids });
        return;
      }
      finish(await acceptPendingInvite(api, source), false);
    },
    [fetchChildren, finish],
  );

  const run = useCallback(async () => {
    if (running.current || device) return;
    running.current = true;
    try {
      if (await getPendingToken('director')) finish(await acceptPendingDirectorInvite(api), true);
      if (await getPendingToken('invite')) await begin({});
    } finally {
      running.current = false;
      if (live.current) setNoneWaiting(!(await getPendingToken('invite')) && !(await getPendingToken('director')));
    }
  }, [begin, device, finish]);

  useEffect(() => {
    void run();
    const offResume = onAppResume(() => void run());
    const offLink = onPendingInvite(() => void run());
    return () => {
      offResume();
      offLink();
    };
  }, [run, userId]);

  const mine = useQuery({
    queryKey: qk.invitesForMe(),
    queryFn: ({ signal }) => api<MyInvite[]>('/family-invites/mine', { signal }),
    enabled: noneWaiting && !device && ui === null,
    retry: false,
  });
  const prompt = (Array.isArray(mine.data) ? mine.data : []).find((i) => !notNow.has(i.id) && i.id !== acting);

  const accept = async (source: Source, existingChildId?: string) => {
    setUi(null);
    setActing(source.inviteId ?? null);
    try {
      finish(await acceptPendingInvite(api, { ...source, ...(existingChildId ? { existingChildId } : {}) }), false);
    } finally {
      if (live.current) setActing(null);
    }
  };

  return (
    <>
      <Sheet
        open={ui?.kind === 'pick'}
        onClose={() => setUi(null)}
        title={ui?.kind === 'pick' ? `Which child goes to ${ui.names.orgName}?` : ''}
      >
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
        onAccept={(i) => void begin({ inviteId: i.id }, { orgName: i.orgName, childName: i.childName })}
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
