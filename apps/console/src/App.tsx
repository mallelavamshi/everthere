import { Navigate, Route, Routes } from 'react-router-dom';
import { ApiError, useMe } from './api';
import { Layout, NAV } from './ui/Layout';
import { Overview } from './pages/Overview';
import { Health } from './pages/Health';
import { Families } from './pages/Families';
import { FamilyPage } from './pages/FamilyPage';
import { Safety } from './pages/Safety';
import { CallsAvatars } from './pages/CallsAvatars';
import { Switches } from './pages/Switches';
import { Staff } from './pages/Staff';
import { Audit } from './pages/Audit';
import { Privacy } from './pages/Privacy';
import { Daycares } from './pages/Daycares';
import { DaycarePage } from './pages/DaycarePage';
import { NewDaycare } from './pages/NewDaycare';
import { Money } from './pages/Money';

function Placeholder({ title }: { title: string }) {
  return (
    <>
      <h1>{title}</h1>
      <p className="empty">Coming soon.</p>
    </>
  );
}

export function App() {
  const me = useMe();
  if (me.isPending) return <p className="screen-message">Loading…</p>;
  if (me.isError) {
    if (me.error instanceof ApiError && me.error.status === 403) {
      return (
        <div className="screen-message">
          <h1>You don't have access to this console</h1>
          <p>Ask an owner to add you to the staff list.</p>
        </div>
      );
    }
    return (
      <div className="screen-message">
        <h1>Something went wrong</h1>
        <p>{me.error instanceof Error ? me.error.message : 'Please try again.'}</p>
      </div>
    );
  }
  const owner = me.data.role === 'owner';
  return (
    <Routes>
      <Route element={<Layout me={me.data} />}>
        {NAV.filter((n) => !n.ownerOnly || owner).map((n) => (
          <Route key={n.to} path={n.to} element={n.to === '/' ? <Overview /> : n.to === '/health' ? <Health /> : n.to === '/families' ? <Families /> : n.to === '/safety' ? <Safety /> : n.to === '/calls' ? <CallsAvatars /> : n.to === '/switches' ? <Switches /> : n.to === '/staff' ? <Staff /> : n.to === '/audit' ? <Audit /> : n.to === '/privacy' ? <Privacy /> : n.to === '/daycares' ? <Daycares /> : n.to === '/money' ? <Money /> : <Placeholder title={n.label} />} />
        ))}
        <Route path="/families/:id" element={<FamilyPage />} />
        {owner ? <Route path="/daycares/new" element={<NewDaycare />} /> : null}
        <Route path="/daycares/:id" element={<DaycarePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
