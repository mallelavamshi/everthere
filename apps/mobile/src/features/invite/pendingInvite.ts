import { Preferences } from '@capacitor/preferences';

// An invite token is a secret link: it is never logged, never put in a URL we build, and it lives only here
// (Capacitor Preferences) until the invite is accepted or found dead, then it is removed. It survives sign-out on purpose,
// so a parent who has to switch email accounts doesn't lose it.

export type InviteKind = 'invite' | 'director';
const KEYS: Record<InviteKind, string> = { invite: 'pending_invite_token', director: 'pending_director_token' };

const TOKEN = /^[A-Za-z0-9_-]{1,128}$/;
export const validToken = (t: unknown): t is string => typeof t === 'string' && TOKEN.test(t);

const listeners = new Set<() => void>();
/** Runs when a new token is stored, so a signed-in app can act on it straight away. */
export function onPendingInvite(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export async function getPendingToken(kind: InviteKind): Promise<string | null> {
  try {
    const { value } = await Preferences.get({ key: KEYS[kind] });
    return validToken(value) ? value : null;
  } catch {
    return null;
  }
}

export async function setPendingToken(kind: InviteKind, token: string): Promise<void> {
  if (!validToken(token)) return;
  try {
    await Preferences.set({ key: KEYS[kind], value: token });
  } catch {
    return;
  }
  listeners.forEach((l) => l());
}

export async function clearPendingToken(kind: InviteKind): Promise<void> {
  try {
    await Preferences.remove({ key: KEYS[kind] });
  } catch {
    /* ignore */
  }
}

/** `/i/<token>` is a family invite, `/i/d/<token>` a director invite. Anything else is not ours. */
export function parseInviteUrl(url: string): { kind: InviteKind; token: string } | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const m = /^\/i\/(?:(d)\/)?([^/]+)\/?$/.exec(path);
  if (!m || !validToken(m[2])) return null;
  return { kind: m[1] ? 'director' : 'invite', token: m[2] };
}

/** A link the phone opened: keeps its token if it is an invite link. Returns whether it was one. */
export async function captureInviteLink(url: string): Promise<boolean> {
  const hit = parseInviteUrl(url);
  if (!hit) return false;
  await setPendingToken(hit.kind, hit.token);
  return true;
}
