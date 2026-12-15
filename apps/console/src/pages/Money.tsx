import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { OwnerMoneyRow } from '@everthere/shared';
import { api } from '../api';
import { QueryState } from '../ui/QueryState';
import { Stat } from '../ui/Stat';
import { Table } from '../ui/Table';
import { money } from '../ui/format';
import { monthLabel } from '../ui/words';
import { TaxNote } from './DaycareMoney';

type Row = OwnerMoneyRow;

export function Money() {
  const query = useQuery({ queryKey: ['money'], queryFn: () => api<{ daycares: Row[] }>('/owner-api/owner/money') });
  const rows = query.data?.daycares ?? [];
  // A credit (clawbacks outweighing commission) belongs to its own daycare; it never reduces what other daycares are owed.
  const owing = rows.filter((r) => r.owedCents > 0);
  const total = owing.reduce((sum, r) => sum + r.owedCents, 0);
  return (
    <>
      <h1>Money</h1>
      <p className="muted">What daycares have earned from the families they brought, and what you have not paid yet. Open a daycare to create a statement or mark one paid.</p>
      <QueryState query={query} />
      {query.data ? (
        <>
          <div className="stat-grid">
            <Stat label="Owed to daycares" value={money(total)} />
            <Stat label="Daycares waiting to be paid" value={owing.length} />
          </div>
          {rows.length === 0 ? (
            <p className="empty">No daycare is owed anything right now.</p>
          ) : (
            <Table
              rows={rows}
              rowKey={(r) => r.orgId}
              columns={[
                { header: 'Daycare', cell: (r) => <Link to={`/daycares/${r.orgId}`}>{r.name}</Link> },
                { header: 'Owed', cell: (r) => (r.owedCents < 0 ? `Credit ${money(-r.owedCents)} — comes off the next statement` : money(r.owedCents)), align: 'right' },
                {
                  header: 'Statements not paid yet',
                  cell: (r) =>
                    r.unpaidStatements.length === 0 ? (
                      'Nothing waiting'
                    ) : (
                      <ul className="plain-list">
                        {r.unpaidStatements.map((s) => (
                          <li key={s.id}>{monthLabel(s.periodMonth)}: {money(s.totalCents)}</li>
                        ))}
                      </ul>
                    ),
                },
              ]}
            />
          )}
          <TaxNote />
        </>
      ) : null}
    </>
  );
}
