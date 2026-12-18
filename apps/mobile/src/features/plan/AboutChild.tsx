import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ChildProfileView } from '@everthere/shared';
import { ApiError, friendlyMessage } from '../../lib/api';
import { haptics } from '../../lib/native';
import { qk, useAvatar, useChildren, usePlan, useProfile } from '../../lib/queries';
import { Button, ErrorState, Field, Screen, Skeleton, toast } from '../../ui';
import { aboutCopy } from './aboutCopy';
import { ChipInput } from './ChipInput';
import { MemoriesEditor } from './MemoriesEditor';
import { PROFILE_LIMITS, putProfile, type ProfileFields } from './profileApi';
import { missingForCall, readiness } from './readiness';
import { StoriesEditor } from './StoriesEditor';

const fieldsOf = (p: ChildProfileView): ProfileFields => ({
  loves: p.loves,
  people: p.people,
  comfortThings: p.comfortThings,
  words: p.words,
  neverTopics: p.neverTopics,
  hardThings: p.hardThings,
});
const same = (a: ProfileFields, b: ProfileFields) => JSON.stringify(a) === JSON.stringify(b);

function AboutForm({ profile, childId, childName, parentTitle, plan, goBack }: { profile: ChildProfileView; childId: string; childName: string; parentTitle: string | null; plan: Parameters<typeof readiness>[1]; goBack: () => void }) {
  const qc = useQueryClient();
  const [base, setBase] = useState(() => fieldsOf(profile));
  const [draft, setDraft] = useState(base);
  const copy = aboutCopy(childName);
  const set = <K extends keyof ProfileFields>(k: K, v: ProfileFields[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const dirty = !same(draft, base);

  const save = useMutation({
    mutationFn: (sent: ProfileFields) => putProfile(childId, sent),
    onSuccess: (_r, sent) => {
      setBase(sent);
      void qc.invalidateQueries({ queryKey: qk.profile(childId) });
      haptics.success();
      toast.success(`Saved. The avatar knows more about ${childName} now 💛`);
    },
    onError: (e) => {
      haptics.error();
      toast.error(e instanceof ApiError ? friendlyMessage(e.code) : friendlyMessage('INTERNAL'));
    },
  });

  // The meter counts what is saved plus what is typed, so it moves as the parent fills things in.
  const live = { ...profile, ...draft };
  const { percent, canCall } = readiness(live, plan, childName);
  const missing = missingForCall(live, plan, childName);
  const title = parentTitle || 'Your';

  return (
    <Screen
      title={`About ${childName}`}
      back={goBack}
      footer={
        <Button size="lg" fullWidth loading={save.isPending} disabled={!dirty} onClick={() => save.mutate(draft)}>
          Save
        </Button>
      }
    >
      <div className="flex flex-col gap-5 pb-2">
        <header className="flex flex-col gap-2">
          <h2 className="text-[20px] font-semibold leading-tight">
            {parentTitle ? `${parentTitle}'s` : 'Your'} avatar knows {childName}: {percent}%
          </h2>
          <div role="progressbar" aria-label={`${title} avatar knows ${childName}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-3 w-full overflow-hidden rounded-full border-2 border-ink bg-white">
            <div className="h-full bg-sun" style={{ width: `${percent}%` }} />
          </div>
          {!canCall ? (
            <div role="status">
              <p className="text-[14px] text-mutedText">To start calls, we still need:</p>
              <ul className="list-disc pl-5 text-[14px]">
                {missing.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </header>

        <ChipInput label={copy.loves.label} hint={copy.loves.hint} example={copy.loves.example} placeholder={copy.loves.placeholder} values={draft.loves} onChange={(v) => set('loves', v)} max={PROFILE_LIMITS.loves} maxLength={PROFILE_LIMITS.item} />
        <ChipInput label={copy.people.label} hint={copy.people.hint} example={copy.people.example} placeholder={copy.people.placeholder} values={draft.people} onChange={(v) => set('people', v)} max={PROFILE_LIMITS.people} maxLength={PROFILE_LIMITS.item} />
        <ChipInput label={copy.comfortThings.label} hint={copy.comfortThings.hint} example={copy.comfortThings.example} placeholder={copy.comfortThings.placeholder} values={draft.comfortThings} onChange={(v) => set('comfortThings', v)} max={PROFILE_LIMITS.comfortThings} maxLength={PROFILE_LIMITS.longItem} />
        <ChipInput label={copy.words.label} hint={copy.words.hint} example={copy.words.example} placeholder={copy.words.placeholder} values={draft.words} onChange={(v) => set('words', v)} max={PROFILE_LIMITS.words} maxLength={PROFILE_LIMITS.longItem} />
        <Field
          multiline
          label={copy.hardThings.label}
          hint={`${copy.hardThings.hint} ${copy.hardThings.example}`}
          placeholder={copy.hardThings.placeholder}
          value={draft.hardThings}
          maxLength={PROFILE_LIMITS.hardThings}
          rows={3}
          onChange={(e) => set('hardThings', e.target.value)}
        />
        <ChipInput label={copy.neverTopics.label} tone="coral" hint={copy.neverTopics.hint} example={copy.neverTopics.example} placeholder={copy.neverTopics.placeholder} values={draft.neverTopics} onChange={(v) => set('neverTopics', v)} max={PROFILE_LIMITS.neverTopics} maxLength={PROFILE_LIMITS.item} />

        <MemoriesEditor childId={childId} memories={profile.memories} copy={copy.memories} />
        <StoriesEditor childId={childId} stories={profile.stories} copy={copy.stories} />
      </div>
    </Screen>
  );
}

/** /parent/children/:childId/about */
export function AboutChild() {
  const { childId = '' } = useParams();
  const navigate = useNavigate();
  const children = useChildren();
  const avatars = useAvatar();
  const profile = useProfile(childId);
  const mine = avatars.data ?? [];
  const best = mine.find((a) => a.status === 'approved') ?? mine[0];
  const plan = usePlan(childId, best?.id);
  const goBack = () => navigate('/parent', { replace: true });

  if (profile.isError) {
    const err = profile.error;
    return (
      <Screen back={goBack}>
        <ErrorState offline={err instanceof ApiError && err.code === 'NETWORK'} body={err instanceof ApiError ? friendlyMessage(err.code) : undefined} onRetry={() => void profile.refetch()} retrying={profile.isFetching} />
      </Screen>
    );
  }
  if (profile.isPending || children.isPending || avatars.isPending || (!!best && plan.isPending)) {
    return (
      <Screen title="About your little one" back={goBack}>
        <div className="flex flex-col gap-4 pt-2">
          <Skeleton shape="line" width={240} height={28} />
          <Skeleton shape="chip" count={3} />
          <Skeleton shape="card" />
        </div>
      </Screen>
    );
  }
  const childName = children.data?.find((c) => c.id === childId)?.name ?? '';
  return (
    <AboutForm
      key={childId}
      profile={profile.data}
      childId={childId}
      childName={childName || 'your little one'}
      parentTitle={plan.data?.parentTitle ?? best?.parentTitle ?? null}
      plan={plan.data}
      goBack={goBack}
    />
  );
}

export default AboutChild;
