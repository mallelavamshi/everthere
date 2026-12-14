import { useRef, useState } from 'react';
import { useSelectedChild } from '../../lib/selectedChild';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CaregiversView, ChildView } from '@everthere/shared';
import { api, ApiError, friendlyMessage } from '../../lib/api';
import { haptics } from '../../lib/native';
import { qk, useCaregivers, useChildren, useNannies } from '../../lib/queries';
import { useSession } from '../../shell/SessionContext';
import { Avatar, Button, Card, Chip, EmptyState, ErrorState, Sheet, Skeleton, toast } from '../../ui';
import { ParentScreen } from '../parent/ParentScreen';
import { CaregiverRow, Switch } from './CaregiverRow';
import { InviteSheet, type InviteVariant } from './InviteSheet';
import { AddNannySheet } from './AddNannySheet';
import { generatePassword, nannyApi } from './nannyApi';
import { NannyCredentialsCard, type NannyCredentials } from './NannyCredentialsCard';

const MAX_TEACHERS = 5;
const MAX_NANNIES = 3;
const INVITE_LINK = 'Nanny has their own email?';
const coparentCta = (childName: string) => `Invite ${childName}'s other parent 💑`;

interface Target {
  id: string;
  name: string;
}

export function CaregiversTab() {
  const children = useChildren();
  const [pick, setPick] = useSelectedChild();
  const list = children.data ?? [];
  const focus = list.find((c) => c.id === pick) ?? list[0];

  return (
    <ParentScreen tab="caregivers" title="Caregivers">
      {children.isPending ? (
        <Skeleton shape="card" count={2} />
      ) : children.isError ? (
        <ErrorState onRetry={() => void children.refetch()} retrying={children.isFetching} />
      ) : !focus ? (
        <NoChildren />
      ) : (
        <div className="flex flex-col gap-3 pt-1">
          {list.length > 1 ? (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Choose a child">
              {list.map((c) => (
                <Chip
                  key={c.id}
                  selected={c.id === focus.id}
                  icon={<Avatar src={c.photoUrl} emoji={c.photoUrl ? undefined : c.name.charAt(0).toUpperCase()} size={24} />}
                  onClick={() => setPick(c.id)}
                >
                  {c.name}
                </Chip>
              ))}
            </div>
          ) : null}
          <ChildCaregivers key={focus.id} child={focus} siblings={list.filter((c) => c.familyId === focus.familyId)} />
        </div>
      )}
    </ParentScreen>
  );
}

function NoChildren() {
  const navigate = useNavigate();
  return (
    <EmptyState
      asset="empty.noChildren"
      title="Add your little one first"
      body="Once you add your child you can invite grandparents, nannies and a co-parent."
      action={{ label: 'Add your child', onClick: () => navigate('/parent/children/new') }}
    />
  );
}

function ChildCaregivers({ child, siblings }: { child: ChildView; siblings: ChildView[] }) {
  const { me } = useSession();
  const qc = useQueryClient();
  const cg = useCaregivers(child.id);
  const [invite, setInvite] = useState<InviteVariant | null>(null);
  const [removing, setRemoving] = useState<Target | null>(null);
  const nannies = useNannies(child.familyId);
  const [addOpen, setAddOpen] = useState(false);
  const [nannyAct, setNannyAct] = useState<{ kind: 'reset' | 'remove'; id: string; name: string; username: string } | null>(null);
  const [creds, setCreds] = useState<NannyCredentials | null>(null);
  const lastNanny = useRef('');
  if (nannyAct) lastNanny.current = nannyAct.name;
  const nannyName = nannyAct?.name ?? lastNanny.current;
  const lastRemoved = useRef('');
  if (removing) lastRemoved.current = removing.name;
  const removedName = removing?.name ?? lastRemoved.current;
  const demo = me.user.isDemo;
  const key = qk.caregivers(child.id);
  const base = `/children/${encodeURIComponent(child.id)}/caregivers`;

  const toggle = useMutation({
    mutationFn: ({ connectionId, next }: { connectionId: string; next: boolean }) =>
      api(`${base}/${encodeURIComponent(connectionId)}`, { method: 'PATCH', json: { transcriptAccess: next } }),
    onMutate: async ({ connectionId, next }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<CaregiversView>(key);
      if (prev) {
        qc.setQueryData<CaregiversView>(key, {
          ...prev,
          daycare: prev.daycare && prev.daycare.connectionId === connectionId ? { ...prev.daycare, transcriptAccess: next } : prev.daycare,
          home: prev.home.map((h) => (h.connectionId === connectionId ? { ...h, transcriptAccess: next } : h)),
        });
      }
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      haptics.error();
      toast.error(e instanceof ApiError && e.code === 'DEMO_READ_ONLY' ? friendlyMessage(e.code) : "We couldn't save that change. Please try again.");
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });

  const remove = useMutation({
    mutationFn: (connectionId: string) => api(`${base}/${encodeURIComponent(connectionId)}`, { method: 'DELETE' }),
    onSuccess: () => {
      setRemoving(null);
      haptics.success();
      toast.success('Removed');
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => {
      haptics.error();
      toast.error(e instanceof ApiError ? friendlyMessage(e.code) : "We couldn't remove them. Please try again.");
    },
  });

  const resetNanny = useMutation({
    mutationFn: async (n: { id: string; name: string; username: string }) => {
      const password = generatePassword();
      await nannyApi.resetPassword(n.id, password);
      return { name: n.name, username: n.username, password };
    },
    onSuccess: (c) => {
      setNannyAct(null);
      haptics.success();
      setCreds(c);
    },
    onError: (e) => {
      haptics.error();
      toast.error(e instanceof ApiError ? friendlyMessage(e.code) : "We couldn't reset that. Please try again.");
    },
  });

  const removeNanny = useMutation({
    mutationFn: (id: string) => nannyApi.remove(id),
    onSuccess: () => {
      setNannyAct(null);
      haptics.success();
      toast.success('Removed');
      void qc.invalidateQueries({ queryKey: qk.nannies(child.familyId ?? '') });
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => {
      haptics.error();
      toast.error(e instanceof ApiError ? friendlyMessage(e.code) : "We couldn't remove them. Please try again.");
    },
  });

  if (cg.isPending) return <Skeleton shape="card" count={3} />;
  if (cg.isError) return <ErrorState onRetry={() => void cg.refetch()} retrying={cg.isFetching} />;

  const { daycare } = cg.data;
  const nannyList = nannies.data?.nannies ?? [];
  const nannyIds = new Set(nannyList.map((n) => n.userId));
  const home = cg.data.home.filter((h) => !nannyIds.has(h.userId));
  const kidName = (id: string) => siblings.find((c) => c.id === id)?.name;
  const nanniesBlock = (
    <>
      {nannyList.length ? (
        <>
          <h2 className="mt-1 text-[18px] font-semibold text-ink">Nannies</h2>
          <ul className="flex flex-col gap-2">
            {nannyList.map((n) => (
              <li key={n.userId} className="flex flex-col gap-2 rounded-card border-card border-line bg-white p-3">
                <div className="flex items-center gap-3">
                  <Avatar name={n.name} size={44} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[17px] font-semibold text-ink">{n.name}</p>
                    <p className="truncate text-[13px] text-mutedText">
                      {n.username}
                      {n.childIds.length ? ` · ${n.childIds.map(kidName).filter(Boolean).join(', ')}` : ''}
                    </p>
                  </div>
                </div>
                {demo ? null : (
                  <div className="flex gap-2">
                    <Button variant="white" size="sm" aria-label={`Reset password for ${n.name}`} onClick={() => setNannyAct({ kind: 'reset', id: n.userId, name: n.name, username: n.username })}>
                      Reset password
                    </Button>
                    <Button variant="ghost" size="sm" aria-label={`Remove ${n.name}`} onClick={() => setNannyAct({ kind: 'remove', id: n.userId, name: n.name, username: n.username })}>
                      Remove
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
  const addActions = (
    <div className="flex flex-col gap-1">
      {nannyList.length >= MAX_NANNIES ? (
        <p className="text-center text-[14px] text-mutedText">You can have up to {MAX_NANNIES} nannies with a login.</p>
      ) : demo || !child.familyId ? null : (
        <Button fullWidth onClick={() => setAddOpen(true)}>Add a nanny 👵</Button>
      )}
      <Button variant="ghost" size="sm" fullWidth onClick={() => setInvite('home_caregiver')}>{INVITE_LINK}</Button>
    </div>
  );
  const sheets = (
    <>
      <InviteSheet open={invite !== null} onClose={() => setInvite(null)} variant={invite ?? 'home_caregiver'} kids={siblings} focusChild={child} />
      <AddNannySheet
        open={addOpen}
        onClose={() => setAddOpen(false)}
        familyId={child.familyId ?? ''}
        kids={siblings}
        focusChild={child}
        onCreated={() => void qc.invalidateQueries({ queryKey: key })}
      />
      <Sheet open={creds !== null} onClose={() => setCreds(null)} title="New password" footer={<Button fullWidth variant="white" onClick={() => setCreds(null)}>Done</Button>}>
        {creds ? <NannyCredentialsCard creds={creds} /> : null}
      </Sheet>
      <Sheet
        open={nannyAct?.kind === 'reset'}
        onClose={() => setNannyAct(null)}
        title={`Reset ${nannyName}'s password?`}
        footer={
          <div className="flex flex-col gap-2">
            <Button fullWidth loading={resetNanny.isPending} onClick={() => nannyAct && resetNanny.mutate(nannyAct)}>
              Make a new password
            </Button>
            <Button fullWidth variant="ghost" onClick={() => setNannyAct(null)}>
              Keep the old one
            </Button>
          </div>
        }
      >
        <p className="py-2 text-[16px] leading-relaxed text-ink">{nannyName} will need the new password to sign in. We will show it to you once so you can pass it on.</p>
      </Sheet>
      <Sheet
        open={nannyAct?.kind === 'remove'}
        onClose={() => setNannyAct(null)}
        title={`Remove ${nannyName}?`}
        footer={
          <div className="flex flex-col gap-2">
            <Button fullWidth variant="coral" loading={removeNanny.isPending} onClick={() => nannyAct && removeNanny.mutate(nannyAct.id)}>
              Remove {nannyName}
            </Button>
            <Button fullWidth variant="ghost" onClick={() => setNannyAct(null)}>
              Keep them
            </Button>
          </div>
        }
      >
        <p className="py-2 text-[16px] leading-relaxed text-ink">{nannyName} won&apos;t be able to sign in or start comfort calls anymore.</p>
      </Sheet>
      <Sheet
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={`Remove ${removedName}?`}
        footer={
          <div className="flex flex-col gap-2">
            <Button fullWidth variant="coral" loading={remove.isPending} onClick={() => removing && remove.mutate(removing.id)}>
              Remove {removedName}
            </Button>
            <Button fullWidth variant="ghost" onClick={() => setRemoving(null)}>
              Keep them
            </Button>
          </div>
        }
      >
        <p className="py-2 text-[16px] leading-relaxed text-ink">
          {removedName} won&apos;t be able to start comfort calls for {child.name} anymore.
        </p>
      </Sheet>
    </>
  );

  if (!daycare && home.length === 0 && nannyList.length === 0) {
    return (
      <>
        <EmptyState
          asset="empty.noCaregivers"
          title="Your village, all in one place"
          body={`Grandparents, nannies and daycare teachers you trust will show up here, so your avatar can be there wherever ${child.name} is.`}
          action={
            <div className="flex flex-col gap-2">
              {addActions}
              <Button variant="white" onClick={() => setInvite('co_parent')}>{coparentCta(child.name)}</Button>
            </div>
          }
        />
        {sheets}
      </>
    );
  }

  const shown = daycare?.teachers.slice(0, MAX_TEACHERS) ?? [];
  const extra = (daycare?.teachers.length ?? 0) - shown.length;
  return (
    <>
      {demo ? <p className="text-center text-[13px] text-mutedText">Demo account — view only</p> : null}
      {daycare ? (
        <Card tone="sky" className="flex flex-col gap-3 p-4" aria-label="Daycare">
          <div className="flex items-center gap-3">
            <Avatar name={daycare.org.name} size={48} ring />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[18px] font-semibold text-ink">{daycare.org.name}</p>
              <p className="text-[13px] text-mutedText">{child.name}&apos;s daycare</p>
            </div>
          </div>
          {shown.length ? (
            <div className="flex items-center">
              {shown.map((t, i) => (
                <span key={t.userId} className={i ? '-ml-2' : ''}>
                  <Avatar name={t.name} size={36} />
                </span>
              ))}
              {extra > 0 ? <span className="ml-2 text-[14px] font-semibold text-ink">+{extra}</span> : null}
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p id="daycare-access" className="text-[15px] font-semibold text-ink">
                Daycare can read full conversations
              </p>
              <p className="text-[13px] text-mutedText">Teachers always see summaries and flags</p>
            </div>
            <Switch
              checked={daycare.transcriptAccess}
              labelledBy="daycare-access"
              disabled={demo || (toggle.isPending && toggle.variables?.connectionId === daycare.connectionId)}
              onChange={(next) => toggle.mutate({ connectionId: daycare.connectionId, next })}
            />
          </div>
        </Card>
      ) : null}

      {nanniesBlock}
      {home.length ? (
        <>
          <h2 className="mt-1 text-[18px] font-semibold text-ink">At home</h2>
          <ul className="flex flex-col gap-2">
            {home.map((h) => (
              <CaregiverRow
                key={h.connectionId}
                caregiverId={h.connectionId}
                name={h.name}
                transcriptAccess={h.transcriptAccess}
                onToggle={(next) => toggle.mutate({ connectionId: h.connectionId, next })}
                disabled={demo || (toggle.isPending && toggle.variables?.connectionId === h.connectionId)}
                onRemove={demo ? undefined : () => setRemoving({ id: h.connectionId, name: h.name })}
              />
            ))}
          </ul>
        </>
      ) : null}

      <div className="flex flex-col gap-2 pt-2">
        {addActions}
        <Button fullWidth variant="white" onClick={() => setInvite('co_parent')}>{coparentCta(child.name)}</Button>
      </div>
      {sheets}
    </>
  );
}
