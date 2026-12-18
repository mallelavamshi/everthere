import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { QueryState } from '../ui/QueryState';
import { Stat } from '../ui/Stat';
import { Table } from '../ui/Table';
import { fileSize, relativeTime, shortDate } from '../ui/format';
import { useConfirmedAction } from '../ui/useConfirmedAction';
import { cleanupReason, deletionChannel, deletionStatus } from '../ui/words';

type Tell = (m: string) => void;
type Ask = ReturnType<typeof useConfirmedAction>['ask'];

type ConsentFamily = { familyId: string; createdAt: number; children: number; parents: { id: string; email: string; parentConsentAt: number | null }[] };
type DeletionRequest = { id: string; receivedAt: number; channel: string; requesterEmail: string | null; familyId: string | null; status: string; dueAt: number | null; completedAt: number | null; note: string | null; overdue: boolean };
type Cleanup = { dueRaw: number; overdueRaw: number; lastRun: { at: number; ok: boolean } | null; candidates: { key: string; reason: string; size: number | null; foundAt: number }[] };

function Consent() {
  const query = useQuery({ queryKey: ['consent'], queryFn: () => api<{ required: boolean; families: ConsentFamily[] }>('/owner-api/owner/privacy/consent') });
  const d = query.data;
  return (
    <section className="section">
      <h2>Families missing consent</h2>
      <QueryState query={query} />
      {d && !d.required ? <p className="muted">Parent consent isn't required right now, so no one is missing it.</p> : null}
      {d?.required ? (
        <Table
          rows={d.families}
          empty="Every family has given consent."
          rowKey={(f) => f.familyId}
          columns={[
            { header: 'Parents', cell: (f) => f.parents.map((p) => p.email).join(', ') || '—' },
            { header: 'Children', cell: (f) => f.children, align: 'right' },
            { header: 'Signed up', cell: (f) => shortDate(f.createdAt) },
            { header: 'Family', cell: (f) => <Link to={`/families/${f.familyId}`}>Open family</Link> },
          ]}
        />
      ) : null}
    </section>
  );
}

const todayText = () => new Date().toISOString().slice(0, 10);

function LogRequest({ ask }: { ask: Ask }) {
  const [email, setEmail] = useState('');
  const [channel, setChannel] = useState<'email' | 'other'>('email');
  const [received, setReceived] = useState(todayText());
  const [note, setNote] = useState('');
  const ok = /^\S+@\S+\.\S+$/.test(email.trim()) && !Number.isNaN(Date.parse(`${received}T00:00:00Z`));
  return (
    <>
      <h3>Log a request</h3>
      <p className="muted">For a request that came in outside the app. Deleting a family's data is final, so check who is asking first.</p>
      <div className="setting-edit">
        <label htmlFor="del-email">Their email</label>
        <input id="del-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
        <label htmlFor="del-channel">How they asked</label>
        <select id="del-channel" value={channel} onChange={(e) => setChannel(e.target.value as 'email' | 'other')}>
          <option value="email">By email</option>
          <option value="other">Another way</option>
        </select>
        <label htmlFor="del-date">Date received</label>
        <input id="del-date" type="date" max={todayText()} value={received} onChange={(e) => setReceived(e.target.value)} />
        <label htmlFor="del-note">Note (optional)</label>
        <input id="del-note" value={note} onChange={(e) => setNote(e.target.value)} />
        <button
          type="button"
          disabled={!ok}
          onClick={() =>
            ask({
              title: 'Log this request',
              description: 'It will appear in the list with a due date 30 days after it was received.',
              run: async (v) => {
                const receivedAt = Math.min(Date.parse(`${received}T00:00:00Z`) + 12 * 3_600_000, Date.now());
                await api('/owner-api/owner/deletion-requests', { method: 'POST', body: { requesterEmail: email.trim(), channel, receivedAt, ...(note.trim() ? { note: note.trim() } : {}), reason: v.reason } });
                setEmail('');
                setNote('');
              },
              success: 'Request logged.',
            })
          }
        >
          Log request
        </button>
      </div>
    </>
  );
}

function DeletionRequests({ tell }: { tell: Tell }) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['deletion-requests'], queryFn: () => api<{ requests: DeletionRequest[] }>('/owner-api/owner/deletion-requests') });
  const { ask, dialog } = useConfirmedAction({ tell, refresh: () => Promise.all([qc.invalidateQueries({ queryKey: ['deletion-requests'] }), qc.invalidateQueries({ queryKey: ['consent'] }), qc.invalidateQueries({ queryKey: ['cleanup'] })]) });
  return (
    <section className="section">
      <h2>Deletion requests</h2>
      <p className="muted">Parents can ask us to delete their family's data. We have 30 days to do it.</p>
      <QueryState query={query} />
      {query.data ? (
        <Table
          rows={query.data.requests}
          empty="No deletion requests."
          rowKey={(r) => r.id}
          columns={[
            { header: 'Received', cell: (r) => shortDate(r.receivedAt) },
            { header: 'How', cell: (r) => deletionChannel(r.channel) },
            { header: 'Who', cell: (r) => r.requesterEmail ?? '—' },
            {
              header: 'Due',
              cell: (r) => (
                <>
                  {r.dueAt ? shortDate(r.dueAt) : '—'}
                  {r.overdue ? <> <span className="bad">Overdue</span></> : null}
                </>
              ),
            },
            { header: 'Status', cell: (r) => deletionStatus(r.status) },
            {
              header: 'Actions',
              cell: (r) => {
                const who = r.requesterEmail;
                if (r.status !== 'open') return null;
                return (
                  <>
                    {who ? <button
                      type="button"
                      className="danger"
                      aria-label={`Carry out request from ${who}`}
                      onClick={() =>
                        ask({
                          title: 'Delete this family’s data',
                          description: 'This permanently deletes every parent account in the family and everything attached to them. It cannot be undone.',
                          confirmText: `DELETE ${who}`,
                          danger: true,
                          run: async (v) => {
                            await api(`/owner-api/owner/deletion-requests/${r.id}/carry-out`, { method: 'POST', body: { reason: v.reason, confirm: v.confirm } });
                          },
                          success: 'Their data has been deleted.',
                        })
                      }
                    >
                      Carry out
                    </button> : null}{' '}
                    <button
                      type="button"
                      aria-label={`Refuse request from ${who ?? 'unknown sender'}`}
                      onClick={() =>
                        ask({
                          title: 'Turn down this request',
                          description: 'Nothing is deleted. Say why, for example that you could not confirm who was asking.',
                          run: async (v) => {
                            await api(`/owner-api/owner/deletion-requests/${r.id}/refuse`, { method: 'POST', body: { reason: v.reason } });
                          },
                          success: 'Request turned down.',
                        })
                      }
                    >
                      Refuse
                    </button>
                  </>
                );
              },
            },
          ]}
        />
      ) : null}
      <LogRequest ask={ask} />
      {dialog}
    </section>
  );
}

function CleanupSection({ tell }: { tell: Tell }) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['cleanup'], queryFn: () => api<Cleanup>('/owner-api/owner/cleanup') });
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const { ask, dialog } = useConfirmedAction({ tell, refresh: () => qc.invalidateQueries({ queryKey: ['cleanup'] }) });
  const d = query.data;
  // Only keys still listed count, so a refreshed list can't leave a stale tick behind.
  const keys = d?.candidates.map((c) => c.key) ?? [];
  const picked = keys.filter((k) => checked.has(k));
  const toggle = (k: string) => setChecked((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  return (
    <section className="section">
      <h2>Recording cleanup</h2>
      <QueryState query={query} />
      {d ? (
        <>
          <div className="stat-grid">
            <Stat label="Raw recordings due for deletion" value={`Due: ${d.dueRaw}`} />
            <Stat label="Overdue by more than a day" value={d.overdueRaw > 0 ? <span className="bad">{`Overdue: ${d.overdueRaw}`}</span> : 'Overdue: 0'} />
            <Stat label="Last time cleanup looked" value={d.lastRun ? relativeTime(d.lastRun.at) : 'Never'} hint={d.lastRun && !d.lastRun.ok ? 'That run did not finish.' : undefined} />
          </div>
          <p className="muted">These files are not used by any avatar. Nothing is deleted until you press the button.</p>
          <Table
            rows={d.candidates}
            empty="No files are waiting to be deleted."
            rowKey={(c) => c.key}
            columns={[
              {
                header: 'Select',
                cell: (c) => <input type="checkbox" aria-label={`Select ${c.key}`} checked={checked.has(c.key)} onChange={() => toggle(c.key)} />,
              },
              { header: 'File', cell: (c) => <span className="short-id">{c.key}</span> },
              { header: 'Why', cell: (c) => cleanupReason(c.reason) },
              { header: 'Size', cell: (c) => fileSize(c.size), align: 'right' },
              { header: 'Found', cell: (c) => shortDate(c.foundAt) },
            ]}
          />
          {d.candidates.length > 0 ? (
            <div className="actions">
              <label>
                <input
                  type="checkbox"
                  aria-label="Select all"
                  checked={picked.length === keys.length}
                  onChange={(e) => setChecked(e.target.checked ? new Set(keys) : new Set())}
                />{' '}
                Select all
              </label>
              <button
                type="button"
                className="danger"
                disabled={picked.length === 0}
                onClick={() =>
                  ask({
                    title: 'Delete these files',
                    description: `${picked.length} file${picked.length === 1 ? '' : 's'} will be permanently deleted. This cannot be undone.`,
                    confirmText: 'DELETE',
                    danger: true,
                    run: async (v) => {
                      const r = await api<{ deleted: number; skipped: number }>('/owner-api/owner/cleanup/delete', { method: 'POST', body: { keys: picked, reason: v.reason, confirm: v.confirm } });
                      setChecked(new Set());
                      const files = `${r.deleted} file${r.deleted === 1 ? '' : 's'}`;
                      return r.skipped > 0 ? `Deleted ${files}. ${r.skipped} could not be deleted and are still listed.` : `Deleted ${files}.`;
                    },
                  })
                }
              >
                Delete these
              </button>
            </div>
          ) : null}
        </>
      ) : null}
      {dialog}
    </section>
  );
}

export function Privacy() {
  const [notice, setNotice] = useState('');
  return (
    <>
      <h1>Privacy</h1>
      <div role="status" className="notice">{notice}</div>
      <Consent />
      <DeletionRequests tell={setNotice} />
      <CleanupSection tell={setNotice} />
    </>
  );
}
