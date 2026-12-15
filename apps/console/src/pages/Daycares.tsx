import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { api, useMe } from '../api';
import { QueryState } from '../ui/QueryState';
import { Table } from '../ui/Table';
import { shortDate } from '../ui/format';
import { daycareStatus } from '../ui/words';

export type DaycareRow = {
  id: string;
  name: string;
  status: string;
  state: string | null;
  directorName: string | null;
  createdByOwner: boolean;
  approvedAt: number | null;
  families: number;
};

const TABS = [
  ['pending', 'Waiting for approval'],
  ['approved', 'Approved'],
  ['rejected', 'Turned down'],
  ['suspended', 'Paused'],
] as const;
type Tab = (typeof TABS)[number][0];

export function Daycares() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab');
  const tab: Tab = TABS.some(([k]) => k === raw) ? (raw as Tab) : 'pending';
  const owner = useMe().data?.role === 'owner';
  const query = useQuery({ queryKey: ['daycares', tab], queryFn: () => api<{ daycares: DaycareRow[] }>(`/owner-api/owner/daycares?status=${tab}`) });
  // The server sends oldest first. A waiting list is a queue, so it stays that way; the others show the newest first.
  const rows = query.data ? (tab === 'pending' ? query.data.daycares : [...query.data.daycares].reverse()) : [];

  return (
    <>
      <h1>Daycares</h1>
      <div className="actions">
        <div role="group" aria-label="Which daycares" className="segmented">
          {TABS.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={k === tab} className={k === tab ? 'primary' : undefined} onClick={() => setParams({ tab: k }, { replace: true })}>
              {label}
            </button>
          ))}
        </div>
        {owner ? <Link to="/daycares/new" className="button">Add a daycare</Link> : null}
      </div>
      <p className="muted">{tab === 'pending' ? 'Oldest first: the one that has waited longest is at the top.' : 'Newest first.'}</p>
      <QueryState query={query} />
      {query.data ? (
        <Table
          rows={rows}
          empty="No daycares here."
          rowKey={(d) => d.id}
          columns={[
            { header: 'Daycare', cell: (d) => <Link to={`/daycares/${d.id}`}>{d.name}</Link> },
            { header: 'State', cell: (d) => d.state ?? '—' },
            { header: 'Director', cell: (d) => d.directorName ?? '—' },
            { header: 'Status', cell: (d) => daycareStatus(d.status) },
            { header: 'Approved', cell: (d) => (d.approvedAt ? shortDate(d.approvedAt) : '—') },
            { header: 'Families', cell: (d) => d.families, align: 'right' },
          ]}
        />
      ) : null}
    </>
  );
}
