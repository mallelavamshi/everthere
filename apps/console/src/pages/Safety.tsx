import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import type { FlagReviewStatus, SafetyItem, SafetyItemView } from '@everthere/shared';
import { api, useMe } from '../api';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { QueryState } from '../ui/QueryState';
import { Table } from '../ui/Table';
import { relativeTime, shortDate } from '../ui/format';
import { flagCategory, flagStatus, severity, speakerLabel } from '../ui/words';

type Turn = { speaker: string; text: string };
type Action = { status: Exclude<FlagReviewStatus, 'open'>; label: string; title: string; description: string; done: string; danger?: boolean };

const ACTIONS: Action[] = [
  { status: 'resolved', label: 'Resolve', title: 'Resolve this item', description: 'Mark it as dealt with. Write a short note on what you did.', done: 'Resolved.' },
  { status: 'dismissed', label: 'Dismiss', title: 'Dismiss this item', description: 'Nothing needs doing. Write a short note on why.', done: 'Dismissed.' },
  { status: 'escalated', label: 'Escalate', title: 'Escalate this item', description: 'Keep it at the top of the list until someone resolves it. Write a short note on why.', done: 'Escalated.', danger: true },
];

/** The text with the quote picked out (ignoring case), or the plain text when it isn't in there. */
function Highlighted({ text, quote }: { text: string; quote: string | null }) {
  const q = quote?.trim();
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (!q || at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

function Turns({ turns, quote }: { turns: Turn[]; quote: string | null }) {
  // The server picks the first turn that holds the quote, so only that one is marked.
  const q = quote?.trim().toLowerCase();
  const hit = q ? turns.findIndex((t) => t.text.toLowerCase().includes(q)) : -1;
  return (
    <ol className="turns">
      {turns.map((t, i) => (
        <li key={i}>
          <strong>{speakerLabel(t.speaker)}</strong>
          <p>{i === hit ? <Highlighted text={t.text} quote={quote} /> : t.text}</p>
        </li>
      ))}
    </ol>
  );
}

function Drawer({ item, owner, onClose, onDone }: { item: SafetyItem; owner: boolean; onClose: () => void; onDone: (message: string) => void }) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['flag', item.flagId], queryFn: () => api<SafetyItemView>(`/owner-api/owner/flags/${item.flagId}`), gcTime: 0 });
  const [action, setAction] = useState<Action | null>(null);
  const [asking, setAsking] = useState(false);
  // The whole call is held only here, never in the query cache, and goes when the drawer closes.
  const [full, setFull] = useState<{ role: string; text: string }[] | null>(null);
  const v = query.data;

  return (
    <aside className="drawer" aria-label="Report details">
      <div className="drawer-head">
        <h2>{flagCategory(item.category)}</h2>
        <button type="button" onClick={onClose}>Close</button>
      </div>
      <p className="muted">
        {shortDate(item.at)} ({relativeTime(item.at)}) · {severity(item.severity)} · {flagStatus(item.status)}
      </p>
      <p>
        {item.childFirstName ? `${item.childFirstName}'s call. ` : ''}
        {item.familyId ? <Link to={`/families/${item.familyId}`}>Open the family</Link> : <span className="muted">Not linked to a family.</span>}
      </p>
      {item.quote ? <blockquote>“{item.quote}”</blockquote> : <p className="muted">No quote was saved. These are the last turns of the call.</p>}
      <QueryState query={query} />
      {v ? (
        <>
          <h3>What was said around it</h3>
          {v.context.length === 0 ? <p className="empty">No transcript is available for this call.</p> : <Turns turns={v.context} quote={item.quote} />}
        </>
      ) : null}
      {full ? (
        <>
          <h3>Full call</h3>
          {full.length === 0 ? <p className="empty">The transcript is empty.</p> : <Turns turns={full.map((t) => ({ speaker: t.role, text: t.text }))} quote={item.quote} />}
        </>
      ) : null}
      <div className="actions">
        {ACTIONS.map((a) => (
          <button key={a.status} type="button" className={a.danger ? 'danger' : undefined} onClick={() => setAction(a)}>{a.label}</button>
        ))}
        {owner && !full ? <button type="button" onClick={() => setAsking(true)}>Read full call</button> : null}
      </div>
      {action ? (
        <ConfirmDialog
          open
          title={action.title}
          description={action.description}
          onClose={() => setAction(null)}
          onConfirm={async (r) => {
            await api(`/owner-api/owner/flags/${item.flagId}/review`, { method: 'POST', body: { status: action.status, reason: r.reason, note: r.reason } });
            await Promise.all([qc.invalidateQueries({ queryKey: ['safety'] }), qc.invalidateQueries({ queryKey: ['flag', item.flagId] })]);
            onDone(action.done);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={asking}
        title="Read the full call"
        description="This opens everything said in the call. Your reason is written to the audit log."
        onClose={() => setAsking(false)}
        onConfirm={async (r) => {
          const res = await api<{ transcript: { role: string; text: string }[] }>(`/owner-api/owner/sessions/${item.sessionId}/transcript`, { method: 'POST', body: { reason: r.reason } });
          setFull(res.transcript);
        }}
      />
    </aside>
  );
}

export function Safety() {
  const me = useMe();
  const owner = me.data?.role === 'owner';
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'concerns' ? 'concerns' : 'reports';
  const status = params.get('status') === 'all' ? 'all' : 'open';
  const [openId, setOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const query = useQuery({ queryKey: ['safety', tab, status], queryFn: () => api<{ items: SafetyItem[] }>(`/owner-api/owner/safety?tab=${tab}&status=${status}`) });
  const items = query.data?.items ?? [];
  const opened = items.find((i) => i.flagId === openId) ?? null;
  const set = (next: { tab?: string; status?: string }) => {
    setOpenId(null);
    setParams({ tab: next.tab ?? tab, status: next.status ?? status }, { replace: true });
  };

  return (
    <>
      <h1>Safety</h1>
      <div role="status" className="notice">{notice}</div>
      <div role="group" aria-label="Which list" className="segmented">
        {([['reports', 'Reports'], ['concerns', 'Concerns']] as const).map(([k, label]) => (
          <button key={k} type="button" aria-pressed={k === tab} className={k === tab ? 'primary' : undefined} onClick={() => set({ tab: k })}>{label}</button>
        ))}
      </div>{' '}
      <div role="group" aria-label="Show" className="segmented">
        {([['open', 'Needs a look'], ['all', 'Everything']] as const).map(([k, label]) => (
          <button key={k} type="button" aria-pressed={k === status} className={k === status ? 'primary' : undefined} onClick={() => set({ status: k })}>{label}</button>
        ))}
      </div>
      <p className="muted">
        {tab === 'reports' ? 'Replies that parents reported.' : 'Serious concerns the avatar or the after-call check raised.'} Escalated items stay at the top.
      </p>
      <QueryState query={query} />
      {query.data ? (
        <Table
          rows={items}
          empty={status === 'open' ? 'Nothing needs a look.' : 'Nothing here yet.'}
          rowKey={(r) => r.flagId}
          columns={[
            { header: 'When', cell: (r) => relativeTime(r.at) },
            { header: 'What', cell: (r) => flagCategory(r.category) },
            { header: 'How serious', cell: (r) => severity(r.severity) },
            { header: 'What was said', cell: (r) => (r.quote ? `“${r.quote}”` : '—') },
            { header: 'Child', cell: (r) => r.childFirstName ?? '—' },
            { header: 'Status', cell: (r) => (r.status === 'escalated' ? <span className="bad">{flagStatus(r.status)}</span> : flagStatus(r.status)) },
            { header: 'Details', cell: (r) => <button type="button" onClick={() => { setNotice(''); setOpenId(r.flagId); }}>Open</button> },
          ]}
        />
      ) : null}
      {opened ? (
        <Drawer
          key={opened.flagId}
          item={opened}
          owner={owner}
          onClose={() => setOpenId(null)}
          onDone={(m) => {
            setOpenId(null);
            setNotice(m);
          }}
        />
      ) : null}
    </>
  );
}
