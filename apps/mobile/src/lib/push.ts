import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { api } from './api';

// Push notifications (Android, Firebase Cloud Messaging). Off unless the build sets VITE_PUSH_ENABLED=1: without
// google-services.json Firebase isn't initialized and PushNotifications.register() crashes natively.
// Permission is the OS prompt only (Android 13+), asked once after sign-in. Never throws.

export const pushEnabled = (): boolean => import.meta.env.VITE_PUSH_ENABLED === '1';

function canPush(): boolean {
  if (!pushEnabled()) return false;
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

/** The signed-in person this phone is being registered for (null after sign-out). */
let wantedUser: string | null = null;
/** The token the API holds for `wantedUser`, once saved. */
let savedToken: string | null = null;
let listening: Promise<void> | null = null;

/** Tests only: forget everything. */
export function resetPush(): void {
  wantedUser = null;
  savedToken = null;
  listening = null;
}

/** True once this phone's token is registered for the signed-in person (the alerts poller then stays quiet). */
export const pushActive = (): boolean => savedToken != null;

async function saveToken(token: string): Promise<void> {
  const user = wantedUser;
  if (!user || !token) return;
  try {
    await api('/push-tokens', { method: 'PUT', json: { token, platform: 'android' } });
    if (wantedUser === user) savedToken = token;
  } catch {
    /* offline or signed out meanwhile: the next sign-in registers again */
  }
}

function listen(): Promise<void> {
  // Registered once per app run; a refreshed token arrives here too and is saved again.
  listening ??= Promise.all([
    PushNotifications.addListener('registration', (t) => void saveToken(t.value)),
    PushNotifications.addListener('registrationError', () => {}),
  ]).then(() => undefined);
  return listening;
}

/** After sign-in: ask the OS once (Android 13+), register with Firebase, and hand the token to the API. */
export async function registerPush(userId: string): Promise<void> {
  if (!canPush() || wantedUser === userId) return;
  wantedUser = userId;
  savedToken = null;
  try {
    let { receive } = await PushNotifications.checkPermissions();
    // Only a first-time 'prompt' asks: after a decline ('prompt-with-rationale') we don't nag.
    if (receive === 'prompt') ({ receive } = await PushNotifications.requestPermissions());
    if (receive !== 'granted' || wantedUser !== userId) return;
    await listen();
    await PushNotifications.register();
  } catch {
    /* push is a nicety: the in-app bell still shows everything */
  }
}

/** Sign-out (before the session ends, while the API still accepts us): forget this phone. Best-effort. */
export async function unregisterPush(): Promise<void> {
  const token = savedToken;
  wantedUser = null;
  savedToken = null;
  if (!token) return;
  try {
    await api(`/push-tokens/${encodeURIComponent(token)}`, { method: 'DELETE', timeoutMs: 5_000 });
  } catch {
    /* the server drops it when FCM reports it gone, or when someone else registers this phone */
  }
}

/** A notification's route, only when it is an in-app path. */
function routeOf(e: unknown): string | null {
  const route = (e as { notification?: { data?: { route?: unknown } } } | null)?.notification?.data?.route;
  return typeof route === 'string' && route.startsWith('/') && !route.startsWith('//') ? route : null;
}

/** Calls `go(route)` when a push is tapped. Returns the unsubscribe. */
export function onPushTap(go: (path: string) => void): () => void {
  if (!canPush()) return () => {};
  let handle: PluginListenerHandle | null = null;
  let cancelled = false;
  void Promise.resolve(
    PushNotifications.addListener('pushNotificationActionPerformed', (e) => {
      const route = routeOf(e);
      if (route) go(route);
    }),
  )
    .then((h) => {
      if (cancelled) void h.remove();
      else handle = h;
    })
    .catch(() => {});
  return () => {
    cancelled = true;
    void handle?.remove();
  };
}
