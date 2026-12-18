import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Overview } from '../src/pages/Overview';

afterEach(() => vi.unstubAllGlobals());

const view = (over: Record<string, unknown> = {}) => ({
  signupsByDay: [{ day: '2026-12-01', n: 2 }],
  activeFamilies7: 5, activeFamilies30: 9, trialsStarted: 4, trialToPaid: 0.5,
  paying: 12, onTrial: 3, comped: 1, mrrGross: 468, mrrNet: 397.8,
  packSales: { count: 2, usd: 15.98 }, churn: 0.05,
  callsByDay: [{ day: '2026-12-01', calls: 3, minutes: 20, costUsd: 4, revenueUsd: 15 }],
  costPerMinute: 0.12, pricePerIncludedMinute: 0.195,
  avatarBuilds: { started: 3, ready: 2, failed: 1, failureRate: 0.33 },
  push: { sent: 10, failed: 1 },
  daycares: { pending: 2, approved: 4, familiesBrought: 7, commissionOwedCents: 5000 },
  deletionOverdue: 0, capWarn: false, ...over,
});

function setup(body: unknown, path = '/') {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}><Overview /></MemoryRouter>
    </QueryClientProvider>,
  );
  return fetchMock;
}
const tile = (label: string) => screen.getByText(label).closest('.stat') as HTMLElement;

describe('Overview', () => {
  it('overview shows paying families and net revenue from the API', async () => {
    const f = setup(view());
    expect(await screen.findByText('Paying families')).toBeInTheDocument();
    expect(within(tile('Paying families')).getByText('12')).toBeInTheDocument();
    expect(within(tile("After Google's cut")).getByText('$397.80')).toBeInTheDocument();
    expect(within(tile('Money in this month')).getByText('$468.00')).toBeInTheDocument();
    expect(f).toHaveBeenCalledWith('/owner-api/owner/overview?days=30', expect.anything());
  });

  it('switching to 7 days refetches with days=7', async () => {
    const f = setup(view());
    await screen.findByText('Paying families');
    await userEvent.click(screen.getByRole('button', { name: '7 days' }));
    await screen.findByRole('button', { name: '7 days', pressed: true });
    expect(f.mock.calls.map((c) => (c as unknown as [string])[0])).toContain('/owner-api/owner/overview?days=7');
  });

  it('keeps the range from the URL', async () => {
    const f = setup(view(), '/?days=90');
    await screen.findByText('Paying families');
    expect(f).toHaveBeenCalledWith('/owner-api/owner/overview?days=90', expect.anything());
  });

  it('overdue deletions show in red when >0', async () => {
    setup(view({ deletionOverdue: 3 }));
    await screen.findByText('Paying families');
    expect(within(tile('Deletions overdue')).getByText('3')).toHaveClass('bad');
  });

  it('overdue deletions are not red at 0', async () => {
    setup(view());
    await screen.findByText('Paying families');
    expect(within(tile('Deletions overdue')).getByText('0')).not.toHaveClass('bad');
  });

  it('shows the server message and a retry on error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'X', message: 'Numbers are unavailable' } }), { status: 500 })));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><Overview /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Numbers are unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
