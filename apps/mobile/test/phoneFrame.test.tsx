import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CONTACT_EMAIL } from '../src/shell/ContactButton';
import { showContact } from '../src/features/onboarding/Welcome';

describe('showContact (the Welcome screen’s contact pill)', () => {
  it('shows on the web app opened directly, never in the native apps or inside the desktop phone frame', () => {
    expect(showContact(false, true)).toBe(true);
    expect(showContact(true, true)).toBe(false);
    expect(showContact(false, false)).toBe(false);
  });
});
import { PhoneFrame, phoneScale, SCENE_LEFT, SCENE_RIGHT, sceneWidth, shouldFrame } from '../src/shell/PhoneFrame';

describe('shouldFrame (the web build on a wide screen shows the app inside a phone)', () => {
  const base = { native: false, isTop: true, width: 1440, search: '' };
  it('frames a wide desktop browser', () => {
    expect(shouldFrame(base)).toBe(true);
  });
  it('never frames the Android app, even on a tablet', () => {
    expect(shouldFrame({ ...base, native: true })).toBe(false);
  });
  it('never frames a phone browser (narrower than 700px)', () => {
    expect(shouldFrame({ ...base, width: 699 })).toBe(false);
  });
  it('the app inside the frame does not frame itself again', () => {
    expect(shouldFrame({ ...base, isTop: false })).toBe(false);
  });
  it('?frame=0 opens the full-width app (the classroom-tablet layout)', () => {
    expect(shouldFrame({ ...base, search: '?frame=0' })).toBe(false);
    expect(shouldFrame({ ...base, search: '?x=1&frame=0' })).toBe(false);
  });
  it('the production website (demo off) never shows the judges\' frame', () => {
    expect(shouldFrame({ ...base, demo: false })).toBe(false);
  });
});

describe('phoneScale', () => {
  it('is 1 when the window is tall enough, and shrinks the phone to fit a short window', () => {
    expect(phoneScale(1200)).toBe(1);
    expect(phoneScale(700)).toBeLessThan(1);
    expect(phoneScale(700)).toBeGreaterThan(0.7);
  });
});

describe('sceneWidth (the corner daycare scenes fill the space beside the guide and the phone)', () => {
  it('grows with the empty space and stays within sensible bounds', () => {
    expect(sceneWidth(1920, 1)).toBeGreaterThan(sceneWidth(1440, 1));
    expect(sceneWidth(1440, 1)).toBeGreaterThan(250);
    expect(sceneWidth(3840, 1)).toBe(620);
    expect(sceneWidth(1000, 0.75)).toBeGreaterThanOrEqual(220);
  });
});

describe('PhoneFrame', () => {
  it('runs the real app in a phone-sized iframe that may use the microphone, on the same path', () => {
    window.history.pushState({}, '', '/parent?x=1');
    render(<PhoneFrame />);
    const frame = screen.getByTitle('EverThere app') as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toBe('/parent?x=1');
    expect(frame.getAttribute('allow')).toContain('microphone');
    expect(frame.getAttribute('allow')).toContain('autoplay');
    expect(frame.style.width).toBe('390px');
    expect(frame.style.height).toBe('844px');
  });
  it('fades two daycare scenes into the corners, as decoration only', () => {
    window.history.pushState({}, '', '/');
    render(<PhoneFrame />);
    const scenes = screen.getAllByTestId('corner-scene') as HTMLImageElement[];
    expect(scenes.map((s) => s.getAttribute('src'))).toEqual([SCENE_LEFT, SCENE_RIGHT]);
    for (const s of scenes) {
      expect(s).toHaveAttribute('alt', '');
      expect(s).toHaveAttribute('aria-hidden', 'true');
      expect(s.className).toContain('pointer-events-none');
    }
  });
  it('has a Contact button that reveals the maker’s email, with a mail link and a copy button', async () => {
    window.history.pushState({}, '', '/');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<PhoneFrame />);
    expect(screen.queryByText(CONTACT_EMAIL)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Contact/ }));
    expect(screen.getByRole('link', { name: CONTACT_EMAIL })).toHaveAttribute('href', `mailto:${CONTACT_EMAIL}?subject=EverThere`);
    fireEvent.click(screen.getByRole('button', { name: /Copy email/ }));
    expect(writeText).toHaveBeenCalledWith('mallela247365@gmail.com');
    expect(await screen.findByText(/Copied/)).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText(CONTACT_EMAIL)).not.toBeInTheDocument();
  });
  it('tells judges how to try it and links the APK, the source and the full-width view', () => {
    window.history.pushState({}, '', '/');
    render(<PhoneFrame />);
    expect(screen.getByText(/Try the demo/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Android APK/ })).toHaveAttribute('href', 'https://github.com/mallelavamshi/everthere-app/releases/latest');
    expect(screen.getByRole('link', { name: /Source code/ })).toHaveAttribute('href', 'https://github.com/mallelavamshi/everthere');
    expect(screen.getByRole('link', { name: /Classroom tablet view/ })).toHaveAttribute('href', '/?frame=0');
  });
});
