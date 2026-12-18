import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM_RULES } from '@everthere/shared';
import { LockedRules } from '../src/features/plan/LockedRules';
import { RulesScreen } from '../src/features/plan/RulesScreen';
import { Transcript } from '../src/features/sessions/Transcript';

vi.mock('@clerk/react', () => ({ useClerk: () => ({ signOut: async () => {} }), useAuth: () => ({ getToken: async () => 't' }) }));

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const defaults = { maxCallMin: 10, callsPerDay: 3, quietStart: null, quietEnd: null, notifyOnStart: true };

function stub(rules: Record<string, unknown> = defaults) {
  const puts: Record<string, unknown>[] = [];
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/rules')) {
        if (init?.method === 'PUT') {
          puts.push(JSON.parse(String(init.body)));
          return json(JSON.parse(String(init.body)));
        }
        return json(rules);
      }
      if (u.includes('/report')) {
        posts.push({ url: u, body: JSON.parse(String(init?.body)) });
        return json({ ok: true });
      }
      if (u.includes('/children')) return json({ children: [{ id: 'c1', name: 'Mia', photoKey: null, familyId: 'f' }] });
      return json({});
    }),
  );
  return { puts, posts };
}

const wrap = (ui: React.ReactNode, path = '/') => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/parent/children/:childId/rules" element={ui} />
          <Route path="*" element={ui} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

afterEach(() => vi.unstubAllGlobals());

describe('<LockedRules>', () => {
  it('Always on card lists 7 rules and has no inputs or buttons', () => {
    render(<LockedRules />);
    const card = screen.getByRole('region', { name: 'Always-on safety rules' });
    const items = within(card).getAllByRole('listitem');
    expect(items).toHaveLength(7);
    PLATFORM_RULES.forEach((r, i) => expect(items[i]).toHaveTextContent(r.plain));
    expect(within(card).queryAllByRole('button')).toHaveLength(0);
    expect(card.querySelectorAll('input,button,select,textarea')).toHaveLength(0);
    expect(within(card).getByText('Anything worrying is flagged to you after each call')).toBeInTheDocument();
  });
});

describe('<RulesScreen>', () => {
  it('each parent rule shows its one-sentence explanation', async () => {
    stub({ maxCallMin: 5, callsPerDay: 2, quietStart: '20:00', quietEnd: '07:00', notifyOnStart: true });
    wrap(<RulesScreen />, '/parent/children/c1/rules');
    expect(await screen.findByText('Calls end gently after 5 minutes with a goodbye.')).toBeInTheDocument();
    expect(screen.getByText('After 2 calls in a day, the Call button rests until tomorrow.')).toBeInTheDocument();
    expect(screen.getByText('No calls between 8:00 PM and 7:00 AM.')).toBeInTheDocument();
    expect(screen.getByText("You'll get a notification when a call starts.")).toBeInTheDocument();
    expect(screen.getByText('Your nanny can read what was said in each call.')).toBeInTheDocument();
    expect(screen.getByText('Topics to avoid are in About Mia.')).toBeInTheDocument();
  });

  it('saves the whole rules body', async () => {
    const user = userEvent.setup();
    const { puts } = stub();
    wrap(<RulesScreen />, '/parent/children/c1/rules');
    await screen.findByText('Calls end gently after 10 minutes with a goodbye.');
    await user.click(screen.getByRole('radio', { name: '15 min' }));
    expect(screen.getByText('Calls end gently after 15 minutes with a goodbye.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ maxCallMin: 15, callsPerDay: 3, quietStart: null, quietEnd: null, notifyOnStart: true });
  });
});

describe('<Transcript> report', () => {
  const lines = [
    { role: 'User', text: 'I miss you', timestamp: 1 },
    { role: 'Assistant', text: 'I miss you too, Bunny', timestamp: 2 },
  ] as never;

  it('Report this reply posts the line\'s text', async () => {
    const user = userEvent.setup();
    const { posts } = stub();
    wrap(<Transcript lines={lines} childName="Mia" sessionId="s1" />);
    // Only the avatar's line can be reported.
    expect(screen.getAllByRole('button', { name: 'Report this reply' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Report this reply' }));
    await user.type(screen.getByLabelText(/note/i), 'It said something odd');
    await user.click(screen.getByRole('button', { name: 'Send report' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.url).toContain('/sessions/s1/report');
    expect(posts[0]!.body).toEqual({ quote: 'I miss you too, Bunny', note: 'It said something odd' });
  });

  it('shows no report button without a session', () => {
    render(<Transcript lines={lines} childName="Mia" />);
    expect(screen.queryByRole('button', { name: 'Report this reply' })).toBeNull();
  });
});
