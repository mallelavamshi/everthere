import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Final review I5: the avatar-ready push needs permission, so the "making your avatar" wait offers the friendly
// primer (the calm-screen rules decide whether the sheet may open).
const n = vi.hoisted(() => ({ ensure: vi.fn(async (_t?: string) => false), topic: 'alerts' as string, open: false }));
vi.mock('../src/lib/notifications', async (orig) => ({
  ...(await orig<typeof import('../src/lib/notifications')>()),
  ensureNotificationPermission: n.ensure,
  primerTopic: () => n.topic,
  useNotificationPrimer: () => n.open,
}));

import { Creating } from '../src/features/avatar/Creating';
import { NotificationPrimer } from '../src/shell/AlertsBridge';

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.unstubAllGlobals();
  n.ensure.mockClear();
});

describe('avatar-ready nudge', () => {
  it('the Creating screen offers the nudge once, about the avatar', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ id: 'av1', kind: 'video', status: 'creating' })));
    render(<Creating avatarId="av1" kind="video" onReady={() => {}} onRetake={() => {}} />);
    expect(await screen.findByText('Making your avatar')).toBeInTheDocument();
    expect(n.ensure).toHaveBeenCalledTimes(1);
    expect(n.ensure).toHaveBeenCalledWith('avatar');
  });

  it('the sheet says it in plain words: we let you know when the avatar is ready', () => {
    n.topic = 'avatar';
    n.open = true;
    render(<NotificationPrimer />);
    expect(screen.getByText("We'll let you know when it's ready")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn on nudges' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/push|token|firebase/i);
  });
});
