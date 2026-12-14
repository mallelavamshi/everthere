import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AboutChild } from '../src/features/plan/AboutChild';
import { aboutCopy } from '../src/features/plan/aboutCopy';

vi.mock('@clerk/react', () => ({ useClerk: () => ({ signOut: async () => {} }), useAuth: () => ({ getToken: async () => 't' }) }));

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const profile = { loves: ['Bluey'], people: [], comfortThings: [], words: [], neverTopics: [], hardThings: '', memories: [], stories: [] };
const plan = { childId: 'c1', avatarId: 'av1', parentTitle: 'Mom', tone: 'calm', nicknames: [], favorites: [], phrases: [], songTitle: null, songLyrics: null, neverTopics: [], todayNote: null, todayNoteExpiresAt: null };

function stub() {
  const puts: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/profile')) {
        if (init?.method === 'PUT') {
          puts.push(JSON.parse(String(init.body)));
          return json({});
        }
        return json(profile);
      }
      if (u.includes('/plans/')) return json(plan);
      if (u.includes('/children')) return json({ children: [{ id: 'c1', name: 'Mia', photoKey: null, familyId: 'f' }] });
      if (u.includes('/avatars/mine')) return json([{ id: 'av1', status: 'approved', parentTitle: 'Mom' }]);
      return json({});
    }),
  );
  return puts;
}

function renderAbout() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/parent/children/c1/about']}>
        <Routes>
          <Route path="/parent/children/:childId/about" element={<AboutChild />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('<AboutChild>', () => {
  it("shows each field's hint and example text", async () => {
    stub();
    renderAbout();
    await screen.findByText(/avatar knows Mia/);
    const c = aboutCopy('Mia');
    for (const k of ['loves', 'people', 'comfortThings', 'words', 'hardThings', 'neverTopics', 'memories', 'stories'] as const) {
      const text = `${c[k].hint} ${c[k].example}`;
      expect(screen.getByText(text), k).toBeInTheDocument();
    }
    expect(screen.getByText('e.g. baba = bottle', { exact: false })).toBeInTheDocument();
  });

  it('shows the meter and what is missing, and saves the whole profile', async () => {
    const user = userEvent.setup();
    const puts = stub();
    renderAbout();
    expect(await screen.findByText("Mom's avatar knows Mia: 10%")).toBeInTheDocument();
    expect(screen.getByText('2 more things Mia loves')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/add to what mia loves/i), 'Dinosaurs{Enter}Mango{Enter}');
    await waitFor(() => expect(screen.queryByText('2 more things Mia loves')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ loves: ['Bluey', 'Dinosaurs', 'Mango'], people: [], comfortThings: [], words: [], neverTopics: [], hardThings: '' });
  });
});

describe('About copy is never gendered (final review M3)', () => {
  it('uses the child\'s name or neutral words, in labels, hints and examples', () => {
    const c = aboutCopy('Mia');
    const words = Object.values(c).flatMap((f) => [f.label, f.hint, f.example, f.placeholder]).join(' ');
    expect(words).not.toMatch(/\b(she|he|her|him|his|hers)\b/i);
    expect(c.stories.hint).toBe('Stories you tell Mia, so the avatar tells them your way.');
  });
});
