import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Families } from '../src/pages/Families';
import { FamilyPage } from '../src/pages/FamilyPage';

afterEach(() => vi.unstubAllGlobals());

const FID = 'fam12345-aaaa-bbbb';
const usage = { status: 'active', includedSeconds: 12000, packSeconds: 600, usedSeconds: 3000, windowStart: 0, windowEnd: 1, renewsAt: 1, comp: false };
const family = (over: Record<string, unknown> = {}) => ({
  id: FID, createdAt: 1_700_000_000_000, suspendedAt: null, callsPausedAt: null, dailyMinutesCap: null,
  parents: [{ id: 'u1', name: 'Mum', email: 'mum@test.local', suspendedAt: null }],
  nannies: [{ id: 'n1', name: 'Nan', username: 'nan_1', suspendedAt: null, lastCallAt: null }],
  daycares: [], children: [{ id: 'c1', name: 'Kid', rules: { maxCallMin: 10, callsPerDay: null, quietStart: null, quietEnd: null, notifyOnStart: true } }],
  avatars: [{ id: 'a1', userId: 'u1', status: 'ready', kind: 'parent', approvedAt: 1_700_000_000_000, napsterAgentId: 'agent-9', disabledAt: null }],
  plan: { usage, effectiveStatus: 'active' }, recentCalls: [], flags: [],
  timeline: [{ at: 1, source: 'audit', kind: 'family.suspend', detail: 'old' }, { at: 2, source: 'alert', kind: 'call.started', detail: null }],
  ...over,
});
const billing = { plan: { usage, effectiveStatus: 'active', productId: 'plan_a', periodEnd: 1_800_000_000_000, isTrial: false }, grants: [], packs: [], events: [] };

type Call = { url: string; method: string; body: Record<string, unknown> | null };
function setup(opts: { role?: 'owner' | 'support'; path?: string; fam?: unknown; route?: (c: Call) => Response | undefined } = {}) {
  const calls: Call[] = [];
  const json = (b: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' }, ...init });
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const call: Call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null };
    calls.push(call);
    const custom = opts.route?.(call);
    if (custom) return custom;
    if (url === '/owner-api/me') return json({ email: 's@x.test', role: opts.role ?? 'owner' });
    if (url.startsWith('/owner-api/owner/search')) {
      return json({ families: [{ id: FID, parentEmails: ['mum@test.local'], childNames: ['Kid'] }], people: [{ id: 'u1', name: 'Mum', email: 'mum@test.local', kind: 'parent' }], daycares: [{ id: 'd1', name: 'Sunny Daycare', status: 'approved' }] });
    }
    if (url === `/owner-api/owner/families/${FID}`) return json(opts.fam ?? family());
    if (url === `/owner-api/owner/families/${FID}/billing`) return json(billing);
    return json({ ok: true });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[opts.path ?? `/families/${FID}`]}>
        <Routes>
          <Route path="/families" element={<Families />} />
          <Route path="/families/:id" element={<FamilyPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { calls, post: (suffix: string) => calls.filter((c) => c.method !== 'GET' && c.url.endsWith(suffix)) };
}

async function confirmDialog(user: ReturnType<typeof userEvent.setup>, reason: string, typed?: string) {
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByLabelText('Why are you doing this?'), reason);
  if (typed !== undefined) await user.type(within(dialog).getByLabelText(/to confirm$/), typed);
  await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
}

describe('Families search', () => {
  it('search lists grouped results and links to the family', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ path: '/families' });
    await user.type(screen.getByRole('searchbox'), 'mum');
    const link = await screen.findByRole('link', { name: /mum@test.local/ });
    expect(link).toHaveAttribute('href', `/families/${FID}`);
    expect(screen.getByRole('heading', { name: 'Families', level: 2 })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'People' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Daycares' })).toBeInTheDocument();
    expect(screen.getByText('Sunny Daycare')).toBeInTheDocument();
    expect(calls.filter((c) => c.url.includes('/search')).map((c) => c.url)).toEqual(['/owner-api/owner/search?q=mum']);
  });

  it('waits for 2 characters and for the typing to pause', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ path: '/families?q=m' });
    await user.type(screen.getByRole('searchbox'), 'u');
    await screen.findByRole('link', { name: /mum@test.local/ });
    expect(calls.filter((c) => c.url.includes('/search')).map((c) => c.url)).toEqual(['/owner-api/owner/search?q=mu']);
  });
});

describe('Family page', () => {
  it('suspend sends reason and confirm and refreshes', async () => {
    const user = userEvent.setup();
    const { calls, post } = setup();
    await user.click(await screen.findByRole('button', { name: 'Pause this family' }));
    await confirmDialog(user, 'Fraud report', 'mum@test.local');
    await waitFor(() => expect(post('/suspend')).toHaveLength(1));
    expect(post('/suspend')[0]).toMatchObject({ method: 'POST', url: `/owner-api/owner/families/${FID}/suspend`, body: { reason: 'Fraud report', confirm: 'mum@test.local' } });
    expect(await screen.findByRole('status')).toHaveTextContent('Family paused.');
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.url === `/owner-api/owner/families/${FID}`)).toHaveLength(2));
  });

  it('reset password shows the new password once', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ route: (c) => (c.url.endsWith('/reset-password') ? new Response(JSON.stringify({ password: 'Xk7mPq2RtUvw', signedOut: true }), { status: 200 }) : undefined) });
    await user.click(await screen.findByRole('button', { name: 'Reset password' }));
    await confirmDialog(user, 'Locked out');
    const field = await screen.findByLabelText('New password');
    expect(field).toHaveValue('Xk7mPq2RtUvw');
    expect(field).toHaveAttribute('readonly');
    expect(screen.getByText("Shown once — it won't be shown again.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith('/reset-password'))).toMatchObject({ url: '/owner-api/owner/nannies/n1/reset-password', body: { reason: 'Locked out' } });
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByDisplayValue('Xk7mPq2RtUvw')).toBeNull();
    expect(document.body.textContent).not.toContain('Xk7mPq2RtUvw');
  });

  it('support sees goodwill pack but not suspend or comp', async () => {
    setup({ role: 'support' });
    expect(await screen.findByRole('button', { name: 'Give a free minute pack' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset password' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Sign out of all devices' })).toHaveLength(2);
    for (const name of ['Pause this family', 'Turn calls off', 'Give free days', 'Give free minutes', 'Export data', 'Change daily limit', 'Pause this person', 'Turn this avatar off']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });

  it('owner sees the owner-only actions', async () => {
    setup();
    for (const name of ['Pause this family', 'Turn calls off', 'Give free days', 'Give free minutes', 'Give a free minute pack', 'Export data', 'Change daily limit']) {
      expect(await screen.findByRole('button', { name })).toBeInTheDocument();
    }
  });

  it('export triggers a download', async () => {
    const user = userEvent.setup();
    const create = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
    let name = '';
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { name = this.download; });
    const { post } = setup({ route: (c) => (c.url.endsWith('/export') ? new Response('{"a":1}', { status: 200 }) : undefined) });
    await user.click(await screen.findByRole('button', { name: 'Export data' }));
    await confirmDialog(user, 'Parent asked', 'mum@test.local');
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(post('/export')[0]!.body).toEqual({ reason: 'Parent asked', confirm: 'mum@test.local' });
    expect(post('/export')[0]!.url).not.toContain('@');
    expect(name).toMatch(/^everthere-family-fam12345-\d{4}-\d{2}-\d{2}\.json$/);
    expect(create).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('blob:x');
    click.mockRestore();
  });

  it('calls off needs OFF and daily limit sends minutes', async () => {
    const user = userEvent.setup();
    const { post } = setup();
    await user.click(await screen.findByRole('button', { name: 'Turn calls off' }));
    await confirmDialog(user, 'Investigating', 'OFF');
    await waitFor(() => expect(post('/calls-off')).toHaveLength(1));
    expect(post('/calls-off')[0]!.body).toEqual({ reason: 'Investigating', confirm: 'OFF' });
    await user.click(await screen.findByRole('button', { name: 'Change daily limit' }));
    await user.type(await screen.findByLabelText('Minutes per day'), '45');
    await confirmDialog(user, 'Heavy use');
    await waitFor(() => expect(post('/daily-cap')).toHaveLength(1));
    expect(post('/daily-cap')[0]).toMatchObject({ method: 'PUT', body: { minutes: 45, reason: 'Heavy use' } });
  });

  it('free days confirm with the number of days', async () => {
    const user = userEvent.setup();
    const { post } = setup();
    await user.click(await screen.findByRole('button', { name: 'Give free days' }));
    await user.type(await screen.findByLabelText('Number of days'), '30');
    await confirmDialog(user, 'Goodwill after outage', '30');
    await waitFor(() => expect(post('/comp')).toHaveLength(1));
    expect(post('/comp')[0]!.body).toEqual({ days: 30, reason: 'Goodwill after outage', confirm: '30' });
  });

  it('shows the server message when an action fails', async () => {
    const user = userEvent.setup();
    setup({ route: (c) => (c.url.endsWith('/goodwill-pack') ? new Response(JSON.stringify({ error: { code: 'INVALID', message: 'This family had a goodwill pack in the last 30 days' } }), { status: 400 }) : undefined) });
    await user.click(await screen.findByRole('button', { name: 'Give a free minute pack' }));
    await confirmDialog(user, 'Goodwill again');
    expect(await screen.findByRole('alert')).toHaveTextContent('This family had a goodwill pack in the last 30 days');
  });

  it('lists the timeline newest first', async () => {
    setup();
    const items = await screen.findAllByTestId('timeline-item');
    expect(items[0]).toHaveTextContent('Call started');
    expect(items[1]).toHaveTextContent('Staff: Family suspend');
  });
});
