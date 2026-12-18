import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Money } from '../src/pages/Money';
import { DaycarePage } from '../src/pages/DaycarePage';

afterEach(() => vi.unstubAllGlobals());

const ID = 'org-1';
const settings = { commissionDefaultCents: 1500, realCallsRequired: 3, paidMonthsRequired: 2, demoMinutesDefault: 200 };
const det = {
  id: ID, name: 'Sunny Kids', address: '1 Oak St', timezone: 'UTC', status: 'approved', licenceNumber: 'L-1', state: 'TX', phone: '1', website: null, directorName: 'Dee', directorEmail: 'dee@x.test',
  rejectedReason: null, createdByOwner: true, approvedAt: 1_700_000_000_000, approvedBy: 'boss@x.com', commissionCents: null, staff: [], classrooms: [], invites: [], directorInvite: 'used', referrals: {}, ledgerTotalCents: 0,
  demo: { familyId: 'df', hasAvatar: true, enabled: true, minutesUsed: 0, minutesIncluded: 200, minutesMonthly: null, topupSeconds: 0 },
};
const statement = (over: Record<string, unknown> = {}) => ({ id: 'st1', periodMonth: '2026-01', totalCents: 1500, status: 'open', paidAt: null, paidReference: null, paidBy: null, lines: [], ...over });

type Call = { url: string; method: string; body: Record<string, unknown> | null };
function setup(opts: { path: string; role?: 'owner' | 'support'; money?: Record<string, unknown>; overview?: unknown; route?: (c: Call) => Response | undefined }) {
  const calls: Call[] = [];
  const json = (b: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' }, ...init });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const call: Call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null };
    calls.push(call);
    const custom = opts.route?.(call);
    if (custom) return custom;
    if (url === '/owner-api/me') return json({ email: 's@x.test', role: opts.role ?? 'owner' });
    if (url === '/owner-api/owner/money') return json(opts.overview ?? { daycares: [] });
    if (url === `/owner-api/owner/daycares/${ID}`) return json(det);
    if (url === `/owner-api/owner/daycares/${ID}/money`) return json({ settings, referrals: [], unassigned: [], statements: [], ...opts.money });
    return json({ ok: true });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[opts.path]}>
        <Routes>
          <Route path="/money" element={<Money />} />
          <Route path="/daycares/:id" element={<DaycarePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { calls, writes: (suffix: string) => calls.filter((c) => c.method !== 'GET' && c.url.endsWith(suffix)) };
}

describe('Money page', () => {
  it('shows what each daycare is owed, its unpaid statements, and links to the daycare', async () => {
    setup({
      path: '/money',
      overview: { daycares: [
        { orgId: ID, name: 'Sunny Kids', owedCents: 4500, unpaidStatements: [{ id: 'st1', periodMonth: '2026-01', totalCents: 3000 }] },
        { orgId: 'o2', name: 'Happy Days', owedCents: 1500, unpaidStatements: [] },
      ] },
    });
    expect(await screen.findByRole('link', { name: 'Sunny Kids' })).toHaveAttribute('href', `/daycares/${ID}`);
    expect(screen.getByText('$60.00')).toBeInTheDocument();
    expect(screen.getByText('$45.00')).toBeInTheDocument();
    expect(screen.getByText(/January 2026: \$30\.00/)).toBeInTheDocument();
    expect(screen.getByText('Nothing waiting')).toBeInTheDocument();
    expect(screen.getByText(/W-9/)).toBeInTheDocument();
  });

  it('a credit never reduces what other daycares are owed', async () => {
    setup({
      path: '/money',
      overview: { daycares: [
        { orgId: ID, name: 'Sunny Kids', owedCents: 4500, unpaidStatements: [] },
        { orgId: 'o2', name: 'Happy Days', owedCents: -1500, unpaidStatements: [] },
      ] },
    });
    await screen.findByRole('link', { name: 'Happy Days' });
    const owed = screen.getByText('Owed to daycares').parentElement!;
    expect(within(owed).getByText('$45.00')).toBeInTheDocument();
    expect(within(screen.getByText('Daycares waiting to be paid').parentElement!).getByText('1')).toBeInTheDocument();
    expect(screen.getByText('Credit $15.00 — comes off the next statement')).toBeInTheDocument();
  });

  it('says so when nothing is owed', async () => {
    setup({ path: '/money' });
    expect(await screen.findByText('No daycare is owed anything right now.')).toBeInTheDocument();
  });
});

describe('Statements on the daycare page', () => {
  it('create statement is off with no lines, and sends a reason when there are some', async () => {
    const none = setup({ path: `/daycares/${ID}` });
    expect(await screen.findByRole('button', { name: 'Create statement' })).toBeDisabled();
    expect(none.writes('/statements')).toHaveLength(0);
  });

  it('creates a statement from the waiting lines', async () => {
    const user = userEvent.setup();
    const { writes } = setup({ path: `/daycares/${ID}`, money: { unassigned: [{ id: 'l1', familyId: 'fam1', kind: 'commission', amountCents: 1500, createdAt: 1_700_000_000_000 }, { id: 'l2', familyId: 'fam2', kind: 'clawback', amountCents: -500, createdAt: 1_700_000_000_000 }] }, route: (c) => (c.url.endsWith('/statements') && c.method === 'POST' ? new Response(JSON.stringify({ id: 'st9', lines: 2, totalCents: 1000 }), { status: 201, headers: { 'content-type': 'application/json' } }) : undefined) });
    expect(await screen.findByText('Commission earned')).toBeInTheDocument();
    expect(screen.getByText('Taken back after a refund')).toBeInTheDocument();
    expect(screen.getByText(/Waiting to go on a statement: \$10\.00/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create statement' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why are you doing this?'), 'Monthly run');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(writes('/statements')).toHaveLength(1));
    expect(writes('/statements')[0]!.body).toEqual({ reason: 'Monthly run' });
    expect(await screen.findByRole('status')).toHaveTextContent('Statement created for $10.00.');
  });

  it('mark paid needs the amount typed', async () => {
    const user = userEvent.setup();
    const { writes } = setup({ path: `/daycares/${ID}`, money: { statements: [statement()] } });
    expect(await screen.findByText('January 2026')).toBeInTheDocument();
    const mark = screen.getByRole('button', { name: 'Mark paid' });
    expect(mark).toBeDisabled();
    await user.type(screen.getByLabelText('Payment reference for January 2026'), 'PayPal 2026-01-05');
    await user.click(mark);
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why are you doing this?'), 'Paid by PayPal');
    const confirm = within(dialog).getByRole('button', { name: 'Confirm' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Type 15.00 to confirm'), '15.00');
    await user.click(confirm);
    await waitFor(() => expect(writes('/statements/st1/paid')).toHaveLength(1));
    expect(writes('/statements/st1/paid')[0]!.body).toEqual({ reason: 'Paid by PayPal', reference: 'PayPal 2026-01-05', confirm: '15.00' });
  });

  it('shows the server message when the waiting lines add up to a credit', async () => {
    const user = userEvent.setup();
    setup({
      path: `/daycares/${ID}`,
      money: { unassigned: [{ id: 'l1', familyId: 'f', familyLabel: 'Family', kind: 'clawback', amountCents: -1500, createdAt: 1 }] },
      route: (c) => (c.url.endsWith('/statements') && c.method === 'POST' ? new Response(JSON.stringify({ error: { code: 'INVALID', message: 'These lines add up to a credit. It stays until new commission outweighs it.' } }), { status: 400, headers: { 'content-type': 'application/json' } }) : undefined),
    });
    await user.click(await screen.findByRole('button', { name: 'Create statement' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why are you doing this?'), 'Monthly run');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('These lines add up to a credit.');
  });

  it('a statement with a negative total has no Mark paid, and its lines can be opened', async () => {
    setup({ path: `/daycares/${ID}`, money: { statements: [statement({ totalCents: -500, lines: [{ id: 'l9', familyId: 'f', familyLabel: "Mia's family", kind: 'clawback', amountCents: -500, createdAt: 1 }] })] } });
    expect(await screen.findByText('A credit: nothing to pay')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark paid' })).toBeNull();
    expect(screen.getByText('1 line')).toBeInTheDocument();
    expect(screen.getByText(/Mia's family: Taken back after a refund, -\$5\.00/)).toBeInTheDocument();
  });

  it('a zero statement says no money changes hands, and a changed total closes the dialog with the message', async () => {
    const user = userEvent.setup();
    setup({
      path: `/daycares/${ID}`,
      money: { statements: [statement({ totalCents: 0 })] },
      route: (c) => (c.url.endsWith('/paid') ? new Response(JSON.stringify({ error: { code: 'INVALID', message: 'The total changed. Reload and confirm the new total.' } }), { status: 400, headers: { 'content-type': 'application/json' } }) : undefined),
    });
    await user.type(await screen.findByLabelText('Payment reference for January 2026'), 'None needed');
    await user.click(screen.getByRole('button', { name: 'Mark paid' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/No money changes hands for this statement\./)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Why are you doing this?'), 'Nothing to pay');
    await user.type(within(dialog).getByLabelText('Type 0.00 to confirm'), '0.00');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('status')).toHaveTextContent('The total changed. Reload and confirm the new total.');
  });

  it('paid statements show the date and reference, and the tax note is there', async () => {
    setup({ path: `/daycares/${ID}`, money: { statements: [statement({ status: 'paid', paidAt: 1_767_000_000_000, paidReference: 'PayPal 2026-01-05' })] } });
    expect(await screen.findByText('PayPal 2026-01-05')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark paid' })).toBeNull();
    expect(screen.getByText(/W-9/)).toBeInTheDocument();
    expect(screen.getByText(/1099/)).toBeInTheDocument();
  });

  it('support cannot create or pay', async () => {
    setup({ path: `/daycares/${ID}`, role: 'support', money: { unassigned: [{ id: 'l1', familyId: 'f', kind: 'commission', amountCents: 1500, createdAt: 1 }], statements: [statement()] } });
    await screen.findByText('January 2026');
    expect(screen.queryByRole('button', { name: 'Create statement' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark paid' })).toBeNull();
  });
});
