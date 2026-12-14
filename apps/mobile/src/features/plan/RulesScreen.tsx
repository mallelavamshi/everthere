import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, friendlyMessage } from '../../lib/api';
import { haptics } from '../../lib/native';
import { qk, useChildren } from '../../lib/queries';
import { Button, ErrorState, Screen, Segmented, Skeleton, toast } from '../../ui';
import { Switch } from '../caregivers/CaregiverRow';
import { LockedRules } from './LockedRules';
import { CALL_LENGTHS, CALLS_PER_DAY, DEFAULT_QUIET, fetchRules, putRules, timeLabel, type RulesView } from './rulesApi';

const same = (a: RulesView, b: RulesView) => JSON.stringify(a) === JSON.stringify(b);

function Row({ title, explain, control, labelId }: { title: string; explain: string; control: React.ReactNode; labelId: string }) {
  return (
    <section aria-labelledby={labelId} className="flex flex-col gap-2 rounded-card border-card border-line bg-white p-4">
      <h3 id={labelId} className="text-[16px] font-semibold leading-tight">
        {title}
      </h3>
      {control}
      <p className="text-[14px] leading-snug text-mutedText">{explain}</p>
    </section>
  );
}

function RulesForm({ rules, childId, childName, goBack }: { rules: RulesView; childId: string; childName: string; goBack: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [base, setBase] = useState(rules);
  const [draft, setDraft] = useState(rules);
  const dirty = !same(draft, base);
  const set = <K extends keyof RulesView>(k: K, v: RulesView[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const quietOn = draft.quietStart !== null && draft.quietEnd !== null;

  const save = useMutation({
    mutationFn: (sent: RulesView) => putRules(childId, sent),
    onSuccess: (_r, sent) => {
      setBase(sent);
      qc.setQueryData(qk.rules(childId), sent);
      haptics.success();
      toast.success('Saved. These rules start with the next call 💛');
    },
    onError: (e) => {
      haptics.error();
      toast.error(e instanceof ApiError ? friendlyMessage(e.code) : friendlyMessage('INTERNAL'));
    },
  });

  return (
    <Screen
      title="Rules"
      back={goBack}
      footer={
        <Button size="lg" fullWidth loading={save.isPending} disabled={!dirty} onClick={() => save.mutate(draft)}>
          Save
        </Button>
      }
    >
      <div className="flex flex-col gap-4 pb-2">
        <p className="text-[15px] leading-snug text-mutedText">How calls with {childName} work. You choose; the avatar and nannies follow.</p>

        <Row
          labelId="rule-length"
          title="Max call length"
          explain={`Calls end gently after ${draft.maxCallMin} minutes with a goodbye.`}
          control={
            <Segmented
              aria-label="Max call length"
              options={CALL_LENGTHS.map((n) => ({ value: String(n), label: `${n} min` }))}
              value={String(draft.maxCallMin)}
              onChange={(v) => set('maxCallMin', Number(v) as RulesView['maxCallMin'])}
            />
          }
        />

        <Row
          labelId="rule-perday"
          title="Calls per day"
          explain={draft.callsPerDay === null ? 'There is no daily limit on calls.' : `After ${draft.callsPerDay} ${draft.callsPerDay === 1 ? 'call' : 'calls'} in a day, the Call button rests until tomorrow.`}
          control={
            <Segmented
              aria-label="Calls per day"
              options={[...CALLS_PER_DAY.map((n) => ({ value: String(n), label: String(n) })), { value: 'none', label: 'No limit' }]}
              value={draft.callsPerDay === null ? 'none' : String(draft.callsPerDay)}
              onChange={(v) => set('callsPerDay', v === 'none' ? null : Number(v))}
            />
          }
        />

        <Row
          labelId="rule-quiet"
          title="Quiet hours"
          explain={quietOn ? `No calls between ${timeLabel(draft.quietStart!)} and ${timeLabel(draft.quietEnd!)}.` : 'Turn this on to pick a time when calls rest.'}
          control={
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <span id="rule-quiet-switch" className="text-[15px]">
                  Rest at set times
                </span>
                <Switch
                  checked={quietOn}
                  labelledBy="rule-quiet-switch"
                  onChange={(on) => setDraft((d) => ({ ...d, quietStart: on ? DEFAULT_QUIET.start : null, quietEnd: on ? DEFAULT_QUIET.end : null }))}
                />
              </div>
              {quietOn ? (
                <div className="flex items-center gap-3 text-[15px]">
                  <label className="flex items-center gap-2">
                    From
                    <input type="time" value={draft.quietStart!} onChange={(e) => e.target.value && set('quietStart', e.target.value)} className="min-h-[44px] rounded-seg border-2 border-ink/80 bg-white px-2" />
                  </label>
                  <label className="flex items-center gap-2">
                    To
                    <input type="time" value={draft.quietEnd!} onChange={(e) => e.target.value && set('quietEnd', e.target.value)} className="min-h-[44px] rounded-seg border-2 border-ink/80 bg-white px-2" />
                  </label>
                </div>
              ) : null}
            </div>
          }
        />

        <Row
          labelId="rule-tell"
          title="Tell me"
          explain="You'll get a notification when a call starts."
          control={
            <div className="flex items-center justify-between gap-3">
              <span id="rule-tell-switch" className="text-[15px]">
                Notify me when a call starts
              </span>
              <Switch checked={draft.notifyOnStart} labelledBy="rule-tell-switch" onChange={(v) => set('notifyOnStart', v)} />
            </div>
          }
        />

        <Row
          labelId="rule-transcripts"
          title="Nanny can read transcripts"
          explain="Your nanny can read what was said in each call."
          control={
            <button
              type="button"
              onClick={() => navigate('/parent/caregivers')}
              className="flex min-h-[44px] w-full items-center justify-between rounded-full border-2 border-ink bg-cream px-4 text-[15px] font-semibold active:bg-sun/40"
            >
              <span>Choose for each nanny</span>
              <span aria-hidden="true">›</span>
            </button>
          }
        />

        <button type="button" onClick={() => navigate(`/parent/children/${childId}/about`)} className="text-left text-[14px] font-semibold underline underline-offset-2">
          Topics to avoid are in About {childName}.
        </button>

        <LockedRules />
      </div>
    </Screen>
  );
}

/** /parent/children/:childId/rules */
export function RulesScreen() {
  const { childId = '' } = useParams();
  const navigate = useNavigate();
  const children = useChildren();
  const rules = useQuery({ queryKey: qk.rules(childId), queryFn: ({ signal }) => fetchRules(childId, signal), enabled: !!childId });
  const goBack = () => navigate('/parent', { replace: true });

  if (rules.isError) {
    const err = rules.error;
    return (
      <Screen back={goBack}>
        <ErrorState offline={err instanceof ApiError && err.code === 'NETWORK'} body={err instanceof ApiError ? friendlyMessage(err.code) : undefined} onRetry={() => void rules.refetch()} retrying={rules.isFetching} />
      </Screen>
    );
  }
  if (rules.isPending || children.isPending) {
    return (
      <Screen title="Rules" back={goBack}>
        <div className="flex flex-col gap-4 pt-2">
          <Skeleton shape="card" />
          <Skeleton shape="card" />
          <Skeleton shape="card" />
        </div>
      </Screen>
    );
  }
  const childName = children.data?.find((c) => c.id === childId)?.name || 'your little one';
  return <RulesForm key={childId} rules={rules.data} childId={childId} childName={childName} goBack={goBack} />;
}

export default RulesScreen;
