import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (e: unknown) => void;
const pn = vi.hoisted(() => ({
  listeners: new Map<string, Listener[]>(),
  receive: 'prompt' as string,
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  register: vi.fn(async () => {}),
  addListener: vi.fn(),
}));
const platform = vi.hoisted(() => ({ name: 'android', native: true }));
const apiMock = vi.hoisted(() => vi.fn(async (_path: string, _init?: unknown) => ({ ok: true })));

vi.mock('@capacitor/core', async (orig) => ({
  ...(await orig<typeof import('@capacitor/core')>()),
  Capacitor: { isNativePlatform: () => platform.native, getPlatform: () => platform.name },
}));
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: pn }));
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<typeof import('../src/lib/api')>()), api: apiMock }));

import { onPushTap, pushActive, registerPush, resetPush, unregisterPush } from '../src/lib/push';

const tick = () => new Promise((r) => setTimeout(r, 0));
const fire = (event: string, e: unknown) => (pn.listeners.get(event) ?? []).forEach((l) => l(e));

beforeEach(() => {
  vi.stubEnv('VITE_PUSH_ENABLED', '1');
  resetPush();
  platform.name = 'android';
  platform.native = true;
  pn.listeners.clear();
  pn.receive = 'prompt';
  pn.checkPermissions.mockReset().mockImplementation(async () => ({ receive: pn.receive }));
  pn.requestPermissions.mockReset().mockImplementation(async () => ({ receive: 'granted' }));
  pn.register.mockReset().mockImplementation(async () => {
    fire('registration', { value: 'fcm-token-1' });
  });
  pn.addListener.mockReset().mockImplementation(async (event: string, cb: Listener) => {
    pn.listeners.set(event, [...(pn.listeners.get(event) ?? []), cb]);
    return { remove: async () => pn.listeners.set(event, (pn.listeners.get(event) ?? []).filter((l) => l !== cb)) };
  });
  apiMock.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('push registration', () => {
  it('after sign-in: asks the OS (Android 13+), registers, and saves the token for this user', async () => {
    await registerPush('u1');
    await tick();
    expect(pn.requestPermissions).toHaveBeenCalledTimes(1);
    expect(pn.register).toHaveBeenCalledTimes(1);
    expect(apiMock).toHaveBeenCalledWith('/push-tokens', { method: 'PUT', json: { token: 'fcm-token-1', platform: 'android' } });
    expect(pushActive()).toBe(true);
  });

  it('does nothing at all unless the build turns push on (no Firebase yet)', async () => {
    vi.stubEnv('VITE_PUSH_ENABLED', '');
    await registerPush('u1');
    expect(pn.checkPermissions).not.toHaveBeenCalled();
    expect(pn.register).not.toHaveBeenCalled();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('does nothing on the web or on iOS', async () => {
    platform.native = false;
    await registerPush('u1');
    platform.native = true;
    platform.name = 'ios';
    await registerPush('u2');
    expect(pn.register).not.toHaveBeenCalled();
  });

  it('does not ask when already granted (Android 12 and below)', async () => {
    pn.receive = 'granted';
    await registerPush('u1');
    expect(pn.requestPermissions).not.toHaveBeenCalled();
    expect(pn.register).toHaveBeenCalledTimes(1);
  });

  it('stops quietly when the OS prompt is declined, and does not nag after a decline', async () => {
    pn.requestPermissions.mockResolvedValue({ receive: 'denied' });
    await registerPush('u1');
    expect(pn.register).not.toHaveBeenCalled();
    resetPush();
    pn.receive = 'prompt-with-rationale';
    await registerPush('u1');
    expect(pn.requestPermissions).toHaveBeenCalledTimes(1);
    expect(pn.register).not.toHaveBeenCalled();
    expect(pushActive()).toBe(false);
  });

  it('registers once per signed-in person; a new token (refresh) is saved again', async () => {
    await registerPush('u1');
    await registerPush('u1');
    expect(pn.register).toHaveBeenCalledTimes(1);
    fire('registration', { value: 'fcm-token-2' });
    await tick();
    expect(apiMock).toHaveBeenLastCalledWith('/push-tokens', { method: 'PUT', json: { token: 'fcm-token-2', platform: 'android' } });
  });

  it('never throws when the native side fails', async () => {
    pn.register.mockRejectedValue(new Error('Default FirebaseApp is not initialized'));
    await expect(registerPush('u1')).resolves.toBeUndefined();
    apiMock.mockRejectedValue(new Error('offline'));
    resetPush();
    pn.register.mockReset().mockImplementation(async () => fire('registration', { value: 'fcm-token-3' }));
    await expect(registerPush('u2')).resolves.toBeUndefined();
    await tick();
    expect(pushActive()).toBe(false);
  });

  it('sign-out deletes this phone’s token (best-effort)', async () => {
    await registerPush('u1');
    await tick();
    apiMock.mockClear();
    await unregisterPush();
    expect(apiMock).toHaveBeenCalledWith('/push-tokens/fcm-token-1', expect.objectContaining({ method: 'DELETE' }));
    expect(pushActive()).toBe(false);
    apiMock.mockClear();
    await unregisterPush(); // nothing registered: no request
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('a failing delete at sign-out is swallowed', async () => {
    await registerPush('u1');
    await tick();
    apiMock.mockRejectedValue(new Error('offline'));
    await expect(unregisterPush()).resolves.toBeUndefined();
  });
});

describe('tapping a push', () => {
  it("follows data.route when it starts with '/', and ignores anything else", async () => {
    const go = vi.fn();
    const off = onPushTap(go);
    await tick();
    fire('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { route: '/parent/sessions/s1' } } });
    fire('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { route: 'https://evil.example' } } });
    fire('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { route: '//evil.example' } } });
    fire('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: {} } });
    fire('pushNotificationActionPerformed', { actionId: 'tap', notification: {} });
    expect(go.mock.calls).toEqual([['/parent/sessions/s1']]);
    off();
    await tick();
    fire('pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { route: '/parent' } } });
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('listens for nothing while push is off', async () => {
    vi.stubEnv('VITE_PUSH_ENABLED', '');
    onPushTap(vi.fn())();
    expect(pn.addListener).not.toHaveBeenCalled();
  });
});

describe('Android setup', () => {
  const root = path.resolve(import.meta.dirname, '..');
  it('declares POST_NOTIFICATIONS (Android 13+ asks for it)', () => {
    const xml = readFileSync(path.join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
    expect(xml).toContain('android.permission.POST_NOTIFICATIONS');
  });
  it('applies google-services only when google-services.json is there, and never commits it', () => {
    const gradle = readFileSync(path.join(root, 'android/app/build.gradle'), 'utf8');
    expect(gradle).toMatch(/if \(servicesJSON\.text\)[\s\S]*apply plugin: 'com\.google\.gms\.google-services'/);
    const ignore = readFileSync(path.join(root, 'android/.gitignore'), 'utf8');
    expect(ignore.split(/\r?\n/)).toContain('google-services.json');
  });
});
