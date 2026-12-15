import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Safety } from '../src/pages/Safety';

afterEach(() => vi.unstubAllGlobals());

const item = (over: Record<string, unknown> = {}) => ({
  flagId: 'f1', sessionId: 's1', at: 1_700_000_000_000, category: 'reported', severity: 'medium',
  quote: 'you should keep this secret', status: 'open', familyId: 'fam1', avatarId: 'a1', childFirstName: 'Mia', ...over,
});
const view = {
  ...item(),
  context: [
    { speaker: 'User', text: 'hi there' },
    { speaker: 'Assistant', text: 'Hello Mia' },
    { speaker: 'Assistant', text: 'Well, you should keep this secret ok?' },
    { speaker: 'User', text: 'ok' },
    { speaker: 'User', text: 'I will not say you should keep this secret' },
  ],
};

type Call = { url: string; method: string; body: Record<string, unknown> | null };
function setup(opts: { role?: 'owner' | 'support'; path?: string } = {}) {
  const calls: Call[] = [];
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null });
    if (url === '/owner-api/me') return json({ email: 's@x.test', role: opts.role ?? 'owner' });
    if (url.startsWith('/owner-api/owner/safety')) return json({ items: [item(), item({ flagId: 'f2', status: 'escalated', quote: null })] });
    if (url === '/owner-api/owner/flags/f1') return json(view);
    if (url === '/owner-api/owner/sessions/s1/transcript') return json({ transcript: [{ role: 'User', text: 'the whole call starts here', timestamp: null }] });
    return json({ ok: true });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[opts.path ?? '/safety']}>
        <Safety />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { calls };
}

async function fillDialog(user: ReturnType<typeof userEvent.setup>, reason: string) {
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByLabelText('Why are you doing this?'), reason);
  await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
}

describe('Safety', () => {
  it('lists open reports newest first and keeps the tab in the address', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    expect(await screen.findAllByRole('button', { name: 'Open' })).toHaveLength(2);
    expect(calls.some((c) => c.url === '/owner-api/owner/safety?tab=reports&status=open')).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Concerns' }));
    await screen.findAllByRole('button', { name: 'Open' });
    expect(calls.some((c) => c.url === '/owner-api/owner/safety?tab=concerns&status=open')).toBe(true);
  });

  it('opening a report shows the turns around the quote', async () => {
    const user = userEvent.setup();
    setup();
    await user.click((await screen.findAllByRole('button', { name: 'Open' }))[0]!);
    const panel = await screen.findByRole('complementary', { name: 'Report details' });
    expect(await within(panel).findByText('hi there')).toBeInTheDocument();
    expect(within(panel).getByText('Hello Mia')).toBeInTheDocument();
    expect(within(panel).getByText('ok')).toBeInTheDocument();
    expect(within(panel).getAllByText('Child').length).toBe(3);
    expect(within(panel).getAllByText('Avatar').length).toBe(2);
    expect(panel.querySelectorAll('mark')).toHaveLength(1);
    const mark = panel.querySelector('mark');
    expect(mark?.textContent?.toLowerCase()).toBe('you should keep this secret');
    expect(within(panel).getByRole('link', { name: /family/i })).toHaveAttribute('href', '/families/fam1');
  });

  it('escalate sends status escalated', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await user.click((await screen.findAllByRole('button', { name: 'Open' }))[0]!);
    const panel = await screen.findByRole('complementary', { name: 'Report details' });
    await user.click(await within(panel).findByRole('button', { name: 'Escalate' }));
    await fillDialog(user, 'Needs the owner to look');
    expect(await screen.findByRole('status')).toHaveTextContent('Escalated.');
    const post = calls.find((c) => c.method === 'POST' && c.url === '/owner-api/owner/flags/f1/review');
    expect(post?.body).toEqual({ status: 'escalated', reason: 'Needs the owner to look', note: 'Needs the owner to look' });
  });

  it('owners can read the full call after giving a reason; support cannot', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await user.click((await screen.findAllByRole('button', { name: 'Open' }))[0]!);
    const panel = await screen.findByRole('complementary', { name: 'Report details' });
    await user.click(await within(panel).findByRole('button', { name: 'Read full call' }));
    await fillDialog(user, 'Checking what was said');
    expect(await within(panel).findByText('the whole call starts here')).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith('/transcript'))?.body).toEqual({ reason: 'Checking what was said' });
    await user.click(within(panel).getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('the whole call starts here')).not.toBeInTheDocument();
  });

  it('support sees the actions but not Read full call', async () => {
    const user = userEvent.setup();
    setup({ role: 'support' });
    await user.click((await screen.findAllByRole('button', { name: 'Open' }))[0]!);
    const panel = await screen.findByRole('complementary', { name: 'Report details' });
    expect(await within(panel).findByRole('button', { name: 'Resolve' })).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Read full call' })).not.toBeInTheDocument();
  });
});
