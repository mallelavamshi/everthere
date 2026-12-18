import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Health } from '../src/pages/Health';

afterEach(() => vi.unstubAllGlobals());

const body = (over: Record<string, unknown> = {}) => ({
  sources: { api: 'green', napster: 'red', clerk: 'amber', fcm: 'green', revenuecat: 'green', email: 'green', cron: 'green', access: 'green' },
  recent: [{ id: 'e1', at: Date.now() - 120_000, source: 'napster', kind: 'avatar_failed', statusCode: 502, route: null, detail: null }],
  cron: [{ name: 'finishDeferredRetirements', lastRunAt: Date.now() - 3_600_000, ok: true }],
  push: [{ day: '2026-12-14', sent: 10, failed: 2 }],
  creditGuard: { capUsd: 100, spentUsd: 85, period: 'monthly', warn: true, warnShare: 0.8 },
  ...over,
});

function setup(b: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } })));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><Health /></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Health', () => {
  it('health shows "Problems in the last hour" for a red source', async () => {
    setup(body());
    expect(await screen.findByRole('listitem', { name: 'Avatar service: Problems in the last hour' })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'Sign-in: Problems in the last day' })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'Email: Working' })).toBeInTheDocument();
  });

  it('shows friendly cron names, results and the cap warning', async () => {
    setup(body());
    expect(await screen.findByText('Finish retiring old avatars')).toBeInTheDocument();
    expect(screen.getByText('Worked')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Spending has passed 80% of the cap. Calls stop when it is reached.');
    expect(screen.getByRole('heading', { name: 'Background jobs' })).toBeInTheDocument();
    expect(screen.getByText('Avatar failed \u00b7 502')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '85');
  });

  it('shows no warning under the cap and caps recent errors at 20', async () => {
    const recent = Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, at: Date.now() - i * 1000, source: 'api', kind: 'boom', statusCode: 500, route: `/r${i}`, detail: null }));
    setup(body({ recent, creditGuard: { capUsd: 100, spentUsd: 10, period: 'monthly', warn: false, warnShare: 0.8 } }));
    await screen.findByText('Recent errors');
    expect(screen.queryByRole('status')).toBeNull();
    const texts = screen.getAllByText(/^Boom \u00b7 500 \u00b7 \/r\d+$/).map((e) => e.textContent);
    expect(texts).toEqual(Array.from({ length: 20 }, (_, i) => `Boom \u00b7 500 \u00b7 /r${i}`));
  });

  it('lists push days newest first', async () => {
    setup(body({ push: [{ day: '2026-12-12', sent: 1, failed: 0 }, { day: '2026-12-14', sent: 2, failed: 0 }] }));
    await screen.findByText('Push notifications', { selector: 'h2' });
    const days = screen.getAllByText(/^2026-12-1\d$/).map((e) => e.textContent);
    expect(days).toEqual(['2026-12-14', '2026-12-12']);
  });

  it('shows the server message and Try again on error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'X', message: 'Health is unavailable' } }), { status: 500 })));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><Health /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Health is unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
