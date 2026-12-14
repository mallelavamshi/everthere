import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import type { MeResponse } from '@everthere/shared';
import { api } from './api';
import { onNotificationsGranted } from './notifications';
import type { DeviceRegistration } from './storage';

// Push notifications (Android, Firebase Cloud Messaging). Off unless the build sets VITE_PUSH_ENABLED=1: without
// google-services.json Firebase isn't initialized and PushNotifications.register() crashes natively.
// This module never asks for permission: it registers when notifications are already allowed, or once the friendly
// primer (lib/notifications, calm screens only) gets a yes. Never throws.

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
/** Unsubscribe of a registration waiting for the primer's yes. */
let waitingForGrant: (() => void) | null = null;

/** Tests only: forget everything. */
export function resetPush(): void {
  waitingForGrant?.();
  waitingForGrant = null;
  wantedUser = null;
  savedToken = null;
  listening = null;
}

/** True once this phone's token is registered for the signed-in person (the alerts poller then stays quiet). */
export const pushActive = (): boolean => savedToken != null;

/**
 * Only people who receive pushes register: parents and daycare admins, on their own phone. Never a registered
 * classroom tablet (a shared lock screen), and never a teacher-only or nanny-only account.
 */
export function pushEligible(me: Pick<MeResponse, 'roles'>, device: DeviceRegistration | null): boolean {
  if (device) return false;
  return me.roles.parent || me.roles.adminOrgs.length > 0;
}

const deleteToken = (token: string) => api(`/push-tokens/${encodeURIComponent(token)}`, { method: 'DELETE', timeoutMs: 5_000 });

async function saveToken(token: string): Promise<void> {
  const user = wantedUser;
  if (!user || !token) return;
  try {
    await api('/push-tokens', { method: 'PUT', json: { token, platform: 'android' } });
    if (wantedUser === user) savedToken = token;
    // Signed out, or the phone became a tablet, while the token was on its way: take it back.
    else await deleteToken(token);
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

async function registerNow(userId: string): Promise<void> {
  if (wantedUser !== userId) return;
  try {
    await listen();
    if (wantedUser !== userId) return;
    await PushNotifications.register();
  } catch {
    /* push is a nicety: the in-app bell still shows everything */
  }
}

/** After sign-in: register now if notifications are already allowed, else once the primer gets a yes. */
export async function registerPush(userId: string): Promise<void> {
  if (!canPush() || wantedUser === userId) return;
  waitingForGrant?.();
  waitingForGrant = null;
  wantedUser = userId;
  savedToken = null;
  try {
    const { receive } = await PushNotifications.checkPermissions();
    if (wantedUser !== userId) return;
    if (receive === 'granted') {
      await registerNow(userId);
      return;
    }
    const off = onNotificationsGranted(() => {
      off();
      if (waitingForGrant === off) waitingForGrant = null;
      void registerNow(userId);
    });
    waitingForGrant = off;
  } catch {
    /* push is a nicety: the in-app bell still shows everything */
  }
}

/** Sign-out (before the session ends, while the API still accepts us), or the phone became a tablet. Best-effort. */
export async function unregisterPush(): Promise<void> {
  waitingForGrant?.();
  waitingForGrant = null;
  const token = savedToken;
  wantedUser = null;
  savedToken = null;
  if (!token) return;
  try {
    await deleteToken(token);
  } catch {
    /* the server drops it when FCM reports it gone, or when someone else registers this phone */
  }
}

/** Keeps this phone's registration in step with who is signed in and whether they should get pushes. */
export function syncPush(userId: string, eligible: boolean): Promise<void> {
  return eligible ? registerPush(userId) : unregisterPush();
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
