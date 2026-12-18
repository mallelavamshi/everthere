import { ApiError, friendlyMessage, type ApiInit } from '../../lib/api';
import { technical } from '../../lib/technical';
import { clearPendingToken, getPendingToken, pendingTokenFromStore, type InviteKind } from './pendingInvite';

type Api = <T = unknown>(path: string, init?: ApiInit) => Promise<T>;

export const EXPIRED_COPY = 'This invite has expired. Ask the daycare to send a new one.';
export const EXPIRED_DIRECTOR_COPY = 'This invite has expired. Ask for a new one.';

export type AcceptResult =
  | { status: 'none' }
  | { status: 'accepted'; orgName: string }
  /**
   * The invite is dead; the waiting token is gone. `quiet`: the token came from the store's install record (perhaps an
   * invite already used before a reinstall), so nothing is said.
   */
  | { status: 'expired'; quiet?: boolean }
  /** Signed in with the wrong email; `message` already names the masked address. The token is kept. */
  | { status: 'wrong_email'; message: string }
  /** Couldn't reach us; the token is kept and the next resume tries again. */
  | { status: 'retry' }
  /** A new parent hasn't done the "I'm the parent" step yet. The token is kept; it is tried again once that step is done. */
  | { status: 'consent' }
  | { status: 'failed'; message: string };

export interface AcceptOpts {
  /** Attach the daycare to this child instead of adding the invited child. */
  existingChildId?: string;
  /** The safety-net prompt: accept this invite by its id, not by a waiting token. */
  inviteId?: string;
}

/** The server's refusal (same as adding a first child) until the parent has confirmed they are the parent. */
const CONSENT_FIRST = /confirm you.re the parent/i;

/** The server's own wording when it is plain English; otherwise our plain fallback for the code. */
const plain = (e: ApiError): string => {
  const m = (e.message ?? '').trim();
  return m && !technical(m) ? m : friendlyMessage(e.code);
};

async function run(call: () => Promise<{ orgName?: string }>, token: () => Promise<void>, kind: InviteKind | null): Promise<AcceptResult> {
  try {
    const out = await call();
    await token();
    return { status: 'accepted', orgName: typeof out?.orgName === 'string' ? out.orgName : '' };
  } catch (e) {
    if (!(e instanceof ApiError)) return { status: 'retry' };
    if (e.code === 'INVITE_INVALID') {
      const quiet = kind !== null && (await pendingTokenFromStore(kind));
      await token();
      return quiet ? { status: 'expired', quiet } : { status: 'expired' };
    }
    if (e.code === 'INVITE_WRONG_EMAIL') return { status: 'wrong_email', message: plain(e) };
    if (e.code === 'NETWORK' || e.code === 'RESTING' || e.code === 'RATE_LIMITED' || e.code === 'INTERNAL' || e.code === 'UNAUTHENTICATED') return { status: 'retry' };
    if (e.code === 'INVALID' && CONSENT_FIRST.test(e.message ?? '')) return { status: 'consent' };
    if (e.code === 'FORBIDDEN') {
      await token(); // this account can't take an invite (a nanny's), so waiting won't help
      return { status: 'failed', message: friendlyMessage(e.code) };
    }
    return { status: 'failed', message: plain(e) };
  }
}

/**
 * Accepts the family invite waiting on this phone (or the one named by `opts.inviteId`). Runs after sign-in.
 * Success removes the waiting token; so does an invite that is dead. A wrong email or a network failure keeps it.
 */
export async function acceptPendingInvite(api: Api, opts: AcceptOpts = {}): Promise<AcceptResult> {
  const byId = opts.inviteId !== undefined;
  const token = byId ? null : await getPendingToken('invite');
  if (!byId && !token) return { status: 'none' };
  const body = { ...(byId ? { inviteId: opts.inviteId } : { token }), ...(opts.existingChildId ? { existingChildId: opts.existingChildId } : {}) };
  return run(
    () => api<{ orgName?: string }>('/family-invites/accept', { method: 'POST', json: body }),
    () => (byId ? Promise.resolve() : clearPendingToken('invite')),
    byId ? null : 'invite',
  );
}

/** Accepts the director invite waiting on this phone: the signed-in person becomes an admin of that daycare. */
export async function acceptPendingDirectorInvite(api: Api): Promise<AcceptResult> {
  const token = await getPendingToken('director');
  if (!token) return { status: 'none' };
  return run(
    () => api<{ orgName?: string }>('/invites/director/accept', { method: 'POST', json: { token } }),
    () => clearPendingToken('director'),
    'director',
  );
}

export interface InvitePeek {
  orgName: string;
  childName: string;
  /** e.g. "p•••@gmail.com" */
  emailMasked?: string;
}

/** The same masking the server uses on the invited address, to tell whether the signed-in email is the invited one. */
export function maskEmail(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf('@');
  return at < 1 ? '•••' : `${[...e.slice(0, at)][0]}•••${e.slice(at)}`;
}

/**
 * Who the waiting invite is from and for (public; the token is the secret). null = dead (token removed) or unreachable.
 * `quiet` (with dead): the dead token came from the store's install record, so nothing should be said.
 */
export async function peekPendingInvite(api: Api): Promise<{ peek: InvitePeek | null; dead: boolean; quiet?: boolean }> {
  const token = await getPendingToken('invite');
  if (!token) return { peek: null, dead: false };
  try {
    const r = await api<{ orgName: string; childName: string; emailMasked?: string }>('/family-invites/peek', { method: 'POST', json: { token } });
    return { peek: { orgName: r.orgName, childName: r.childName, emailMasked: r.emailMasked }, dead: false };
  } catch (e) {
    if (e instanceof ApiError && e.code === 'INVITE_INVALID') {
      const quiet = await pendingTokenFromStore('invite');
      await clearPendingToken('invite');
      return quiet ? { peek: null, dead: true, quiet } : { peek: null, dead: true };
    }
    return { peek: null, dead: false };
  }
}

/** Same sentence the server uses for a wrong email, for when the app notices it first. */
export const wrongEmailCopy = (masked: string): string => `This invite was sent to ${masked}. Sign in with that email to accept it.`;
