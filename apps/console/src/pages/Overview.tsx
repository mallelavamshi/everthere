import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { OVERVIEW_DAYS, type OverviewView } from '@everthere/shared';
import { api } from '../api';
import { Chart } from '../ui/Chart';
import { QueryState } from '../ui/QueryState';
import { Stat } from '../ui/Stat';
import { money } from '../ui/format';

const usd = (dollars: number) => money(Math.round(dollars * 100));
const pct = (share: number | null) => (share === null ? 'None yet' : `${(share * 100).toFixed(1)}%`);

function useDays(): [number, (d: number) => void] {
  const [params, setParams] = useSearchParams();
  const raw = Number(params.get('days'));
  const days = (OVERVIEW_DAYS as readonly number[]).includes(raw) ? raw : 30;
  return [days, (d) => setParams({ days: String(d) }, { replace: true })];
}

export function Overview() {
  const [days, setDays] = useDays();
  const query = useQuery({ queryKey: ['overview', days], placeholderData: keepPreviousData, queryFn: () => api<OverviewView>(`/owner-api/owner/overview?days=${days}`) });
  const v = query.data;
  return (
    <>
      <h1>Overview</h1>
      <div role="group" aria-label="Time range" className="segmented">
        {OVERVIEW_DAYS.map((d) => (
          <button key={d} type="button" aria-pressed={d === days} className={d === days ? 'primary' : undefined} onClick={() => setDays(d)}>
            {d} days
          </button>
        ))}
      </div>
      <QueryState query={query} />
      {v ? (
        <>
          <h2>Families</h2>
          <div className="stat-grid">
            <Stat label="Paying families" value={v.paying} />
            <Stat label="On free trial" value={v.onTrial} />
            <Stat label="Given free time" value={v.comped} hint="Families we gave free access" />
            <Stat label="Families who left" value={pct(v.churn)} hint="Paying families whose plan ended in this period" />
            <Stat label="Active in the last 7 days" value={v.activeFamilies7} hint={`${v.activeFamilies30} in the last 30 days`} />
            <Stat label="Trials that became paid" value={pct(v.trialToPaid)} hint={`${v.trialsStarted} trials started`} />
          </div>
          <h2>Money</h2>
          <div className="stat-grid">
            <Stat label="Money in this month" value={usd(v.mrrGross)} hint="Estimate, before the store's cut" />
            <Stat label="After Google's cut" value={usd(v.mrrNet)} />
            <Stat label="Minute packs sold" value={usd(v.packSales.usd)} hint={`${v.packSales.count} sold`} />
            <Stat label="What a call minute costs us" value={v.costPerMinute === null ? 'None yet' : `$${v.costPerMinute.toFixed(3)}`} />
            <Stat label="What a call minute earns" value={`$${v.pricePerIncludedMinute.toFixed(3)}`} hint="Plan price per included minute" />
          </div>
          <h2>Daycares and cleanup</h2>
          <div className="stat-grid">
            <Stat label="Daycares waiting for approval" value={v.daycares.pending} />
            <Stat label="Approved daycares" value={v.daycares.approved} hint={`${v.daycares.familiesBrought} families brought`} />
            <Stat label="Commission owed" value={money(v.daycares.commissionOwedCents)} />
            <Stat
              label="Deletions overdue"
              value={<span className={v.deletionOverdue > 0 ? 'bad' : undefined}>{v.deletionOverdue}</span>}
              hint={v.deletionOverdue > 0 ? 'Needs attention now' : 'Nothing overdue'}
            />
          </div>
          <h2>Avatars and notifications</h2>
          <div className="stat-grid">
            <Stat label="Avatars built" value={v.avatarBuilds.ready} hint={`${v.avatarBuilds.started} started, ${v.avatarBuilds.failed} failed`} />
            <Stat label="Avatar failure rate" value={pct(v.avatarBuilds.failureRate)} />
            <Stat label="Notifications sent" value={v.push.sent} hint={`${v.push.failed} failed`} />
          </div>
          <h2>New sign-ups per day</h2>
          <Chart kind="bar" title="New sign-ups per day" points={v.signupsByDay.map((p) => ({ label: p.day, value: p.n }))} />
          <h2>Calls per day</h2>
          <Chart kind="bar" title="Calls per day" points={v.callsByDay.map((p) => ({ label: p.day, value: p.calls }))} />
          <h2>Cost per day</h2>
          <Chart title="Cost per day" points={v.callsByDay.map((p) => ({ label: p.day, value: p.costUsd }))} />
          <h2>Money in against cost, per day</h2>
          <Chart title="Money in minus cost, per day" points={v.callsByDay.map((p) => ({ label: p.day, value: Math.round((p.revenueUsd - p.costUsd) * 100) / 100 }))} />
        </>
      ) : null}
    </>
  );
}
