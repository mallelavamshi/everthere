import { NavLink, Outlet } from 'react-router-dom';
import type { Me } from '../api';

export const NAV: { to: string; label: string; ownerOnly?: boolean }[] = [
  { to: '/', label: 'Overview' },
  { to: '/families', label: 'Families' },
  { to: '/daycares', label: 'Daycares' },
  { to: '/safety', label: 'Safety' },
  { to: '/calls', label: 'Calls & avatars' },
  { to: '/money', label: 'Money' },
  { to: '/switches', label: 'Switches', ownerOnly: true },
  { to: '/privacy', label: 'Privacy', ownerOnly: true },
  { to: '/health', label: 'Health' },
  { to: '/audit', label: 'Audit log' },
  { to: '/staff', label: 'Staff', ownerOnly: true },
];

export function Layout({ me }: { me: Me }) {
  return (
    <div className="layout">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">EverThere</div>
        {NAV.filter((n) => !n.ownerOnly || me.role === 'owner').map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'} className={({ isActive }) => (isActive ? 'active' : undefined)}>
            {n.label}
          </NavLink>
        ))}
        <div className="whoami">
          <div>{me.email}</div>
          <div className="role">{me.role}</div>
        </div>
      </nav>
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
