import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { OwnerDaycareMoney } from '@everthere/shared';
import { ApiError, api } from '../api';
import { Table } from '../ui/Table';
import { money, shortDate } from '../ui/format';
import type { useConfirmedAction } from '../ui/useConfirmedAction';
import { ledgerKind, monthLabel, referralProgress, referralStatus, statementStatus } from '../ui/words';

type Ask = ReturnType<typeof useConfirmedAction>['ask'];

export type DaycareMoneyView = OwnerDaycareMoney;
export type MoneySettings = OwnerDaycareMoney['settings'];

const TOTAL_CHANGED = 'The total changed. Reload and confirm the new total.';

/** The dollars the server expects typed back: signed, two decimals ("15.00", "-15.00"). */
const typedTotal = (cents: number): string => (cents / 100).toFixed(2);

function MarkPaid({ s, ask }: { s: DaycareMoneyView['statements'][number]; ask: Ask }) {
  const [ref, setRef] = useState('');
  const label = `Payment reference for ${monthLabel(s.periodMonth)}`;
  const nothingToPay = s.totalCents <= 0;
  return (
    <div className="setting-edit">
      <label htmlFor={`ref-${s.id}`} className="visually-hidden">{label}</label>
      <input id={`ref-${s.id}`} maxLength={100} placeholder="e.g. PayPal 2026-01-05" value={ref} onChange={(e) => setRef(e.target.value)} autoComplete="off" />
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
                // The total moved while the dialog was open: close it, say so on the page, and show the new total.
                if (e instanceof ApiError && e.message === TOTAL_CHANGED) return e.message;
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

export function DaycareMoney({ orgId, data, owner, ask }: { orgId: string; data: DaycareMoneyView; owner: boolean; ask: Ask }) {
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
            { header: 'Family', cell: (r) => <Link to={`/families/${r.familyId}`}>{r.familyLabel}</Link> },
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
            { header: 'Family', cell: (l) => (l.familyId ? <Link to={`/families/${l.familyId}`}>{l.familyLabel}</Link> : '—') },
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
                    const made = await api<{ totalCents: number }>(`/owner-api/owner/daycares/${orgId}/statements`, { method: 'POST', body: { reason: v.reason } });
                    return `Statement created for ${money(made.totalCents)}.`;
                  },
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
            { header: 'Reference', cell: (s) => s.paidReference ?? (s.status === 'open' && owner ? (s.totalCents < 0 ? 'A credit: nothing to pay' : <MarkPaid s={s} ask={ask} />) : '—') },
            {
              header: 'What is on it',
              cell: (s) => (
                <details>
                  <summary>{s.lines.length === 1 ? '1 line' : `${s.lines.length} lines`}</summary>
                  <ul className="plain-list">
                    {s.lines.map((l) => (
                      <li key={l.id}>{l.familyLabel}: {ledgerKind(l.kind)}, {money(l.amountCents)}</li>
                    ))}
                  </ul>
                </details>
              ),
            },
          ]}
        />
        <TaxNote />
      </section>
    </>
  );
}
