import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '../src/App';

afterEach(() => vi.unstubAllGlobals());

function renderApp(me: { status: number; body: unknown }, path = '/') {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(me.body), { status: me.status, headers: { 'content-type': 'application/json' } })));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Layout', () => {
  it('shows the nav, email and role, and Staff for the owner', async () => {
    renderApp({ status: 200, body: { email: 'boss@test.local', role: 'owner' } });
    expect(await screen.findByText('boss@test.local')).toBeInTheDocument();
    expect(screen.getByText('owner')).toBeInTheDocument();
    for (const l of ['Overview', 'Families', 'Daycares', 'Safety', 'Calls & avatars', 'Money', 'Switches', 'Privacy', 'Health', 'Audit log', 'Staff']) {
      expect(screen.getByRole('link', { name: l })).toBeInTheDocument();
    }
  });

  it('support does not see the Staff link', async () => {
    renderApp({ status: 200, body: { email: 'help@test.local', role: 'support' } });
    expect(await screen.findByText('help@test.local')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Families' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Staff' })).toBeNull();
  });

  it('support sees no Switches or Privacy, and is sent away from them', async () => {
    renderApp({ status: 200, body: { email: 'help@test.local', role: 'support' } });
    expect(await screen.findByText('help@test.local')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Switches' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Privacy' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Audit log' })).toBeInTheDocument();
  });

  it.each(['/switches', '/privacy'])('support is sent from %s to Overview', async (path) => {
    renderApp({ status: 200, body: { email: 'help@test.local', role: 'support' } }, path);
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeInTheDocument();
  });

  it('support is sent away from the Staff page', async () => {
    renderApp({ status: 200, body: { email: 'help@test.local', role: 'support' } }, '/staff');
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeInTheDocument();
  });

  it('shows a no-access screen on 403', async () => {
    renderApp({ status: 403, body: { error: { code: 'FORBIDDEN', message: 'You do not have access' } } });
    expect(await screen.findByText("You don't have access to this console")).toBeInTheDocument();
  });

  it('shows a loading state while me loads', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><App /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByText('Loading…')).toBeInTheDocument();
  });

  it('sends unknown routes to Overview', async () => {
    renderApp({ status: 200, body: { email: 'boss@test.local', role: 'owner' } }, '/nope');
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeInTheDocument();
  });
});
