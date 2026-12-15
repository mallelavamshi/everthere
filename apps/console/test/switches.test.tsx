import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Switches } from '../src/pages/Switches';
import { Staff } from '../src/pages/Staff';

afterEach(() => vi.unstubAllGlobals());

type Call = { url: string; method: string; body: Record<string, unknown> | null };
const switches = {
  settings: {
    calls_paused: false,
    banner: null,
    family_daily_minutes_cap: null,
    daycare_commission_default_cents: 1500,
    daycare_real_call_min_seconds: 60,
    daycare_real_calls_required: 3,
    daycare_paid_months_required: 2,
    daycare_demo_minutes_monthly: 200,
  },
  creditGuard: { capUsd: 100, spentUsd: 42.5, period: 'monthly', warn: false, warnShare: 0.8 },
  history: [{ month: '2026-11', spentUsd: 61.2, capUsd: 100 }],
};
const staff = { staff: [{ email: 'me@x.test', role: 'owner', addedBy: 'boot', addedAt: 1_700_000_000_000 }, { email: 'sam@x.test', role: 'support', addedBy: 'me@x.test', addedAt: 1_700_000_000_000 }] };

function setup(ui: React.ReactNode, over: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null });
    if (url === '/owner-api/me') return json({ email: 'me@x.test', role: 'owner' });
    if (url === '/owner-api/owner/switches') return json({ ...switches, ...over });
    if (url === '/owner-api/owner/staff' && (init?.method ?? 'GET') === 'GET') return json(staff);
    return json({ ok: true });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
  return { calls };
}

async function reasonAndConfirm(user: ReturnType<typeof userEvent.setup>, reason: string, typed?: string) {
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByLabelText('Why are you doing this?'), reason);
  if (typed !== undefined) await user.type(within(dialog).getByLabelText(/^Type .* to confirm$/), typed);
  await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
}

describe('Switches', () => {
  it('pausing calls needs PAUSE', async () => {
    const user = userEvent.setup();
    const { calls } = setup(<Switches />);
    await user.click(await screen.findByRole('button', { name: 'Pause all calls' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why are you doing this?'), 'provider outage');
    expect(within(dialog).getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Type PAUSE to confirm'), 'pause');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Calls are paused.');
    const put = calls.find((c) => c.url === '/owner-api/owner/switches/calls-paused');
    expect(put?.method).toBe('PUT');
    expect(put?.body).toEqual({ paused: true, reason: 'provider outage', confirm: 'pause' });
  });

  it('banner preview shows the text', async () => {
    const user = userEvent.setup();
    const { calls } = setup(<Switches />);
    await user.type(await screen.findByLabelText('Banner text'), 'We <b>are</b> updating tonight');
    const preview = screen.getByLabelText('Banner preview');
    expect(preview).toHaveTextContent('We <b>are</b> updating tonight');
    expect(preview.querySelector('b')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show banner' }));
    await reasonAndConfirm(user, 'planned work', 'SHOW');
    const put = calls.find((c) => c.url === '/owner-api/owner/switches/banner');
    expect(put?.body).toMatchObject({ banner: { text: 'We <b>are</b> updating tonight', level: 'info', endsAt: null }, confirm: 'SHOW' });
  });

  it('commission is entered in dollars and sent in cents', async () => {
    const user = userEvent.setup();
    const { calls } = setup(<Switches />);
    const input = await screen.findByLabelText('Commission per family (dollars)');
    expect(input).toHaveValue('15.00');
    await user.clear(input);
    await user.type(input, '17.505');
    await user.click(screen.getByRole('button', { name: 'Save commission per family' }));
    await reasonAndConfirm(user, 'new deal');
    const put = calls.find((c) => c.url === '/owner-api/owner/switches/settings');
    expect(put?.body).toEqual({ values: { daycare_commission_default_cents: 1751 }, reason: 'new deal' });
  });

  it('rejects a negative commission', async () => {
    const user = userEvent.setup();
    setup(<Switches />);
    const input = await screen.findByLabelText('Commission per family (dollars)');
    await user.clear(input);
    await user.type(input, '-3');
    expect(screen.getByRole('button', { name: 'Save commission per family' })).toBeDisabled();
  });

  it('shows past months of spending', async () => {
    setup(<Switches />);
    expect(await screen.findByText('2026-11')).toBeInTheDocument();
    expect(screen.getByText('$61.20')).toBeInTheDocument();
  });
});

describe('Staff', () => {
  it('shows the Access reminder and adds a person', async () => {
    const user = userEvent.setup();
    const { calls } = setup(<Staff />);
    expect(await screen.findByText("Also add this email to the Cloudflare Access policy, or they can't sign in.")).toBeInTheDocument();
    await user.type(screen.getByLabelText('Email'), 'New@X.test');
    await user.click(screen.getByRole('button', { name: 'Add person' }));
    await reasonAndConfirm(user, 'joins support');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ email: 'New@X.test', role: 'support', reason: 'joins support' });
  });

  it('removing needs the email; you cannot remove yourself', async () => {
    const user = userEvent.setup();
    const { calls } = setup(<Staff />);
    await screen.findByText('sam@x.test');
    expect(screen.getByRole('button', { name: 'Remove me@x.test' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Remove sam@x.test' }));
    await reasonAndConfirm(user, 'left the team', 'sam@x.test');
    const del = calls.find((c) => c.method === 'DELETE');
    expect(del?.url).toBe('/owner-api/owner/staff/sam%40x.test');
  });

  it('changes a role', async () => {
    const user = userEvent.setup();
    const { calls } = setup(<Staff />);
    await user.click(await screen.findByRole('button', { name: 'Make sam@x.test an owner' }));
    await reasonAndConfirm(user, 'promoted');
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ role: 'owner', reason: 'promoted' });
  });
});
