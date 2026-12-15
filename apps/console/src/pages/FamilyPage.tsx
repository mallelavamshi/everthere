import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import type { CallHistoryView, FamilyBillingView, FamilyView, PlanStatus } from '@everthere/shared';
import { api, apiDownload, useMe } from '../api';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { DemoAvatarButton } from '../ui/DemoAvatarButton';
import { QueryState } from '../ui/QueryState';
import { Table } from '../ui/Table';
import { duration, money, relativeTime, shortDate } from '../ui/format';
import { avatarKind, avatarStatus, callKind, callStatus, daycareStatus, endedReason, flagCategory, productName, severity, timelineLabel } from '../ui/words';

type Confirmed = { reason: string; confirm?: string };

/** One thing staff are about to do: the words on the dialog, what it asks for, and how to send it. */
type Pending = {
  title: string;
  description: string;
  confirmText?: string;
  danger?: boolean;
  field?: { label: string; max: number; /** Staff must type the number again to confirm. */ confirmAgain?: boolean };
  run: (v: Confirmed, n: number) => Promise<void>;
  success: string;
};

const PLAN_WORDS: Record<PlanStatus, string> = {
  none: 'No plan',
  trial: 'Free trial',
  active: 'Paying',
  grace: 'Payment problem (still working)',
  cancelled: 'Cancelled (paid until the period ends)',
  expired: 'Ended',
};

const when = (ms: number) => `${shortDate(ms)} (${relativeTime(ms)})`;
const mins = (seconds: number) => Math.round(seconds / 60);

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => setDone(true), () => undefined);
      }}
    >
      {done ? 'Copied' : label}
    </button>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function FamilyPage() {
  const { id } = useParams();
  // Keyed by family, so anything held in state (a one-time password) is dropped when the page changes.
  return id ? <FamilyDetail key={id} id={id} /> : null;
}

function FamilyDetail({ id }: { id: string }) {
  const qc = useQueryClient();
  const me = useMe();
  const owner = me.data?.role === 'owner';
  const familyQuery = useQuery({ queryKey: ['family', id], queryFn: () => api<FamilyView>(`/owner-api/owner/families/${id}`) });
  const billingQuery = useQuery({ queryKey: ['family-billing', id], queryFn: () => api<FamilyBillingView>(`/owner-api/owner/families/${id}/billing`) });
  const callsQuery = useQuery({ queryKey: ['family-calls', id], queryFn: () => api<CallHistoryView>(`/owner-api/owner/calls?familyId=${encodeURIComponent(id)}`) });
  const [pending, setPending] = useState<Pending | null>(null);
  const [num, setNum] = useState('');
  const [notice, setNotice] = useState('');
  // The temporary password lives only here: never in the address, the query cache, storage or the console.
  const [secret, setSecret] = useState<{ who: string; password: string; signedOut: boolean } | null>(null);

  const f = familyQuery.data;
  const b = billingQuery.data;
  const base = `/owner-api/owner/families/${id}`;
  const post = (path: string, body: unknown, method = 'POST') => api<unknown>(path, { method, body });

  const ask = (p: Pending) => {
    setNum('');
    setNotice('');
    setPending(p);
  };
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['family', id] }), qc.invalidateQueries({ queryKey: ['family-billing', id] }), qc.invalidateQueries({ queryKey: ['family-calls', id] })]);

  const parentEmail = f?.parents[0]?.email.trim() ?? '';
  const parsed = Number(num);
  const numOk = pending?.field ? /^\d+$/.test(num.trim()) && parsed >= 1 && parsed <= pending.field.max : true;

  const btn = (label: string, p: Pending, danger = false) => (
    <button type="button" className={danger ? 'danger' : undefined} onClick={() => ask(p)}>{label}</button>
  );

  const userActions = (u: { id: string; suspendedAt: number | null }, confirmWith: string, name: string, nanny: boolean) => (
    <div className="actions">
      {owner
        ? u.suspendedAt === null
          ? btn('Pause this person', { title: `Pause ${name}`, description: 'They will be signed out and cannot sign in until you turn them back on.', confirmText: confirmWith.trim(), danger: true, success: `${name} paused.`, run: (v) => post(`/owner-api/owner/users/${u.id}/suspend`, v).then(() => undefined) }, true)
          : btn('Turn back on', { title: `Turn ${name} back on`, description: 'They will be able to sign in again.', success: `${name} turned back on.`, run: (v) => post(`/owner-api/owner/users/${u.id}/unsuspend`, v).then(() => undefined) })
        : null}
      {btn('Sign out of all devices', { title: `Sign ${name} out of all devices`, description: 'They will have to sign in again on every device.', success: `${name} signed out of all devices.`, run: (v) => post(`/owner-api/owner/users/${u.id}/sign-out`, v).then(() => undefined) })}
      {nanny
        ? btn('Reset password', {
            title: `Reset ${name}'s password`,
            description: 'A new temporary password will be made and shown to you once. They will be signed out everywhere.',
            success: 'Password reset.',
            run: async (v) => {
              const r = await api<{ password: string; signedOut: boolean }>(`/owner-api/owner/nannies/${u.id}/reset-password`, { method: 'POST', body: v });
              setSecret({ who: name, password: r.password, signedOut: r.signedOut });
            },
          })
        : null}
    </div>
  );

  if (!f) {
    return (
      <>
        <h1>Family</h1>
        <QueryState query={familyQuery} />
      </>
    );
  }

  const usage = f.plan.usage;
  const minutesLeft = Math.max(0, usage.includedSeconds - usage.usedSeconds) + usage.packSeconds;
  const grants = b?.grants ?? [];
  const names = new Map<string, string>([...f.parents.map((p) => [p.id, p.name || p.email] as const), ...f.nannies.map((n) => [n.id, n.name || n.username] as const)]);
  const callExtras = new Map((callsQuery.data?.items ?? []).map((c) => [c.id, c]));

  const exportData: Pending = {
    title: 'Export this family’s data',
    description: 'Downloads everything we hold for this family as a file. Only share it with the family.',
    confirmText: parentEmail,
    success: 'Export downloaded.',
    run: async (v) => {
      const { blob, filename } = await apiDownload(`${base}/export`, v);
      const name = filename ?? `everthere-family-${id.slice(0, 8)}-${new Date().toISOString().slice(0, 10)}.json`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Give the browser a moment to start the download before the link stops working.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  };

  return (
    <>
      <h1>
        Family <span className="short-id">{id.slice(0, 8)}</span>
      </h1>
      <p className="muted">Joined {shortDate(f.createdAt)}</p>
      <div role="status" className="notice">{notice}</div>
      {f.suspendedAt !== null ? <p className="banner-warn">This family is paused (since {when(f.suspendedAt)}). Nobody in it can sign in.</p> : null}
      {f.callsPausedAt !== null ? <p className="banner-warn">Calls are turned off for this family (since {when(f.callsPausedAt)}).</p> : null}
      {secret ? (
        <div className="secret">
          <h2>New password for {secret.who}</h2>
          <label htmlFor="new-password">New password</label>{' '}
          <input id="new-password" readOnly value={secret.password} onFocus={(e) => e.currentTarget.select()} />
          <CopyButton text={secret.password} />
          <p>Shown once — it won't be shown again.</p>
          {secret.signedOut ? null : <p className="error">We couldn't sign them out of their other devices. Use "Sign out of all devices" as well.</p>}
          <button type="button" className="primary" onClick={() => setSecret(null)}>Done</button>
        </div>
      ) : null}

      <div className="actions">
        {owner ? (
          <>
            {f.suspendedAt === null
              ? btn('Pause this family', { title: 'Pause this family', description: 'Every parent and nanny is signed out and cannot sign in, and calls stop.', confirmText: parentEmail, danger: true, success: 'Family paused.', run: (v) => post(`${base}/suspend`, v).then(() => undefined) }, true)
              : btn('Turn this family back on', { title: 'Turn this family back on', description: 'Everyone in this family can sign in again.', success: 'Family turned back on.', run: (v) => post(`${base}/unsuspend`, v).then(() => undefined) })}
            {f.callsPausedAt === null
              ? btn('Turn calls off', { title: 'Turn calls off for this family', description: 'No one in this family can start a call.', confirmText: 'OFF', danger: true, success: 'Calls turned off.', run: (v) => post(`${base}/calls-off`, v).then(() => undefined) }, true)
              : btn('Turn calls on', { title: 'Turn calls back on', description: 'This family can start calls again.', success: 'Calls turned on.', run: (v) => post(`${base}/calls-on`, v).then(() => undefined) })}
            {btn('Export data', exportData)}
          </>
        ) : null}
      </div>

      <Section title="People">
        <h3>Parents</h3>
        <Table
          rows={f.parents}
          empty="No parents."
          rowKey={(p) => p.id}
          columns={[
            { header: 'Name', cell: (p) => p.name || '—' },
            { header: 'Email', cell: (p) => p.email },
            { header: 'Status', cell: (p) => (p.suspendedAt === null ? 'Active' : <span className="bad">Paused</span>) },
            { header: 'Actions', cell: (p) => userActions(p, p.email, p.name || p.email, false) },
          ]}
        />
        <h3>Nannies</h3>
        <Table
          rows={f.nannies}
          empty="No nannies."
          rowKey={(n) => n.id}
          columns={[
            { header: 'Name', cell: (n) => n.name || '—' },
            { header: 'Username', cell: (n) => n.username },
            { header: 'Last signed in', cell: (n) => (n.lastSignInAt === null ? 'Never signed in' : relativeTime(n.lastSignInAt)) },
            { header: 'Last call', cell: (n) => (n.lastCallAt === null ? 'Never' : relativeTime(n.lastCallAt)) },
            { header: 'Status', cell: (n) => (n.suspendedAt === null ? 'Active' : <span className="bad">Paused</span>) },
            { header: 'Actions', cell: (n) => userActions(n, n.username, n.name || n.username, true) },
          ]}
        />
        <h3>Daycares</h3>
        <Table rows={f.daycares} empty="Not connected to a daycare." rowKey={(d) => d.id} columns={[{ header: 'Name', cell: (d) => d.name }, { header: 'Status', cell: (d) => daycareStatus(d.status) }]} />
      </Section>

      <Section title="Children">
        <Table
          rows={f.children}
          empty="No children."
          rowKey={(c) => c.id}
          columns={[
            { header: 'Name', cell: (c) => c.name },
            { header: 'Age', cell: (c) => (c.age === null ? '—' : c.age) },
            { header: 'Longest call', cell: (c) => `${c.rules.maxCallMin} min` },
            { header: 'Calls a day', cell: (c) => c.rules.callsPerDay ?? 'No limit' },
            { header: 'Quiet hours', cell: (c) => (c.rules.quietStart && c.rules.quietEnd ? `${c.rules.quietStart} to ${c.rules.quietEnd}` : 'None') },
            { header: 'Tell parents when a call starts', cell: (c) => (c.rules.notifyOnStart ? 'Yes' : 'No') },
          ]}
        />
      </Section>

      <Section title="Avatars">
        <Table
          rows={f.avatars}
          empty="No avatars."
          rowKey={(a) => a.id}
          columns={[
            { header: 'Kind', cell: (a) => avatarKind(a.kind) },
            { header: 'Status', cell: (a) => (a.disabledAt === null ? avatarStatus(a.status) : <span className="bad">Turned off</span>) },
            { header: 'Approved', cell: (a) => (a.approvedAt === null ? 'Not yet' : shortDate(a.approvedAt)) },
            { header: 'Agent id', cell: (a) => (a.napsterAgentId ? <><code>{a.napsterAgentId}</code> <CopyButton text={a.napsterAgentId} label="Copy id" /></> : '—') },
            {
              header: 'Actions',
              cell: (a) =>
                !owner || a.status === 'retired' ? null : (
                  <div className="actions">
                    {a.disabledAt === null
                      ? btn('Turn this avatar off', { title: 'Turn this avatar off', description: 'It will not take any calls until you turn it back on.', confirmText: 'OFF', danger: true, success: 'Avatar turned off.', run: (v) => post(`/owner-api/owner/avatars/${a.id}/disable`, v).then(() => undefined) }, true)
                      : btn('Turn this avatar back on', { title: 'Turn this avatar back on', description: 'It can take calls again.', success: 'Avatar turned back on.', run: (v) => post(`/owner-api/owner/avatars/${a.id}/enable`, v).then(() => undefined) })}
                    {a.status === 'approved' && a.disabledAt === null ? <DemoAvatarButton avatarId={a.id} onAdded={() => setNotice('Added to the demo library.')} /> : null}
                  </div>
                ),
            },
          ]}
        />
      </Section>

      <Section title="Plan & minutes">
        <p>
          <strong>{PLAN_WORDS[f.plan.effectiveStatus]}</strong>
          {usage.comp ? ' (free access from us)' : ''}
          {b?.plan.productId ? ` · ${productName(b.plan.productId)}` : ''}
          {b?.plan.isTrial ? ' · trial' : ''}
          {b?.plan.periodEnd ? ` · period ends ${shortDate(b.plan.periodEnd)}` : ''}
        </p>
        <p>
          {mins(usage.usedSeconds)} min used this period · {mins(minutesLeft)} min left (including {mins(usage.packSeconds)} min from packs)
        </p>
        <p>
          Daily call limit: <strong>{f.dailyMinutesCap === null ? 'No limit' : `${f.dailyMinutesCap} min a day`}</strong>
        </p>
        <div className="actions">
          {owner ? (
            <>
              {btn('Change daily limit', { title: 'Change the daily call limit', description: 'The most minutes of calls this family can have in one day.', field: { label: 'Minutes per day', max: 1440 }, success: 'Daily limit saved.', run: (v, n) => post(`${base}/daily-cap`, { reason: v.reason, minutes: n }, 'PUT').then(() => undefined) })}
              {f.dailyMinutesCap !== null
                ? btn('No limit', { title: 'Remove the daily call limit', description: 'This family will have no daily limit.', success: 'Daily limit removed.', run: (v) => post(`${base}/daily-cap`, { reason: v.reason, minutes: null }, 'PUT').then(() => undefined) })
                : null}
              {btn('Give free minutes', { title: 'Give free minutes', description: 'Adds minutes to this family’s balance.', field: { label: 'Number of minutes', max: 1000 }, success: 'Free minutes added.', run: (v, n) => post(`${base}/grant-minutes`, { reason: v.reason, minutes: n }).then(() => undefined) })}
              {btn('Give free days', { title: 'Give free days', description: 'Free plan access for this many days. Type the number of days again to confirm.', field: { label: 'Number of days', max: 365, confirmAgain: true }, success: 'Free days added.', run: (v, n) => post(`${base}/comp`, { reason: v.reason, days: n, confirm: v.confirm }).then(() => undefined) })}
            </>
          ) : null}
          {btn('Give a free minute pack', { title: 'Give a free minute pack', description: 'Adds a 60-minute pack. Support can give one to a family every 30 days.', success: 'Free minute pack added.', run: (v) => post(`${base}/goodwill-pack`, v).then(() => undefined) })}
        </div>
        <h3>Minute packs</h3>
        <Table
          rows={b?.packs ?? []}
          empty="No packs."
          rowKey={(p) => p.id}
          columns={[
            { header: 'Added', cell: (p) => shortDate(p.purchasedAt) },
            { header: 'Minutes', cell: (p) => p.minutes },
            { header: 'From', cell: (p) => ({ bought: 'Bought', grant: 'Given by us', goodwill: 'Goodwill pack' })[p.source] },
          ]}
        />
        <h3>Free days given</h3>
        <Table
          rows={grants}
          empty="No free days given."
          rowKey={(g) => g.id}
          columns={[
            { header: 'From', cell: (g) => shortDate(g.startsAt) },
            { header: 'Until', cell: (g) => shortDate(g.endsAt) },
            { header: 'Why', cell: (g) => g.reason },
            { header: 'By', cell: (g) => g.createdBy },
            { header: 'Status', cell: (g) => (g.revokedAt !== null ? 'Taken back' : g.active ? 'Active' : 'Not active') },
            {
              header: 'Actions',
              cell: (g) =>
                owner && g.revokedAt === null
                  ? btn('Take back', { title: 'Take back these free days', description: 'The family loses this free access straight away.', danger: true, success: 'Free days taken back.', run: (v) => post(`/owner-api/owner/grants/${g.id}/revoke`, v).then(() => undefined) }, true)
                  : null,
            },
          ]}
        />
      </Section>

      <Section title="Billing history">
        <QueryState query={billingQuery} />
        {b ? (
          <Table
            rows={b.events}
            empty="No billing events yet."
            columns={[
              { header: 'When', cell: (e) => when(e.at) },
              { header: 'What happened', cell: (e) => e.label },
              { header: 'Amount', cell: (e) => (e.priceUsd === null ? '—' : money(Math.round(e.priceUsd * 100))), align: 'right' },
              { header: 'Order', cell: (e) => (e.storeOrderId ? <><code>{e.storeOrderId}</code> <CopyButton text={e.storeOrderId} label="Copy order" /></> : '—') },
            ]}
          />
        ) : null}
      </Section>

      <Section title="Calls">
        {callsQuery.isError ? <p className="muted">Cost and summary details couldn't be loaded.</p> : null}
        <Table
          rows={f.recentCalls}
          empty="No calls yet."
          rowKey={(c) => c.id}
          columns={[
            { header: 'When', cell: (c) => when(c.startedAt) },
            { header: 'Started by', cell: (c) => names.get(c.caregiverUserId) ?? 'Unknown' },
            { header: 'Kind', cell: (c) => callKind(callExtras.get(c.id)?.kind ?? c.kind) },
            { header: 'Status', cell: (c) => callStatus(c.status) },
            { header: 'Length', cell: (c) => (c.durationS === null ? '—' : duration(c.durationS)) },
            { header: 'Cost', cell: (c) => { const x = callExtras.get(c.id)?.costUsd; return x === null || x === undefined ? '—' : `$${x.toFixed(2)}`; }, align: 'right' },
            { header: 'Summary', cell: (c) => { const x = callExtras.get(c.id); return x ? (x.hasSummary ? 'Yes' : 'No') : '—'; } },
            { header: 'Ended because', cell: (c) => endedReason(c.endedReason) },
          ]}
        />
      </Section>

      <Section title="Reports">
        <Table
          rows={f.flags}
          empty="No reports or concerns."
          rowKey={(x) => x.id}
          columns={[
            { header: 'When', cell: (x) => when(x.createdAt) },
            { header: 'What', cell: (x) => flagCategory(x.category) },
            { header: 'How serious', cell: (x) => severity(x.severity) },
            { header: 'Reviewed', cell: (x) => (x.acknowledgedAt === null ? 'Not yet' : shortDate(x.acknowledgedAt)) },
          ]}
        />
      </Section>

      <Section title="Timeline">
        {f.timeline.length === 0 ? (
          <p className="empty">Nothing yet.</p>
        ) : (
          <ul className="timeline">
            {[...f.timeline].sort((a, b2) => b2.at - a.at).map((t, i) => (
              <li key={i} data-testid="timeline-item">
                <span className="muted">{when(t.at)}</span> · {timelineLabel(t.source, t.kind)}
                {t.detail ? <span className="muted"> — {t.source === 'billing' ? productName(t.detail) : t.detail}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </Section>

      {pending ? (
        <ConfirmDialog
          open
          title={pending.title}
          description={pending.description}
          confirmText={pending.field?.confirmAgain ? (numOk && num.trim() ? num.trim() : undefined) : pending.confirmText}
          danger={pending.danger}
          canSubmit={numOk && (!pending.field || num.trim() !== '')}
          onClose={() => setPending(null)}
          onConfirm={async (v) => {
            await pending.run(v, parsed);
            setNotice(pending.success);
            await refresh();
          }}
        >
          {pending.field ? (
            <>
              <label htmlFor="dialog-number">{pending.field.label}</label>
              <input id="dialog-number" inputMode="numeric" value={num} onChange={(e) => setNum(e.target.value)} autoComplete="off" />
            </>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
