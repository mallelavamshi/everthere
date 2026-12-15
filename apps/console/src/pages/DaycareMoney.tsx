import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Table } from '../ui/Table';
import { money, shortDate } from '../ui/format';
import type { useConfirmedAction } from '../ui/useConfirmedAction';
import { ledgerKind, monthLabel, referralProgress, referralStatus, statementStatus } from '../ui/words';

type Ask = ReturnType<typeof useConfirmedAction>['ask'];

export type MoneySettings = { commissionDefaultCents: number; realCallsRequired: number; paidMonthsRequired: number; demoMinutesDefault: number };
export type DaycareMoneyView = {
  settings: MoneySettings;
  referrals: { familyId: string; status: string; realCalls: number; paidMonths: number; amountCents: number | null }[];
  unassigned: { id: string; familyId: string | null; kind: string; amountCents: number; createdAt: number }[];
  statements: { id: string; periodMonth: string; totalCents: number; status: string; paidAt: number | null; paidReference: string | null; paidBy: string | null }[];
};

/** The dollars the server expects typed back: signed, two decimals ("15.00", "-15.00"). */
const typedTotal = (cents: number): string => (cents / 100).toFixed(2);

function MarkPaid({ s, ask, refresh }: { s: DaycareMoneyView['statements'][number]; ask: Ask; refresh: () => Promise<unknown> }) {
  const [ref, setRef] = useState('');
  const label = `Payment reference for ${monthLabel(s.periodMonth)}`;
  const nothingToPay = s.totalCents <= 0;
  return (
    <div className="setting-edit">
      <label htmlFor={`ref-${s.id}`} className="visually-hidden">{label}</label>
      <input id={`ref-${s.id}`} placeholder="e.g. PayPal 2026-01-05" value={ref} onChange={(e) => setRef(e.target.value)} autoComplete="off" />
      <button
        type="button"
        disabled={ref.trim() === ''}
        onClick={() =>
          ask({
            title: 'Mark this statement paid',
            description: `${monthLabel(s.periodMonth)}: ${money(s.totalCents)}. ${nothingToPay ? 'No money changes hands for this statement. ' : 'Pay the daycare yourself first (outside this console); this only records it. '}Reference: ${ref.trim()}.`,
            confirmText: typedTotal(s.totalCents),
            run: async (v) => {
              try {
                await api(`/owner-api/owner/statements/${s.id}/paid`, { method: 'POST', body: { reference: ref.trim(), reason: v.reason, confirm: v.confirm } });
              } catch (e) {
                // The total may have moved: show the new one behind the message.
                void refresh();
                throw e;
              }
            },
            success: 'Marked paid.',
          })
        }
      >
        Mark paid
      </button>
    </div>
  );
}

export function TaxNote() {
  return (
    <p className="muted">
      Pay daycares outside EverThere (for example by PayPal), then mark the statement paid here. We keep no bank or tax details. US daycares need to send you a W-9 before you pay them, and once a daycare is paid more than the IRS threshold in a year you need to send it a 1099.
    </p>
  );
}

export function DaycareMoney({ orgId, data, owner, ask, refresh }: { orgId: string; data: DaycareMoneyView; owner: boolean; ask: Ask; refresh: () => Promise<unknown> }) {
  const waiting = data.unassigned.reduce((sum, l) => sum + l.amountCents, 0);
  return (
    <>
      <section className="section">
        <h2>Families it brought</h2>
        <Table
          rows={data.referrals}
          empty="No families have joined through this daycare yet."
          rowKey={(r) => r.familyId}
          columns={[
            { header: 'Family', cell: (r) => <Link to={`/families/${r.familyId}`}>{`Family ${r.familyId.slice(0, 8)}`}</Link> },
            { header: 'Progress', cell: (r) => (r.status === 'ineligible' ? '—' : referralProgress(r, data.settings)) },
            { header: 'Status', cell: (r) => referralStatus(r.status) },
            { header: 'Commission', cell: (r) => (r.amountCents === null ? '—' : money(r.amountCents)), align: 'right' },
          ]}
        />
      </section>
      <section className="section">
        <h2>Commission waiting for a statement</h2>
        <p>Waiting to go on a statement: {money(waiting)}</p>
        <Table
          rows={data.unassigned}
          empty="Nothing is waiting."
          rowKey={(l) => l.id}
          columns={[
            { header: 'When', cell: (l) => shortDate(l.createdAt) },
            { header: 'Family', cell: (l) => (l.familyId ? <Link to={`/families/${l.familyId}`}>{`Family ${l.familyId.slice(0, 8)}`}</Link> : '—') },
            { header: 'What', cell: (l) => ledgerKind(l.kind) },
            { header: 'Amount', cell: (l) => money(l.amountCents), align: 'right' },
          ]}
        />
        {owner ? (
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={data.unassigned.length === 0}
              onClick={() =>
                ask({
                  title: 'Create a statement',
                  description: `Every line waiting now (${money(waiting)}) goes onto one statement.`,
                  run: async (v) => {
                    await api(`/owner-api/owner/daycares/${orgId}/statements`, { method: 'POST', body: { reason: v.reason } });
                  },
                  success: 'Statement created.',
                })
              }
            >
              Create statement
            </button>
          </div>
        ) : null}
      </section>
      <section className="section">
        <h2>Statements</h2>
        <Table
          rows={data.statements}
          empty="No statements yet."
          rowKey={(s) => s.id}
          columns={[
            { header: 'Month', cell: (s) => monthLabel(s.periodMonth) },
            { header: 'Total', cell: (s) => money(s.totalCents), align: 'right' },
            { header: 'Status', cell: (s) => statementStatus(s.status) },
            { header: 'Paid on', cell: (s) => (s.paidAt ? shortDate(s.paidAt) : '—') },
            { header: 'Reference', cell: (s) => s.paidReference ?? (s.status === 'open' && owner ? <MarkPaid s={s} ask={ask} refresh={refresh} /> : '—') },
          ]}
        />
        <TaxNote />
      </section>
    </>
  );
}
