import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Families } from '../src/pages/Families';
import { FamilyPage } from '../src/pages/FamilyPage';

afterEach(() => vi.unstubAllGlobals());

const FID = 'fam12345-aaaa-bbbb';
const usage = { status: 'active', includedSeconds: 12000, packSeconds: 600, usedSeconds: 3000, windowStart: 0, windowEnd: 1, renewsAt: 1, comp: false };
const family = (over: Record<string, unknown> = {}) => ({
  id: FID, createdAt: 1_700_000_000_000, suspendedAt: null, callsPausedAt: null, dailyMinutesCap: null,
  parents: [{ id: 'u1', name: 'Mum', email: 'mum@test.local', suspendedAt: null }],
  nannies: [{ id: 'n1', name: 'Nan', username: 'nan_1', suspendedAt: null, lastCallAt: null, lastSignInAt: null }],
  daycares: [], children: [{ id: 'c1', name: 'Kid', age: 4, rules: { maxCallMin: 10, callsPerDay: null, quietStart: null, quietEnd: null, notifyOnStart: true } }],
  avatars: [{ id: 'a1', userId: 'u1', status: 'approved', kind: 'photo_stock', approvedAt: 1_700_000_000_000, napsterAgentId: 'agent-9', disabledAt: null, demoEligible: true }],
  plan: { usage, effectiveStatus: 'active' },
  recentCalls: [{ id: 's1', childId: 'c1', caregiverUserId: 'n1', kind: 'child', status: 'closed', startedAt: 1_700_000_000_000, endedAt: 1_700_000_300_000, durationS: 300, endedReason: 'cap' }, { id: 's2', childId: 'c1', caregiverUserId: 'ghost', kind: 'child', status: 'ended', startedAt: 1_699_000_000_000, endedAt: null, durationS: null, endedReason: null }],
  flags: [{ id: 'fl1', sessionId: 's1', category: 'scared_of_person', severity: 'high', createdAt: 1_700_000_100_000, acknowledgedAt: null }],
  timeline: [{ at: 1, source: 'audit', kind: 'family.suspend', detail: 'old' }, { at: 2, source: 'alert', kind: 'minutes', detail: null }, { at: 3, source: 'alert', kind: 'plan', detail: null }],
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
    if (url.startsWith('/owner-api/owner/calls')) return json({ items: [{ id: 's1', startedAt: 1, durationS: 300, costUsd: 0.4567, kind: 'child', endedReason: 'cap', hasSummary: true, flagCount: 1, familyId: FID, orgId: null, avatarId: 'a1' }, { id: 's2', startedAt: 1, durationS: null, costUsd: null, kind: 'child', endedReason: null, hasSummary: false, flagCount: 0, familyId: FID, orgId: null, avatarId: 'a1' }], nextCursor: null, totals: { calls: 2, minutes: 5, costUsd: 0.46 } });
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

describe('Families search history', () => {
  it('follows the address when the query changes from outside', async () => {
    const user = userEvent.setup();
    function Jump() {
      const nav = useNavigate();
      return <button type="button" onClick={() => nav('/families?q=nina')}>jump</button>;
    }
    const f = vi.fn(async () => new Response(JSON.stringify({ families: [], people: [], daycares: [] }), { status: 200 }));
    vi.stubGlobal('fetch', f);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/families?q=mum']}><Jump /><Families /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('searchbox')).toHaveValue('mum');
    await user.click(screen.getByRole('button', { name: 'jump' }));
    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveValue('nina'));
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
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:x'), { timeout: 2000 });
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

  it('shows who started each call, its cost and whether there is a summary', async () => {
    setup();
    const row1 = (await screen.findByText('Reached the time limit')).closest('tr')!;
    expect(row1).toHaveTextContent('Nan');
    expect(row1).toHaveTextContent('Child call');
    expect(row1).toHaveTextContent('Reached the time limit');
    expect(await within(row1).findByText('$0.46')).toBeInTheDocument();
    expect(within(row1).getByText('Yes')).toBeInTheDocument();
    const row2 = screen.getByText('Unknown').closest('tr')!;
    expect(within(row2).getByText('No')).toBeInTheDocument();
    expect(screen.queryByText('closed')).toBeNull();
    expect(screen.getByText('Scared of someone')).toBeInTheDocument();
  });

  it('shows age and last sign-in in plain words', async () => {
    setup();
    expect(await screen.findByText('Never signed in')).toBeInTheDocument();
    expect(screen.getByText('Photo with a stock voice')).toBeInTheDocument();
    expect(screen.getAllByText('Approved').length).toBeGreaterThan(0);
    const kid = screen.getByText('Kid', { selector: 'td' }).closest('tr')!;
    expect(within(kid).getByText('4')).toBeInTheDocument();
  });

  it('unpause family and calls on send the reason only', async () => {
    const user = userEvent.setup();
    const { post } = setup({ fam: family({ suspendedAt: 5, callsPausedAt: 6 }) });
    await user.click(await screen.findByRole('button', { name: 'Turn this family back on' }));
    await confirmDialog(user, 'Resolved it');
    await waitFor(() => expect(post('/unsuspend')).toHaveLength(1));
    expect(post('/unsuspend')[0]!.body).toEqual({ reason: 'Resolved it' });
    await user.click(await screen.findByRole('button', { name: 'Turn calls on' }));
    await confirmDialog(user, 'All clear');
    await waitFor(() => expect(post('/calls-on')).toHaveLength(1));
    expect(post('/calls-on')[0]!.body).toEqual({ reason: 'All clear' });
  });

  it('pausing a parent confirms with their email and a nanny with their username', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    const buttons = await screen.findAllByRole('button', { name: 'Pause this person' });
    await user.click(buttons[0]!);
    await confirmDialog(user, 'Abuse reported', 'mum@test.local');
    await waitFor(() => expect(calls.some((c) => c.url === '/owner-api/owner/users/u1/suspend')).toBe(true));
    await user.click((await screen.findAllByRole('button', { name: 'Pause this person' }))[1]!);
    await confirmDialog(user, 'Shared password', 'nan_1');
    await waitFor(() => expect(calls.find((c) => c.url === '/owner-api/owner/users/n1/suspend')?.body).toEqual({ reason: 'Shared password', confirm: 'nan_1' }));
  });

  it('a paused person can be turned back on', async () => {
    const user = userEvent.setup();
    const fam = family({ parents: [{ id: 'u1', name: 'Mum', email: 'mum@test.local', suspendedAt: 5 }] });
    const { calls } = setup({ fam });
    await user.click(await screen.findByRole('button', { name: 'Turn back on' }));
    await confirmDialog(user, 'Mistake');
    await waitFor(() => expect(calls.find((c) => c.url === '/owner-api/owner/users/u1/unsuspend')?.body).toEqual({ reason: 'Mistake' }));
  });

  it('turning an avatar off needs OFF and it can be turned back on', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await user.click(await screen.findByRole('button', { name: 'Turn this avatar off' }));
    await confirmDialog(user, 'Wrong face', 'OFF');
    await waitFor(() => expect(calls.find((c) => c.url === '/owner-api/owner/avatars/a1/disable')?.body).toEqual({ reason: 'Wrong face', confirm: 'OFF' }));
  });

  it('a switched-off avatar can be turned back on', async () => {
    const user = userEvent.setup();
    const fam = family({ avatars: [{ id: 'a1', userId: 'u1', status: 'approved', kind: 'video', approvedAt: 1, napsterAgentId: null, disabledAt: 9 }] });
    const { calls } = setup({ fam });
    await user.click(await screen.findByRole('button', { name: 'Turn this avatar back on' }));
    await confirmDialog(user, 'Checked it');
    await waitFor(() => expect(calls.find((c) => c.url === '/owner-api/owner/avatars/a1/enable')?.body).toEqual({ reason: 'Checked it' }));
  });

  it('gives free minutes and takes back a grant', async () => {
    const user = userEvent.setup();
    const grant = { id: 'g1', startsAt: 1, endsAt: 2, reason: 'Outage', createdBy: 'boss@x.com', createdAt: 1, revokedAt: null, active: true };
    const { post, calls } = setup({ route: (c) => (c.url.endsWith('/billing') ? new Response(JSON.stringify({ ...billing, grants: [grant] }), { status: 200 }) : undefined) });
    await user.click(await screen.findByRole('button', { name: 'Give free minutes' }));
    await user.type(await screen.findByLabelText('Number of minutes'), '90');
    await confirmDialog(user, 'Make-good');
    await waitFor(() => expect(post('/grant-minutes')).toHaveLength(1));
    expect(post('/grant-minutes')[0]!.body).toEqual({ reason: 'Make-good', minutes: 90 });
    await user.click(await screen.findByRole('button', { name: 'Take back' }));
    await confirmDialog(user, 'Given by mistake');
    await waitFor(() => expect(calls.find((c) => c.url === '/owner-api/owner/grants/g1/revoke')?.body).toEqual({ reason: 'Given by mistake' }));
  });

  it('keeps the one-time password out of storage and the address', async () => {
    const user = userEvent.setup();
    const set = vi.spyOn(Storage.prototype, 'setItem');
    setup({ route: (c) => (c.url.endsWith('/reset-password') ? new Response(JSON.stringify({ password: 'Xk7mPq2RtUvw', signedOut: true }), { status: 200 }) : undefined) });
    await user.click(await screen.findByRole('button', { name: 'Reset password' }));
    await confirmDialog(user, 'Locked out');
    await screen.findByLabelText('New password');
    expect(set).not.toHaveBeenCalled();
    expect(JSON.stringify(Object.entries(localStorage))).not.toContain('Xk7mPq2RtUvw');
    expect(window.location.href).not.toContain('Xk7mPq2RtUvw');
    set.mockRestore();
  });

  it('lists the timeline newest first', async () => {
    setup();
    const items = await screen.findAllByTestId('timeline-item');
    expect(items[0]).toHaveTextContent('Plan needed');
    expect(items[1]).toHaveTextContent('Out of minutes');
    expect(items[2]).toHaveTextContent('Staff: Family paused');
  });

  it('owners can add an approved avatar to the demo library; support cannot', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await user.click(await screen.findByRole('button', { name: 'Use as a demo avatar' }));
    await confirmDialog(user, 'Good for demos');
    expect(await screen.findByText('Added to the demo library.')).toBeInTheDocument();
    expect(calls.find((c) => c.url === '/owner-api/owner/demo-avatars')?.body).toEqual({ avatarId: 'a1', reason: 'Good for demos' });
  });

  it("a family's own avatar (not made by staff) has no demo avatar button", async () => {
    setup({ fam: family({ avatars: [{ id: 'a1', userId: 'u1', status: 'approved', kind: 'photo_stock', approvedAt: 1, napsterAgentId: 'agent-9', disabledAt: null, demoEligible: false }] }) });
    await screen.findByText('Avatars');
    expect(await screen.findByRole('link', { name: 'See calls' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use as a demo avatar' })).not.toBeInTheDocument();
  });

  it('support does not see the demo avatar button', async () => {
    setup({ role: 'support' });
    await screen.findByText('Avatars');
    expect(screen.queryByRole('button', { name: 'Use as a demo avatar' })).not.toBeInTheDocument();
  });

  it('names the family by its first child, with the short id beside it', async () => {
    setup();
    expect(await screen.findByRole('heading', { level: 1, name: `Kid's family ${FID.slice(0, 8)}` })).toBeInTheDocument();
  });

  it('never puts an email in the calls link', async () => {
    setup({ fam: family({ children: [] , parents: [{ id: 'u1', name: '', email: 'mum@test.local', suspendedAt: null }] }) });
    const link = await screen.findByRole('link', { name: 'See this family’s calls' });
    expect(link.getAttribute('href')).not.toContain('mum');
    expect(link).toHaveAttribute('href', `/calls?tab=history&family=${FID}&familyName=${encodeURIComponent(`Family ${FID.slice(0, 8)}`)}`);
  });

  it('links to the family’s calls and each avatar’s calls with readable names', async () => {
    setup();
    expect(await screen.findByRole('link', { name: 'See this family’s calls' })).toHaveAttribute('href', `/calls?tab=history&family=${FID}&familyName=${encodeURIComponent("Kid's family")}`);
    expect(screen.getByRole('link', { name: 'See calls' })).toHaveAttribute('href', `/calls?tab=history&avatar=a1&avatarName=${encodeURIComponent('Photo with a stock voice (Mum)')}`);
  });
});
