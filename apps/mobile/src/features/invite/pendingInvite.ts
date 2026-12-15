import { Preferences } from '@capacitor/preferences';

// An invite token is a secret link: it is never logged, never put in a URL we show or send anywhere but the invite's own pages, and it lives only here
// (Capacitor Preferences) until the invite is accepted or found dead, then it is removed. It survives sign-out on purpose,
// so a parent who has to switch email accounts doesn't lose it.

export type InviteKind = 'invite' | 'director';
const KEYS: Record<InviteKind, string> = { invite: 'pending_invite_token', director: 'pending_director_token' };
/**
 * Set while the waiting token came from the Play install referrer rather than a link the parent just opened. Play keeps
 * the referrer for 90 days, so after a reinstall it can hand back an invite the parent already used: such a token that
 * turns out dead is dropped quietly instead of saying "This invite has expired".
 */
const FROM_STORE: Record<InviteKind, string> = { invite: 'pending_invite_from_store', director: 'pending_director_from_store' };

// The server's own bounds (FamilyInviteAcceptBody / DirectorAcceptBody): 16 to 128 URL-safe characters.
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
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

export async function setPendingToken(kind: InviteKind, token: string, opts: { fromStore?: boolean } = {}): Promise<void> {
  if (!validToken(token)) return;
  try {
    if (opts.fromStore) await Preferences.set({ key: FROM_STORE[kind], value: '1' });
    else await Preferences.remove({ key: FROM_STORE[kind] });
    await Preferences.set({ key: KEYS[kind], value: token });
  } catch {
    return;
  }
  listeners.forEach((l) => l());
}

/** Keeps `token` only if nothing is waiting at the moment of writing (the store referrer must never beat a newer link). */
export async function setPendingTokenIfAbsent(kind: InviteKind, token: string, opts: { fromStore?: boolean } = {}): Promise<void> {
  if (await getPendingToken(kind)) return;
  await setPendingToken(kind, token, opts);
}

/** True when the waiting token came from the Play install referrer (not from a link). */
export async function pendingTokenFromStore(kind: InviteKind): Promise<boolean> {
  try {
    return (await Preferences.get({ key: FROM_STORE[kind] })).value === '1';
  } catch {
    return false;
  }
}

/** Something changed that may let a waiting invite through (the parent just finished the consent step): try again now. */
export function pokePendingInvite(): void {
  listeners.forEach((l) => l());
}

export async function clearPendingToken(kind: InviteKind): Promise<void> {
  try {
    await Preferences.remove({ key: KEYS[kind] });
    await Preferences.remove({ key: FROM_STORE[kind] });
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
  // "This wasn't meant for me" links (/n/<token>, or the older /i/<token>?not-me=1) are never an invite to take.
  if (new URL(url).searchParams.has('not-me')) return null;
  const m = /^\/i\/(?:(d)\/)?([^/]+)\/?$/.exec(path);
  if (!m || !validToken(m[2])) return null;
  return { kind: m[1] ? 'director' : 'invite', token: m[2] };
}

/** For a "not meant for me" link that reached the app: the page to show in the browser (always under /n/, outside the App Link filter). */
export function notMeBrowserUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const m = /^\/(?:i|n)\/([^/]+)\/?$/.exec(u.pathname);
    if (!m || !(u.pathname.startsWith('/n/') || u.searchParams.has('not-me'))) return null;
    return `${u.origin}/n/${m[1]}`;
  } catch {
    return null;
  }
}

/** A link the phone opened: keeps its token if it is an invite link. Returns whether it was one. */
export async function captureInviteLink(url: string): Promise<boolean> {
  const hit = parseInviteUrl(url);
  if (!hit) return false;
  await setPendingToken(hit.kind, hit.token);
  return true;
}
