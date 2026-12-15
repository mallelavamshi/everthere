import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { StaffRole } from '@everthere/shared';
import { api, useMe } from '../api';
import { QueryState } from '../ui/QueryState';
import { Table } from '../ui/Table';
import { shortDate } from '../ui/format';
import { useConfirmedAction } from '../ui/useConfirmedAction';
import { staffRole } from '../ui/words';

type Member = { email: string; role: StaffRole; addedBy: string; addedAt: number };

export function Staff() {
  const qc = useQueryClient();
  const me = useMe();
  const [notice, setNotice] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<StaffRole>('support');
  const query = useQuery({ queryKey: ['staff'], queryFn: () => api<{ staff: Member[] }>('/owner-api/owner/staff') });
  const { ask, dialog } = useConfirmedAction({ tell: setNotice, refresh: () => qc.invalidateQueries({ queryKey: ['staff'] }) });
  const mine = me.data?.email.toLowerCase();
  const path = (e: string) => `/owner-api/owner/staff/${encodeURIComponent(e)}`;
  const emailOk = /^\S+@\S+\.\S+$/.test(email.trim());

  return (
    <>
      <h1>Staff</h1>
      <div role="status" className="notice">{notice}</div>
      <section className="section">
        <h2>Add a person</h2>
        <p className="muted">Owners can do everything. Support can look things up and help families, but can't change money or platform settings.</p>
        <p className="banner-warn">Also add this email to the Cloudflare Access policy, or they can't sign in.</p>
        <div className="setting-edit">
          <label htmlFor="staff-email">Email</label>
          <input id="staff-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
          <label htmlFor="staff-role">Role</label>
          <select id="staff-role" value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
            <option value="support">Support</option>
            <option value="owner">Owner</option>
          </select>
          <button
            type="button"
            className="primary"
            disabled={!emailOk}
            onClick={() =>
              ask({
                title: 'Add this person',
                description: `They'll be added as ${staffRole(role).toLowerCase()}. Remember to add them to the Cloudflare Access policy too.`,
                run: async (v) => {
                  await api('/owner-api/owner/staff', { method: 'POST', body: { email: email.trim(), role, reason: v.reason } });
                  setEmail('');
                },
                success: 'Person added.',
              })
            }
          >
            Add person
          </button>
        </div>
      </section>
      <QueryState query={query} />
      {query.data ? (
        <Table
          rows={query.data.staff}
          empty="No staff yet."
          rowKey={(s) => s.email}
          columns={[
            { header: 'Email', cell: (s) => (s.email.toLowerCase() === mine ? `${s.email} (you)` : s.email) },
            { header: 'Role', cell: (s) => staffRole(s.role) },
            { header: 'Added', cell: (s) => shortDate(s.addedAt) },
            {
              header: 'Change',
              cell: (s) => {
                const next: StaffRole = s.role === 'owner' ? 'support' : 'owner';
                return (
                  <>
                    <button
                      type="button"
                      disabled={s.email.toLowerCase() === mine}
                      title={s.email.toLowerCase() === mine ? "You can't change your own role. Ask another owner." : undefined}
                      aria-label={`Make ${s.email} ${next === 'owner' ? 'an owner' : 'support'}`}
                      onClick={() =>
                        ask({
                          title: 'Change role',
                          description: `${s.email} will become ${next === 'owner' ? 'an owner' : 'support staff'}.`,
                          run: async (v) => {
                            await api(path(s.email), { method: 'PATCH', body: { role: next, reason: v.reason } });
                          },
                          success: 'Role changed.',
                        })
                      }
                    >
                      {next === 'owner' ? 'Make owner' : 'Make support'}
                    </button>{' '}
                    <button
                      type="button"
                      className="danger"
                      aria-label={`Remove ${s.email}`}
                      disabled={s.email.toLowerCase() === mine}
                      title={s.email.toLowerCase() === mine ? "You can't remove yourself." : undefined}
                      onClick={() =>
                        ask({
                          title: 'Remove this person',
                          description: `${s.email} will no longer be able to use the console. Also remove them from the Cloudflare Access policy.`,
                          confirmText: s.email,
                          danger: true,
                          run: async (v) => {
                            await api(path(s.email), { method: 'DELETE', body: { reason: v.reason } });
                          },
                          success: 'Person removed.',
                        })
                      }
                    >
                      Remove
                    </button>
                  </>
                );
              },
            },
          ]}
        />
      ) : null}
      {dialog}
    </>
  );
}
