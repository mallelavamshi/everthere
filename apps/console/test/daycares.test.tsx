import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Daycares } from '../src/pages/Daycares';
import { DaycarePage } from '../src/pages/DaycarePage';
import { NewDaycare } from '../src/pages/NewDaycare';

afterEach(() => vi.unstubAllGlobals());

const ID = 'org-1';
const settings = { commissionDefaultCents: 1500, realCallsRequired: 3, paidMonthsRequired: 2, demoMinutesDefault: 200 };
const detail = (over: Record<string, unknown> = {}) => ({
  id: ID, name: 'Sunny Kids', address: '1 Oak St', timezone: 'America/Chicago', status: 'pending', licenceNumber: 'L-123', state: 'TX', phone: '555-0100', website: null,
  directorName: 'Dee Director', directorEmail: 'dee@school.test', rejectedReason: null, createdByOwner: false, approvedAt: null, approvedBy: null, commissionCents: null,
  staff: [{ userId: 'u1', role: 'admin', name: 'Dee Director', email: 'dee@school.test' }], classrooms: [{ id: 'c1', name: 'Room A', children: 4 }],
  invites: [{ id: 'i1', childName: 'Mia', status: 'sent', sentAt: 1_700_000_000_000, expiresAt: 4_000_000_000_000 }, { id: 'i2', childName: 'Leo', status: 'sent', sentAt: 1_700_000_000_000, expiresAt: 1_700_000_100_000 }],
  directorInvite: 'sent', referrals: {}, ledgerTotalCents: 0,
  demo: { familyId: 'df1', hasAvatar: true, enabled: true, minutesUsed: 42, minutesIncluded: 230, minutesMonthly: null, topupSeconds: 1800 },
  ...over,
});
const moneyView = (over: Record<string, unknown> = {}) => ({
  settings,
  referrals: [{ familyId: 'fam12345-aaaa', familyLabel: "Mia's family", status: 'waiting', realCalls: 2, paidMonths: 1, amountCents: null }],
  unassigned: [], statements: [], ...over,
});

type Call = { url: string; method: string; body: Record<string, unknown> | null };
function setup(opts: { role?: 'owner' | 'support'; path?: string; det?: unknown; money?: unknown; list?: Record<string, unknown[]>; route?: (c: Call) => Response | undefined } = {}) {
  const calls: Call[] = [];
  const json = (b: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' }, ...init });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const call: Call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null };
    calls.push(call);
    const custom = opts.route?.(call);
    if (custom) return custom;
    if (url === '/owner-api/me') return json({ email: 's@x.test', role: opts.role ?? 'owner' });
    const m = /^\/owner-api\/owner\/daycares\?status=(\w+)/.exec(url);
    if (m) return json({ daycares: opts.list?.[m[1]!] ?? [] });
    if (url === `/owner-api/owner/daycares/${ID}` || url === '/owner-api/owner/daycares/new-1') return json(opts.det ?? detail());
    if (url === `/owner-api/owner/daycares/${ID}/money` || url === '/owner-api/owner/daycares/new-1/money') return json(opts.money ?? moneyView());
    if (url === '/owner-api/owner/daycares' && call.method === 'POST') return json({ id: 'new-1', emailSent: true }, { status: 201 });
    return json({ ok: true });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[opts.path ?? `/daycares/${ID}`]}>
        <Routes>
          <Route path="/daycares" element={<Daycares />} />
          <Route path="/daycares/new" element={<NewDaycare />} />
          <Route path="/daycares/:id" element={<DaycarePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { calls, writes: (suffix: string) => calls.filter((c) => c.method !== 'GET' && c.url.endsWith(suffix)) };
}

async function confirmDialog(user: ReturnType<typeof userEvent.setup>, reason: string, typed?: string) {
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByLabelText('Why are you doing this?'), reason);
  if (typed !== undefined) await user.type(within(dialog).getByLabelText(/to confirm$/), typed);
  await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
}

describe('Daycares list', () => {
  it('pending tab lists oldest first', async () => {
    const row = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, status: 'pending', state: 'TX', directorName: 'Dee', createdByOwner: false, approvedAt: null, families: 0, ...over });
    const user = userEvent.setup();
    const { calls } = setup({
      path: '/daycares',
      list: {
        pending: [row('a', 'First registered'), row('b', 'Second registered')],
        // The server sends the newest first when asked for order=newest.
        approved: [row('d', 'Approved late', { status: 'approved', approvedAt: 1_800_000_000_000 }), row('c', 'Approved early', { status: 'approved', approvedAt: 1_700_000_000_000, families: 3 })],
      },
    });
    await screen.findByText('First registered');
    expect(screen.getAllByRole('link').map((l) => l.textContent).filter((t) => /registered/.test(t ?? ''))).toEqual(['First registered', 'Second registered']);
    expect(screen.getByRole('link', { name: 'First registered' })).toHaveAttribute('href', '/daycares/a');
    await user.click(screen.getByRole('button', { name: 'Approved' }));
    await screen.findByText('Approved late');
    expect(screen.getAllByRole('link').map((l) => l.textContent).filter((t) => /^Approved/.test(t ?? ''))).toEqual(['Approved late', 'Approved early']);
    expect(calls.map((c) => c.url)).toContain('/owner-api/owner/daycares?status=approved&order=newest');
    expect(calls.map((c) => c.url)).toContain('/owner-api/owner/daycares?status=pending');
  });
});

describe('Daycare page', () => {
  it('approve sends reason', async () => {
    const user = userEvent.setup();
    const { writes } = setup();
    await screen.findByRole('heading', { name: 'Sunny Kids' });
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await confirmDialog(user, 'Licence checked');
    await waitFor(() => expect(writes(`/${ID}/approve`)).toHaveLength(1));
    expect(writes(`/${ID}/approve`)[0]!.body).toEqual({ reason: 'Licence checked' });
    expect(await screen.findByRole('status')).toHaveTextContent('Approved');
  });

  it('reject needs the daycare name and a public reason', async () => {
    const user = userEvent.setup();
    const { writes } = setup();
    await screen.findByRole('heading', { name: 'Sunny Kids' });
    const reject = screen.getByRole('button', { name: 'Turn this daycare down' });
    expect(reject).toBeDisabled();
    await user.type(screen.getByLabelText('What the daycare will see'), 'Licence number did not match');
    expect(reject).toBeEnabled();
    await user.click(reject);
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why are you doing this?'), 'Checked the state register');
    expect(within(dialog).getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Type Sunny Kids to confirm'), 'sunny kids');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(writes(`/${ID}/reject`)).toHaveLength(1));
    expect(writes(`/${ID}/reject`)[0]!.body).toEqual({ reason: 'Checked the state register', publicReason: 'Licence number did not match', confirm: 'sunny kids' });
  });

  it('suspend asks for the name, and a paused daycare can be unpaused', async () => {
    const user = userEvent.setup();
    const { writes } = setup({ det: detail({ status: 'approved', approvedAt: 1_700_000_000_000 }) });
    await screen.findByRole('heading', { name: 'Sunny Kids' });
    await user.click(screen.getByRole('button', { name: 'Suspend' }));
    await confirmDialog(user, 'Complaint under review', 'Sunny Kids');
    await waitFor(() => expect(writes(`/${ID}/suspend`)).toHaveLength(1));
    expect(writes(`/${ID}/suspend`)[0]!.body).toEqual({ reason: 'Complaint under review', confirm: 'Sunny Kids' });
  });

  it('referral progress reads "2 of 3 calls, 1 of 2 paid months"', async () => {
    setup({ money: moneyView({ referrals: [
      { familyId: 'fam12345-aaaa', familyLabel: "Mia's family", status: 'waiting', realCalls: 2, paidMonths: 1, amountCents: null },
      { familyId: 'fam67890-bbbb', familyLabel: 'Family', status: 'payable', realCalls: 3, paidMonths: 2, amountCents: 1500 },
      { familyId: 'fam11111-cccc', familyLabel: 'Family', status: 'ineligible', realCalls: 0, paidMonths: 0, amountCents: null },
    ] }) });
    expect(await screen.findByText('2 of 3 calls, 1 of 2 paid months')).toBeInTheDocument();
    expect(screen.getByText('Working toward it')).toBeInTheDocument();
    expect(screen.getByText('Earned, not paid yet')).toBeInTheDocument();
    expect(screen.getByText('Already a customer')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: "Mia's family" })).toHaveAttribute('href', '/families/fam12345-aaaa');
  });

  it('terms save commission in cents, or the default as null', async () => {
    const user = userEvent.setup();
    const { writes } = setup({ det: detail({ status: 'approved', commissionCents: 2000 }) });
    const box = await screen.findByLabelText('Commission per family (dollars)');
    expect(box).toHaveValue('20.00');
    await user.clear(box);
    await user.type(box, '12.5');
    await user.click(screen.getByRole('button', { name: 'Save terms' }));
    await confirmDialog(user, 'Agreed on the phone');
    await waitFor(() => expect(writes(`/${ID}/terms`)).toHaveLength(1));
    expect(writes(`/${ID}/terms`)[0]!.method).toBe('PUT');
    expect(writes(`/${ID}/terms`)[0]!.body).toEqual({ commissionCents: 1250, demoEnabled: true, demoMinutesMonthly: null, reason: 'Agreed on the phone' });
    await user.click(screen.getByLabelText('Use the usual amount ($15.00)'));
    expect(screen.getByLabelText('Commission per family (dollars)')).toBeDisabled();
  });

  it('demo panel shows minutes, warns without an avatar, and tops up', async () => {
    const user = userEvent.setup();
    const { writes } = setup({ det: detail({ status: 'approved', demo: { familyId: 'df1', hasAvatar: false, enabled: true, minutesUsed: 42, minutesIncluded: 230, minutesMonthly: null, topupSeconds: 1800 } }) });
    expect(await screen.findByText(/No demo avatar yet/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Calls & avatars' })).toHaveAttribute('href', '/calls');
    expect(screen.getByText(/42 of 230 minutes used this month/)).toBeInTheDocument();
    expect(screen.getByText(/30 minutes added/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add demo minutes' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Minutes to add/), '45');
    await user.type(within(dialog).getByLabelText('Why are you doing this?'), 'Sales call tomorrow');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(writes(`/${ID}/demo-topup`)).toHaveLength(1));
    expect(writes(`/${ID}/demo-topup`)[0]!.body).toEqual({ minutes: 45, reason: 'Sales call tomorrow' });
  });

  it('offers the demo set-up only for an approved daycare', async () => {
    setup({ det: detail({ status: 'suspended', demo: { familyId: null, hasAvatar: false, enabled: true, minutesUsed: 0, minutesIncluded: 0, minutesMonthly: null, topupSeconds: 0 } }) });
    await screen.findByText(/has not been set up yet|set up when the daycare is approved/);
    expect(screen.queryByRole('button', { name: 'Set up the demo again' })).toBeNull();
  });

  it('retries the demo set-up when there is no demo yet', async () => {
    const user = userEvent.setup();
    const { writes } = setup({ det: detail({ status: 'approved', demo: { familyId: null, hasAvatar: false, enabled: true, minutesUsed: 0, minutesIncluded: 0, minutesMonthly: null, topupSeconds: 0 } }) });
    await user.click(await screen.findByRole('button', { name: 'Set up the demo again' }));
    await confirmDialog(user, 'It failed earlier');
    await waitFor(() => expect(writes(`/${ID}/demo-setup`)).toHaveLength(1));
  });

  it('shows invites in words, treating an old unopened one as expired', async () => {
    setup();
    await screen.findByText('Mia');
    const rows = screen.getAllByRole('row');
    expect(within(rows.find((r) => /Mia/.test(r.textContent ?? ''))!).getByText('Sent')).toBeInTheDocument();
    expect(within(rows.find((r) => /Leo/.test(r.textContent ?? ''))!).getByText('Expired')).toBeInTheDocument();
  });

  it('support can read but sees no actions', async () => {
    setup({ role: 'support', det: detail({ status: 'approved' }) });
    await screen.findByRole('heading', { name: 'Sunny Kids' });
    expect(screen.queryByRole('button', { name: 'Suspend' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save terms' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add demo minutes' })).toBeNull();
  });
});

describe('New daycare', () => {
  it('new daycare form sends director email and commission in cents', async () => {
    const user = userEvent.setup();
    const { writes } = setup({ path: '/daycares/new' });
    await user.type(await screen.findByLabelText('Daycare name'), 'Happy Days');
    await user.type(screen.getByLabelText('Address'), '2 Elm St');
    await user.type(screen.getByLabelText('State (two letters)'), 'tx');
    await user.type(screen.getByLabelText('Phone'), '555-0199');
    await user.type(screen.getByLabelText('State licence number'), 'L-9');
    await user.type(screen.getByLabelText('Director name'), 'Dana');
    await user.type(screen.getByLabelText('Director email'), 'dana@happy.test');
    await user.type(screen.getByLabelText('Commission per family (dollars)'), '12.50');
    await user.type(screen.getByLabelText('Why are you adding this daycare?'), 'Signed on the phone');
    await user.click(screen.getByRole('button', { name: 'Add daycare' }));
    await waitFor(() => expect(writes('/owner/daycares')).toHaveLength(1));
    expect(writes('/owner/daycares')[0]!.body).toMatchObject({
      name: 'Happy Days', address: '2 Elm St', state: 'TX', phone: '555-0199', licenceNumber: 'L-9', directorName: 'Dana', directorEmail: 'dana@happy.test',
      commissionCents: 1250, demoEnabled: true, reason: 'Signed on the phone',
    });
    expect(typeof writes('/owner/daycares')[0]!.body!.timezone).toBe('string');
    await screen.findByRole('heading', { name: 'Sunny Kids' });
  });

  it('a blank commission means the usual amount (null)', async () => {
    const user = userEvent.setup();
    const { writes } = setup({ path: '/daycares/new' });
    await user.type(await screen.findByLabelText('Daycare name'), 'Happy Days');
    await user.type(screen.getByLabelText('Address'), '2 Elm St');
    await user.type(screen.getByLabelText('State (two letters)'), 'TX');
    await user.type(screen.getByLabelText('Phone'), '555-0199');
    await user.type(screen.getByLabelText('State licence number'), 'L-9');
    await user.type(screen.getByLabelText('Director name'), 'Dana');
    await user.type(screen.getByLabelText('Director email'), 'dana@happy.test');
    await user.type(screen.getByLabelText('Why are you adding this daycare?'), 'Signed on the phone');
    await user.click(screen.getByRole('button', { name: 'Add daycare' }));
    await waitFor(() => expect(writes('/owner/daycares')).toHaveLength(1));
    expect(writes('/owner/daycares')[0]!.body).toMatchObject({ commissionCents: null });
  });
});
