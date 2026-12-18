import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { QueryState } from '../ui/QueryState';
import { Table } from '../ui/Table';
import { relativeTime } from '../ui/format';

type Colour = 'green' | 'amber' | 'red';
type HealthView = {
  sources: Record<string, Colour>;
  recent: { id: string; at: number; source: string; kind: string; statusCode: number | null; route: string | null; detail: string | null }[];
  cron: { name: string; lastRunAt: number; ok: boolean }[];
  push: { day: string; sent: number; failed: number }[];
  creditGuard: { capUsd: number; spentUsd: number; period: 'lifetime' | 'monthly'; warn: boolean; warnShare: number };
};

const SOURCE_NAMES: Record<string, string> = {
  api: 'App server',
  napster: 'Avatar service',
  clerk: 'Sign-in',
  fcm: 'Push notifications',
  revenuecat: 'Payments (Google Play)',
  email: 'Email',
  cron: 'Background jobs',
  access: 'Staff sign-in',
};
const CRON_NAMES: Record<string, string> = {
  resetDemoWorld: 'Reset the demo world',
  findCleanupCandidates: 'Find accounts to clean up',
  evaluateOpenReferrals: 'Check daycare referrals',
  finalizeEnded: 'Wrap up finished calls',
  capOverdue: 'Stop calls that ran too long',
  advanceCreating: 'Finish building avatars',
  clearExpiredNotes: 'Clear expired notes',
  abortStaleUploads: 'Cancel stalled uploads',
  deleteDueRawFiles: 'Delete raw recordings that are due',
  finishDeferredRetirements: 'Finish retiring old avatars',
  pruneOps: 'Tidy the health log',
};
const WORDS: Record<Colour, string> = { green: 'Working', amber: 'Problems in the last day', red: 'Problems in the last hour' };

/** "finishDeferredRetirements" or "push_failed" to "Finish deferred retirements". */
function humanise(key: string): string {
  const s = key.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
const sourceName = (k: string) => SOURCE_NAMES[k] ?? k;
const cronName = (k: string) => CRON_NAMES[k] ?? humanise(k);

export function Health() {
  const query = useQuery({ queryKey: ['health'], queryFn: () => api<HealthView>('/owner-api/owner/health') });
  const v = query.data;
  const now = Date.now();
  const cap = v?.creditGuard;
  const capShare = cap && cap.capUsd > 0 ? Math.min(100, Math.round((cap.spentUsd / cap.capUsd) * 100)) : 0;
  return (
    <>
      <h1>Health</h1>
      <QueryState query={query} />
      {v && cap ? (
        <>
          <h2>Services</h2>
          <ul className="health-list">
            {Object.entries(v.sources).map(([k, c]) => (
              <li key={k} aria-label={`${sourceName(k)}: ${WORDS[c]}`}>
                <span className={`dot ${c}`} aria-hidden="true" /> {sourceName(k)}: <strong>{WORDS[c]}</strong>
              </li>
            ))}
          </ul>
          <h2>Spending cap</h2>
          <p>
            Spent {cap.period === 'monthly' ? 'this month' : 'so far'}: ${cap.spentUsd.toFixed(2)} of ${cap.capUsd.toFixed(2)}
          </p>
          <div role="progressbar" aria-label="Spent against the cap" aria-valuemin={0} aria-valuemax={100} aria-valuenow={capShare} className={`bar${cap.warn ? ' warn' : ''}`}>
            <div style={{ width: `${capShare}%` }} />
          </div>
          {cap.warn ? <p role="status" className="bad">Spending has passed {Math.round(cap.warnShare * 100)}% of the cap. Calls stop when it is reached.</p> : null}
          <h2>Recent errors</h2>
          <Table
            rows={v.recent.slice(0, 20)}
            empty="No errors recorded."
            rowKey={(r) => r.id}
            columns={[
              { header: 'When', cell: (r) => relativeTime(r.at, now) },
              { header: 'Area', cell: (r) => sourceName(r.source) },
              { header: 'What happened', cell: (r) => [humanise(r.kind), r.statusCode, r.route, r.detail].filter(Boolean).join(' · ') },
            ]}
          />
          <h2>Background jobs</h2>
          <Table
            rows={v.cron}
            empty="No jobs have run yet."
            rowKey={(r) => r.name}
            columns={[
              { header: 'Job', cell: (r) => cronName(r.name) },
              { header: 'Last run', cell: (r) => relativeTime(r.lastRunAt, now) },
              { header: 'Result', cell: (r) => (r.ok ? 'Worked' : 'Failed') },
            ]}
          />
          <h2>Push notifications</h2>
          <Table
            rows={[...v.push].reverse()}
            empty="No notifications sent in the last 7 days."
            rowKey={(r) => r.day}
            columns={[
              { header: 'Day', cell: (r) => r.day },
              { header: 'Sent', cell: (r) => r.sent, align: 'right' },
              { header: 'Failed', cell: (r) => r.failed, align: 'right' },
            ]}
          />
        </>
      ) : null}
    </>
  );
}
