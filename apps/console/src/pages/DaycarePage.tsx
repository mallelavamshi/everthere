import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useParams } from 'react-router-dom';
import { api, useMe } from '../api';
import { QueryState } from '../ui/QueryState';
import { Table } from '../ui/Table';
import { Stat } from '../ui/Stat';
import { dollarsToCents, money, shortDate } from '../ui/format';
import { useConfirmedAction } from '../ui/useConfirmedAction';
import { daycareStatus, directorInviteStatus, inviteStatus } from '../ui/words';
import { DaycareMoney, type DaycareMoneyView, type MoneySettings } from './DaycareMoney';

type Ask = ReturnType<typeof useConfirmedAction>['ask'];

type Detail = {
  id: string;
  name: string;
  address: string | null;
  timezone: string;
  status: string;
  licenceNumber: string | null;
  state: string | null;
  phone: string | null;
  website: string | null;
  directorName: string | null;
  directorEmail: string | null;
  rejectedReason: string | null;
  createdByOwner: boolean;
  approvedAt: number | null;
  commissionCents: number | null;
  staff: { userId: string; role: string; name: string; email: string }[];
  classrooms: { id: string; name: string; children: number }[];
  invites: { id: string; childName: string; status: string; sentAt: number; expiresAt: number }[];
  directorInvite: 'sent' | 'used' | 'expired' | null;
  demo: { familyId: string | null; hasAvatar: boolean; enabled: boolean; minutesUsed: number; minutesIncluded: number; minutesMonthly: number | null; topupSeconds: number };
};

const ROLE: Record<string, string> = { admin: 'Director or admin', teacher: 'Teacher' };

function Details({ d }: { d: Detail }) {
  const row = (label: string, value: string | null | undefined) => (
    <>
      <dt>{label}</dt>
      <dd>{value || '—'}</dd>
    </>
  );
  return (
    <section className="section">
      <h2>Details</h2>
      <dl className="facts">
        {row('Status', daycareStatus(d.status))}
        {row('State licence number', d.licenceNumber)}
        {row('Address', d.address)}
        {row('State', d.state)}
        {row('Time zone', d.timezone)}
        {row('Phone', d.phone)}
        {row('Website', d.website)}
        {row('Director', d.directorName)}
        {row('Director email', d.directorEmail)}
        {row('How it joined', d.createdByOwner ? 'Added by you' : 'Registered in the app by the director')}
        {row('Approved on', d.approvedAt ? shortDate(d.approvedAt) : null)}
        {d.status === 'rejected' ? row('What the daycare was told', d.rejectedReason) : null}
      </dl>
      <h3>Staff</h3>
      <Table rows={d.staff} empty="No staff yet." rowKey={(s) => s.userId} columns={[
        { header: 'Name', cell: (s) => s.name || '—' },
        { header: 'Role', cell: (s) => ROLE[s.role] ?? s.role },
        { header: 'Email', cell: (s) => s.email || '—' },
      ]} />
      <h3>Classrooms</h3>
      <Table rows={d.classrooms} empty="No classrooms yet." rowKey={(c) => c.id} columns={[
        { header: 'Classroom', cell: (c) => c.name },
        { header: 'Children', cell: (c) => c.children, align: 'right' },
      ]} />
    </section>
  );
}

function Actions({ d, ask }: { d: Detail; ask: Ask }) {
  const [publicReason, setPublicReason] = useState('');
  const post = (suffix: string, body: unknown) => api(`/owner-api/owner/daycares/${d.id}/${suffix}`, { method: 'POST', body });
  return (
    <section className="section">
      <h2>Actions</h2>
      <div className="actions">
        {d.status === 'pending' || d.status === 'rejected' ? (
          <button
            type="button"
            className="primary"
            onClick={() =>
              ask({
                title: 'Approve this daycare',
                description: `${d.name} can invite families and start calls. The director gets an email and a notification, and a demo is set up.`,
                run: async (v) => {
                  await post('approve', { reason: v.reason });
                },
                success: 'Approved.',
              })
            }
          >
            Approve
          </button>
        ) : null}
        {d.status === 'approved' ? (
          <button
            type="button"
            className="danger"
            onClick={() =>
              ask({
                title: 'Suspend this daycare',
                description: `${d.name}'s staff lose access and its calls stop. Families are not affected.`,
                confirmText: d.name,
                danger: true,
                run: async (v) => {
                  await post('suspend', { reason: v.reason, confirm: v.confirm });
                },
                success: 'The daycare is paused.',
              })
            }
          >
            Suspend
          </button>
        ) : null}
        {d.status === 'suspended' ? (
          <button
            type="button"
            className="primary"
            onClick={() =>
              ask({
                title: 'Unpause this daycare',
                description: `${d.name}'s staff get their access back.`,
                run: async (v) => {
                  await post('unsuspend', { reason: v.reason });
                },
                success: 'The daycare is active again.',
              })
            }
          >
            Unsuspend
          </button>
        ) : null}
      </div>
      {d.status === 'pending' ? (
        <div className="reject-box">
          <label htmlFor="public-reason">What the daycare will see</label>
          <textarea id="public-reason" rows={2} value={publicReason} onChange={(e) => setPublicReason(e.target.value)} />
          <p className="muted">Write it in plain words, at least 5 characters. The daycare reads this exactly as typed.</p>
          <button
            type="button"
            className="danger"
            disabled={publicReason.trim().length < 5}
            onClick={() =>
              ask({
                title: 'Turn this daycare down',
                description: `${d.name} is told: “${publicReason.trim()}”.`,
                confirmText: d.name,
                danger: true,
                run: async (v) => {
                  await post('reject', { reason: v.reason, publicReason: publicReason.trim(), confirm: v.confirm });
                },
                success: 'The daycare was turned down.',
              })
            }
          >
            Turn this daycare down
          </button>
        </div>
      ) : null}
    </section>
  );
}

function Terms({ d, s, ask }: { d: Detail; s: MoneySettings; ask: Ask }) {
  const [useDefault, setUseDefault] = useState(d.commissionCents === null);
  const [commission, setCommission] = useState(d.commissionCents === null ? '' : (d.commissionCents / 100).toFixed(2));
  const [demoOn, setDemoOn] = useState(d.demo.enabled);
  const [minutes, setMinutes] = useState(d.demo.minutesMonthly === null ? '' : String(d.demo.minutesMonthly));

  const cents = useDefault ? null : dollarsToCents(commission);
  const commissionOk = useDefault || (cents !== null && cents <= 100000);
  const minutesOk = minutes.trim() === '' || (/^\d+$/.test(minutes.trim()) && Number(minutes) <= 2000);
  const minutesValue = minutes.trim() === '' ? null : Number(minutes);
  const changed = commissionOk && minutesOk && (cents !== d.commissionCents || demoOn !== d.demo.enabled || minutesValue !== d.demo.minutesMonthly);

  return (
    <section className="section">
      <h2>Terms</h2>
      <div className="setting">
        <label htmlFor="terms-commission">Commission per family (dollars)</label>
        <div className="setting-edit">
          <input id="terms-commission" inputMode="decimal" value={useDefault ? '' : commission} disabled={useDefault} onChange={(e) => setCommission(e.target.value)} autoComplete="off" />
          <label><input type="checkbox" checked={useDefault} onChange={(e) => setUseDefault(e.target.checked)} /> Use the usual amount ({money(s.commissionDefaultCents)})</label>
        </div>
        {!commissionOk ? <p className="error">Enter an amount like 15.00.</p> : null}
      </div>
      <div className="setting">
        <label><input type="checkbox" checked={demoOn} onChange={(e) => setDemoOn(e.target.checked)} /> The demo is on</label>
      </div>
      <div className="setting">
        <label htmlFor="terms-minutes">Demo minutes per month</label>
        <div className="setting-edit">
          <input id="terms-minutes" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} autoComplete="off" />
        </div>
        <p className="muted">Leave empty to use the usual {s.demoMinutesDefault} minutes.</p>
        {!minutesOk ? <p className="error">Enter a whole number from 0 to 2000.</p> : null}
      </div>
      <button
        type="button"
        className="primary"
        disabled={!changed}
        onClick={() =>
          ask({
            title: 'Save these terms',
            description: `Commission: ${cents === null ? `the usual amount (${money(s.commissionDefaultCents)})` : money(cents)} per family. Demo: ${demoOn ? `on, ${minutesValue === null ? `${s.demoMinutesDefault} (the usual)` : minutesValue} minutes a month` : 'off'}.`,
            run: async (v) => {
              await api(`/owner-api/owner/daycares/${d.id}/terms`, { method: 'PUT', body: { commissionCents: cents, demoEnabled: demoOn, demoMinutesMonthly: minutesValue, reason: v.reason } });
            },
            success: 'Terms saved.',
          })
        }
      >
        Save terms
      </button>
    </section>
  );
}

function TermsReadOnly({ d, s }: { d: Detail; s: MoneySettings }) {
  return (
    <section className="section">
      <h2>Terms</h2>
      <p>Commission per family: {d.commissionCents === null ? `the usual amount (${money(s.commissionDefaultCents)})` : money(d.commissionCents)}.</p>
      <p>Demo: {d.demo.enabled ? 'on' : 'off'}, {d.demo.minutesMonthly === null ? `${s.demoMinutesDefault} (the usual)` : d.demo.minutesMonthly} minutes a month.</p>
    </section>
  );
}

function Demo({ d, owner, ask }: { d: Detail; owner: boolean; ask: Ask }) {
  const demo = d.demo;
  const post = (suffix: string, body: unknown) => api(`/owner-api/owner/daycares/${d.id}/${suffix}`, { method: 'POST', body });
  const approved = d.status === 'approved' || d.status === 'suspended';
  return (
    <section className="section">
      <h2>Demo</h2>
      {!demo.enabled ? (
        <p>The demo is switched off for this daycare. Turn it on under Terms.</p>
      ) : demo.familyId === null ? (
        <>
          <p>{approved ? 'The demo has not been set up yet.' : 'The demo is set up when the daycare is approved.'}</p>
          {owner && approved ? (
            <button
              type="button"
              onClick={() =>
                ask({
                  title: 'Set up the demo again',
                  description: 'Tries to make this daycare\'s demo family and child now.',
                  run: async (v) => {
                    await post('demo-setup', { reason: v.reason });
                  },
                  success: 'The demo was set up.',
                })
              }
            >
              Set up the demo again
            </button>
          ) : null}
        </>
      ) : (
        <>
          <div className="stat-grid">
            <Stat label="Used this month" value={`${demo.minutesUsed} min`} />
            <Stat label="Left this month" value={`${Math.max(0, demo.minutesIncluded - demo.minutesUsed)} min`} />
          </div>
          <p>{demo.minutesUsed} of {demo.minutesIncluded} minutes used this month{demo.topupSeconds > 0 ? ` (${Math.round(demo.topupSeconds / 60)} minutes added by you)` : ''}. Unused minutes do not carry over.</p>
          {!demo.hasAvatar ? (
            <p className="bad">
              No demo avatar yet. Make one in the parents' app, then mark it “Use as a demo avatar” on the <Link to="/calls">Calls &amp; avatars</Link> page. The demo gets its avatar then.
            </p>
          ) : null}
          {owner && approved ? (
            <button
              type="button"
              onClick={() =>
                ask({
                  title: 'Add demo minutes',
                  description: 'The minutes are added for this month only. Next month starts from the usual amount again.',
                  field: { label: 'Minutes to add (1 to 1000)', max: 1000 },
                  run: async (v, n) => {
                    await post('demo-topup', { minutes: n, reason: v.reason });
                  },
                  success: 'Demo minutes added.',
                })
              }
            >
              Add demo minutes
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

function Invites({ d, owner, ask }: { d: Detail; owner: boolean; ask: Ask }) {
  const now = Date.now();
  // The server keeps an unopened invite as "sent" after it runs out; say what a person would call it.
  const state = (i: Detail['invites'][number]) => ((i.status === 'sent' || i.status === 'opened') && i.expiresAt <= now ? 'expired' : i.status);
  return (
    <section className="section">
      <h2>Invites</h2>
      <p>
        Director invite: {d.directorInvite ? directorInviteStatus(d.directorInvite) : 'none sent'}.
        {owner && d.directorEmail ? (
          <>
            {' '}
            <button
              type="button"
              onClick={() =>
                ask({
                  title: 'Send the director invite again',
                  description: `A new link goes to ${d.directorEmail}. Links sent before stop working.`,
                  run: async (v) => {
                    const r = await api<{ emailSent: boolean }>(`/owner-api/owner/daycares/${d.id}/director-invite`, { method: 'POST', body: { reason: v.reason } });
                    return r.emailSent ? 'The invite was sent.' : "The invite was made but the email didn't go out. Try again in a moment.";
                  },
                })
              }
            >
              Send the invite again
            </button>
          </>
        ) : null}
      </p>
      <h3>Family invites</h3>
      <Table
        rows={d.invites}
        empty="No family invites yet."
        rowKey={(i) => i.id}
        columns={[
          { header: 'Child', cell: (i) => i.childName },
          { header: 'Status', cell: (i) => inviteStatus(state(i)) },
          { header: 'Sent', cell: (i) => shortDate(i.sentAt) },
        ]}
      />
    </section>
  );
}

export function DaycarePage() {
  const { id = '' } = useParams();
  const location = useLocation();
  const qc = useQueryClient();
  const owner = useMe().data?.role === 'owner';
  const [notice, setNotice] = useState((location.state as { notice?: string } | null)?.notice ?? '');
  const detail = useQuery({ queryKey: ['daycare', id], queryFn: () => api<Detail>(`/owner-api/owner/daycares/${id}`) });
  const moneyQ = useQuery({ queryKey: ['daycare-money', id], queryFn: () => api<DaycareMoneyView>(`/owner-api/owner/daycares/${id}/money`) });
  const refresh = async () => {
    await Promise.all(['daycare', 'daycare-money', 'daycares', 'money'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  };
  const { ask, dialog } = useConfirmedAction({ tell: setNotice, refresh });
  const d = detail.data;
  const m = moneyQ.data;

  return (
    <>
      <p><Link to="/daycares">← All daycares</Link></p>
      <h1>{d?.name ?? 'Daycare'}</h1>
      <div role="status" className="notice">{notice}</div>
      <QueryState query={detail} />
      {d ? (
        <>
          <Details d={d} />
          {owner ? <Actions d={d} ask={ask} /> : null}
          <QueryState query={moneyQ} />
          {m ? (owner ? <Terms key={JSON.stringify([d.commissionCents, d.demo.enabled, d.demo.minutesMonthly])} d={d} s={m.settings} ask={ask} /> : <TermsReadOnly d={d} s={m.settings} />) : null}
          <Demo d={d} owner={owner} ask={ask} />
          <Invites d={d} owner={owner} ask={ask} />
          {m ? <DaycareMoney orgId={d.id} data={m} owner={owner} ask={ask} refresh={refresh} /> : null}
        </>
      ) : null}
      {dialog}
    </>
  );
}
