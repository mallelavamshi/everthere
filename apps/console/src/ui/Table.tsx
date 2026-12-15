import type { ReactNode } from 'react';

export type Column<T> = { header: string; cell: (row: T) => ReactNode; align?: 'left' | 'right' };

export function Table<T>({ columns, rows, empty = 'Nothing to show.', rowKey }: {
  columns: Column<T>[];
  rows: T[];
  empty?: string;
  rowKey?: (row: T, i: number) => string | number;
}) {
  if (rows.length === 0) return <p className="empty">{empty}</p>;
  return (
    <table className="table">
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c.header} style={{ textAlign: c.align ?? 'left' }}>{c.header}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={rowKey ? rowKey(r, i) : i}>
            {columns.map((c) => (
              <td key={c.header} style={{ textAlign: c.align ?? 'left' }}>{c.cell(r)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
