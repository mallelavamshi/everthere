import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { OVERVIEW_DAYS, type AvatarQueueItem, type CallHistoryView, type LiveCallView } from '@everthere/shared';
import { api, useMe } from '../api';
import { CopyButton } from '../ui/CopyButton';
import { QueryState } from '../ui/QueryState';
import { Stat } from '../ui/Stat';
import { Table } from '../ui/Table';
import { duration, relativeTime } from '../ui/format';
import { useConfirmedAction } from '../ui/useConfirmedAction';
import { avatarKind, avatarStatus, callKind, endedReason } from '../ui/words';

const LIVE_REFRESH_MS = 15_000;
const DAY_MS = 86_400_000;
/** What the server says when it can't rebuild an avatar from its recordings. */
const RECORDINGS_GONE = 'The recordings are gone. The parent needs to make a new avatar.';

const when = (ms: number) => relativeTime(ms);

function LiveCalls({ owner, tell }: { owner: boolean; tell: (m: string) => void }) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ['live-calls'],
    queryFn: () => api<{ items: LiveCallView[] }>('/owner-api/owner/calls/live'),
    // Pauses by itself while the tab is hidden.
    refetchInterval: LIVE_REFRESH_MS,
  });
  const { ask, dialog } = useConfirmedAction({ tell, refresh: () => qc.invalidateQueries({ queryKey: ['live-calls'] }) });
  // One clock for the whole list, so every "Running for" counts up together.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const items = query.data?.items ?? [];
  return (
    <section className="section">
      <h2>Calls happening now</h2>
      <QueryState query={query} />
      {query.data ? (
        <>
          <Table
            rows={items}
            empty="No calls right now."
            rowKey={(c) => c.id}
            columns={[
              { header: 'Child', cell: (c) => c.childFirstName ?? '—' },
              { header: 'Started by', cell: (c) => c.caregiverName || 'Unknown' },
              { header: 'Daycare', cell: (c) => c.orgName ?? '—' },
              { header: 'Running for', cell: (c) => `${duration(Math.max(0, now - c.startedAt) / 1000)} of ${duration(c.capMs / 1000)}` },
              ...(owner
                ? [{
                    header: 'Action',
                    cell: (c: LiveCallView) => (
                      <button
                        type="button"
                        className="danger"
                        onClick={() =>
                          ask({
                            title: 'End this call',
                            description: `The call${c.childFirstName ? ` with ${c.childFirstName}` : ''} stops right away.`,
                            confirmText: 'END',
                            danger: true,
                            run: async (v) => {
                              const r = await api<{ ended: boolean }>(`/owner-api/owner/calls/${c.id}/end`, { method: 'POST', body: v });
                              return r.ended ? 'Call ended.' : 'That call had already finished.';
                            },
                          })
                        }
                      >
                        End call
                      </button>
                    ),
                  }]
                : []),
            ]}
          />
          {owner && items.length > 0 ? (
            <div className="actions">
              <button
                type="button"
                className="danger"
                onClick={() =>
                  ask({
                    title: 'End every call',
                    description: 'Every call happening right now stops straight away.',
                    confirmText: 'END',
                    danger: true,
                    run: async (v) => {
                      const r = await api<{ count: number }>('/owner-api/owner/calls/end-all', { method: 'POST', body: v });
                      return `Ended ${r.count} ${r.count === 1 ? 'call' : 'calls'}.`;
                    },
                  })
                }
              >
                End every call
              </button>
            </div>
          ) : null}
        </>
      ) : null}
      {dialog}
    </section>
  );
}

function BuildQueue({ owner, tell }: { owner: boolean; tell: (m: string) => void }) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['avatar-queue'], queryFn: () => api<{ items: AvatarQueueItem[] }>('/owner-api/owner/avatars/queue') });
  const { ask, dialog } = useConfirmedAction({ tell, refresh: () => qc.invalidateQueries({ queryKey: ['avatar-queue'] }) });
  return (
    <section className="section">
      <h2>Avatars being made</h2>
      <p className="muted">To add a demo avatar, open the family that made it and use “Use as a demo avatar”.</p>
      <QueryState query={query} />
      {query.data ? (
        <Table
          rows={query.data.items}
          empty="No avatars are being made."
          rowKey={(a) => a.id}
          columns={[
            { header: 'Kind', cell: (a) => avatarKind(a.kind) },
            { header: 'Status', cell: (a) => avatarStatus(a.status) },
            { header: 'Waiting', cell: (a) => duration(a.ageMs / 1000) },
            { header: 'Family', cell: (a) => (a.familyId ? <Link to={`/families/${a.familyId}`}>Open the family</Link> : '—') },
            ...(owner
              ? [{
                  header: 'Avatar service ids',
                  cell: (a: AvatarQueueItem) => (
                    <>
                      {a.napsterCompanionId ? <div>Companion <code>{a.napsterCompanionId}</code> <CopyButton text={a.napsterCompanionId} label="Copy companion id" /></div> : null}
                      {a.napsterAgentId ? <div>Agent <code>{a.napsterAgentId}</code> <CopyButton text={a.napsterAgentId} label="Copy agent id" /></div> : null}
                      {!a.napsterCompanionId && !a.napsterAgentId ? '—' : null}
                    </>
                  ),
                },
                {
                  header: 'Actions',
                  cell: (a: AvatarQueueItem) => (
                    <div className="actions">
                      {a.status === 'failed' ? (
                        <>
                          <button
                            type="button"
                            disabled={!a.canRetry}
                            aria-describedby={a.canRetry ? undefined : `gone-${a.id}`}
                            onClick={() =>
                              ask({
                                title: 'Try building this avatar again',
                                description: 'This starts a new build from the same recordings or photo. A build costs Napster credit. It does not count against the parent’s monthly limit.',
                                run: async (v) => {
                                  await api(`/owner-api/owner/avatars/${a.id}/retry`, { method: 'POST', body: { reason: v.reason } });
                                  return 'A new build has started.';
                                },
                              })
                            }
                          >
                            Retry
                          </button>
                          {a.canRetry ? null : <span id={`gone-${a.id}`} className="muted">{RECORDINGS_GONE}</span>}
                        </>
                      ) : null}
                      <button
                        type="button"
                        className="danger"
                        onClick={() =>
                          ask({
                            title: 'Retire this avatar',
                            description: 'It can never be used again and is deleted from the avatar service. Past calls stay in the history without a picture.',
                            confirmText: 'RETIRE',
                            danger: true,
                            run: async (v) => {
                              await api(`/owner-api/owner/avatars/${a.id}/retire`, { method: 'POST', body: v });
                              return 'Avatar retired.';
                            },
                          })
                        }
                      >
                        Retire
                      </button>
                    </div>
                  ),
                }]
              : []),
          ]}
        />
      ) : null}
      {dialog}
    </section>
  );
}

type DaycareOption = { id: string; name: string };

function History() {
  const [params, setParams] = useSearchParams();
  const raw = Number(params.get('days'));
  const days = (OVERVIEW_DAYS as readonly number[]).includes(raw) ? raw : 30;
  const family = (params.get('family') ?? '').trim();
  const avatar = (params.get('avatar') ?? '').trim();
  const org = (params.get('org') ?? '').trim();
  const familyName = (params.get('familyName') ?? '').trim();
  const avatarName = (params.get('avatarName') ?? '').trim();
  const set = (next: Record<string, string | null>) => {
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(next)) {
        if (v) n.set(k, v);
        else n.delete(k);
      }
      return n;
    }, { replace: true });
  };
  // The start of the range is fixed when a range is chosen, so every page and the totals use the same one.
  const from = useMemo(() => Date.now() - days * DAY_MS, [days]);
  const daycares = useQuery({ queryKey: ['daycare-names'], queryFn: () => api<{ daycares: DaycareOption[] }>('/owner-api/owner/daycares') });
  const query = useInfiniteQuery({
    queryKey: ['call-history', days, from, family, avatar, org],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ from: String(from) });
      if (family) q.set('familyId', family);
      if (avatar) q.set('avatarId', avatar);
      if (org) q.set('orgId', org);
      if (pageParam) q.set('cursor', pageParam);
      return api<CallHistoryView>(`/owner-api/owner/calls?${q}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  // Arriving from a family page with a filter: bring the history into view.
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    if (family || avatar) top.current?.scrollIntoView?.();
    // Only on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const rows = query.data?.pages.flatMap((p) => p.items) ?? [];
  const totals = query.data?.pages[0]?.totals;
  const short = (id: string) => id.slice(0, 8);
  return (
    <section className="section" ref={top}>
      <h2>Call history</h2>
      <div role="group" aria-label="Time range" className="segmented">
        {OVERVIEW_DAYS.map((d) => (
          <button key={d} type="button" aria-pressed={d === days} className={d === days ? 'primary' : undefined} onClick={() => set({ days: String(d) })}>{d} days</button>
        ))}
      </div>
      <div className="actions">
        <label htmlFor="history-org">Daycare</label>
        <select id="history-org" value={org} onChange={(e) => set({ org: e.target.value })}>
          <option value="">Every daycare</option>
          {(daycares.data?.daycares ?? []).map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
        {org ? <Link to={`/daycares/${org}`}>Open this daycare</Link> : null}
        {family ? (
          <span className="chip">
            Family: {familyName || short(family)}
            <button type="button" aria-label="Stop filtering by this family" onClick={() => set({ family: null, familyName: null })}>×</button>
          </span>
        ) : null}
        {avatar ? (
          <span className="chip">
            Avatar: {avatarName || short(avatar)}
            <button type="button" aria-label="Stop filtering by this avatar" onClick={() => set({ avatar: null, avatarName: null })}>×</button>
          </span>
        ) : null}
      </div>
      <QueryState query={query} />
      {totals ? (
        <div className="stat-grid">
          <Stat label="Calls" value={totals.calls} />
          <Stat label="Minutes" value={totals.minutes} />
          <Stat label="Cost" value={`$${totals.costUsd.toFixed(2)}`} />
        </div>
      ) : null}
      {query.data ? (
        <>
          <Table
            rows={rows}
            empty="No calls in this time."
            rowKey={(c) => c.id}
            columns={[
              { header: 'When', cell: (c) => when(c.startedAt) },
              { header: 'Kind', cell: (c) => callKind(c.kind) },
              { header: 'Length', cell: (c) => (c.durationS === null ? '—' : duration(c.durationS)) },
              { header: 'Cost', cell: (c) => (c.costUsd === null ? '—' : `$${c.costUsd.toFixed(2)}`), align: 'right' },
              { header: 'Ended because', cell: (c) => endedReason(c.endedReason) },
              { header: 'Summary', cell: (c) => (c.hasSummary ? 'Yes' : 'No') },
              { header: 'Concerns', cell: (c) => c.flagCount },
              { header: 'Family', cell: (c) => (c.familyId ? <Link to={`/families/${c.familyId}`}>Open the family</Link> : '—') },
            ]}
          />
          {query.hasNextPage ? (
            <button type="button" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
              {query.isFetchingNextPage ? 'Loading…' : 'Show older calls'}
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

export function CallsAvatars() {
  const me = useMe();
  const owner = me.data?.role === 'owner';
  const [notice, setNotice] = useState('');
  return (
    <>
      <h1>Calls &amp; avatars</h1>
      <div role="status" className="notice">{notice}</div>
      <LiveCalls owner={owner} tell={setNotice} />
      <BuildQueue owner={owner} tell={setNotice} />
      <History />
    </>
  );
}
