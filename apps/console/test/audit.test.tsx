import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Audit } from '../src/pages/Audit';

afterEach(() => vi.unstubAllGlobals());

const row = (i: number) => ({ id: `a${i}`, at: 1_700_000_000_000 - i * 1000, actorEmail: 'me@x.test', actorRole: 'owner', action: 'switch.cap', targetType: 'platform', targetId: 'credit_guard', reason: `reason ${i}`, details: null });

function setup(path: string) {
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url);
    const cursor = new URL(url, 'http://x').searchParams.get('cursor');
    const body = cursor ? { items: [row(2)], nextCursor: null } : { items: [row(1)], nextCursor: 'abc' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Audit />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { urls };
}

describe('Audit', () => {
  it('shows plain-English actions and loads the next page', async () => {
    const user = userEvent.setup();
    const { urls } = setup('/audit');
    expect(await screen.findByRole('cell', { name: 'Monthly spending cap changed' })).toBeInTheDocument();
    expect(screen.getByText('reason 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('reason 2')).toBeInTheDocument();
    expect(urls.some((u) => u.includes('cursor=abc'))).toBe(true);
  });

  it('audit CSV link carries the filters', async () => {
    setup('/audit?actor=me%40x.test&action=switch.cap&from=2026-12-01&to=2026-12-02&targetType=platform');
    await screen.findByRole('cell', { name: 'Monthly spending cap changed' });
    const href = screen.getByRole('link', { name: 'Download CSV' }).getAttribute('href')!;
    const u = new URL(href, 'http://x');
    expect(u.pathname).toBe('/owner-api/owner/audit');
    expect(u.searchParams.get('format')).toBe('csv');
    expect(u.searchParams.get('actor')).toBe('me@x.test');
    expect(u.searchParams.get('action')).toBe('switch.cap');
    expect(u.searchParams.get('targetType')).toBe('platform');
    expect(u.searchParams.get('from')).toBe(String(Date.parse('2026-12-01T00:00:00Z')));
    expect(u.searchParams.get('to')).toBe(String(Date.parse('2026-12-02T23:59:59.999Z')));
    expect(u.searchParams.get('cursor')).toBeNull();
  });

  it('lowercases the who filter and shows named targets in full', async () => {
    const user = userEvent.setup();
    const { urls } = setup('/audit');
    expect(await screen.findByText('Platform credit_guard')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Who'), 'Sam@X.test');
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));
    await screen.findByRole('cell', { name: 'Monthly spending cap changed' });
    expect(urls.some((u) => u.includes('actor=sam%40x.test'))).toBe(true);
  });

  it('applying filters puts them in the address-driven query', async () => {
    const user = userEvent.setup();
    const { urls } = setup('/audit');
    await screen.findByRole('cell', { name: 'Monthly spending cap changed' });
    await user.type(screen.getByLabelText('Who'), 'sam@x.test');
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));
    await screen.findByRole('cell', { name: 'Monthly spending cap changed' });
    expect(urls.some((u) => u.includes('actor=sam%40x.test'))).toBe(true);
  });
});
