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
  creditGuard: { capUsd: 100, spentUsd: 85, period: 'monthly', warn: true },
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
    const row = (await screen.findByText('Avatar service:', { exact: false })).closest('li') as HTMLElement;
    expect(row).toHaveTextContent('Problems in the last hour');
    const items = screen.getAllByRole('listitem');
    expect(items.find((li) => li.textContent?.startsWith(' Sign-in:'))).toHaveTextContent('Problems in the last day');
    expect(items.find((li) => li.textContent?.startsWith(' Email:'))).toHaveTextContent('Working');
  });

  it('shows friendly cron names, results and the cap warning', async () => {
    setup(body());
    expect(await screen.findByText('Finish retiring old avatars')).toBeInTheDocument();
    expect(screen.getByText('Worked')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('80%');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '85');
    expect(screen.getByText('Avatar failed')).toBeInTheDocument();
  });

  it('shows no warning under the cap and caps recent errors at 20', async () => {
    const recent = Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, at: Date.now() - i * 1000, source: 'api', kind: 'boom', statusCode: 500, route: null, detail: null }));
    setup(body({ recent, creditGuard: { capUsd: 100, spentUsd: 10, period: 'monthly', warn: false } }));
    await screen.findByText('Recent errors');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getAllByText('Boom')).toHaveLength(20);
  });
});
