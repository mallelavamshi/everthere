import { useEffect, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { QueryState } from '../ui/QueryState';
import { Table } from '../ui/Table';
import { relativeTime } from '../ui/format';
import { AUDIT_ACTION_OPTIONS, AUDIT_TARGET_OPTIONS, auditAction, auditTarget } from '../ui/words';

type Item = { id: string; at: number; actorEmail: string; actorRole: string; action: string; targetType: string | null; targetId: string | null; reason: string | null };
type Page = { items: Item[]; nextCursor: string | null };

const FILTERS = ['from', 'to', 'actor', 'action', 'targetType', 'targetId'] as const;
const DAY_END = 'T23:59:59.999Z';

/** The filters in the address, as the server's own query (dates become milliseconds). */
function serverQuery(params: URLSearchParams): URLSearchParams {
  const q = new URLSearchParams();
  for (const k of FILTERS) {
    const v = params.get(k)?.trim();
    if (!v) continue;
    if (k === 'from' || k === 'to') {
      const ms = Date.parse(k === 'from' ? `${v}T00:00:00Z` : `${v}${DAY_END}`);
      if (!Number.isNaN(ms)) q.set(k, String(ms));
    } else q.set(k, k === 'actor' ? v.toLowerCase() : v);
  }
  return q;
}

export function Audit() {
  const [params, setParams] = useSearchParams();
  const [draft, setDraft] = useState(() => Object.fromEntries(FILTERS.map((k) => [k, params.get(k) ?? ''])) as Record<(typeof FILTERS)[number], string>);
  // Back and forward change the address, so the form follows it.
  const urlKey = params.toString();
  useEffect(() => {
    setDraft(Object.fromEntries(FILTERS.map((k) => [k, params.get(k) ?? ''])) as Record<(typeof FILTERS)[number], string>);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlKey]);
  const q = serverQuery(params);
  const query = useInfiniteQuery({
    queryKey: ['audit', q.toString()],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams(q);
      if (pageParam) p.set('cursor', pageParam);
      return api<Page>(`/owner-api/owner/audit?${p}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = query.data?.pages.flatMap((p) => p.items) ?? [];
  const csv = new URLSearchParams(q);
  csv.set('format', 'csv');
  const set = (k: (typeof FILTERS)[number]) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setDraft({ ...draft, [k]: e.target.value });

  return (
    <>
      <h1>Audit log</h1>
      <p className="muted">Everything staff have changed, newest first. It can't be edited or deleted.</p>
      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault();
          const next = new URLSearchParams();
          for (const k of FILTERS) if (draft[k].trim()) next.set(k, draft[k].trim());
          setParams(next, { replace: true });
        }}
      >
        <label>From<input type="date" value={draft.from} onChange={set('from')} /></label>
        <label>To<input type="date" value={draft.to} onChange={set('to')} /></label>
        <label>Who<input value={draft.actor} onChange={set('actor')} placeholder="Staff email" /></label>
        <label>
          What they did
          <select value={draft.action} onChange={set('action')}>
            <option value="">Anything</option>
            {AUDIT_ACTION_OPTIONS.map(([code, words]) => <option key={code} value={code}>{words}</option>)}
          </select>
        </label>
        <label>
          About
          <select value={draft.targetType} onChange={set('targetType')}>
            <option value="">Anything</option>
            {AUDIT_TARGET_OPTIONS.map(([code, words]) => <option key={code} value={code}>{words}</option>)}
          </select>
        </label>
        <label>Reference<input value={draft.targetId} onChange={set('targetId')} placeholder="Id of the thing" /></label>
        <button type="submit" className="primary">Apply filters</button>
      </form>
      <p><a href={`/owner-api/owner/audit?${csv}`} download="audit.csv">Download CSV</a> <span className="muted">(up to 10,000 rows, with the filters above)</span></p>
      <QueryState query={query} />
      {query.data ? (
        <>
          <Table
            rows={rows}
            empty="Nothing matches these filters."
            rowKey={(r) => r.id}
            columns={[
              { header: 'When', cell: (r) => <span title={new Date(r.at).toLocaleString('en-US')}>{relativeTime(r.at)}</span> },
              { header: 'Who', cell: (r) => r.actorEmail },
              { header: 'What they did', cell: (r) => auditAction(r.action) },
              { header: 'About', cell: (r) => (r.targetType ? `${auditTarget(r.targetType)}${r.targetId ? ` ${/^[0-9A-Za-z-]{16,}$/.test(r.targetId) ? r.targetId.slice(0, 8) : r.targetId}` : ''}` : '—') },
              { header: 'Reason', cell: (r) => r.reason ?? '—' },
            ]}
          />
          {query.hasNextPage ? (
            <p><button type="button" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>Show more</button></p>
          ) : null}
        </>
      ) : null}
    </>
  );
}
