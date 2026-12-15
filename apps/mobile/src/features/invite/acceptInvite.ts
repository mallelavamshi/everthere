import { ApiError, friendlyMessage, type ApiInit } from '../../lib/api';
import { technical } from '../../lib/technical';
import { clearPendingToken, getPendingToken } from './pendingInvite';

type Api = <T = unknown>(path: string, init?: ApiInit) => Promise<T>;

export const EXPIRED_COPY = 'This invite has expired. Ask the daycare to send a new one.';
export const EXPIRED_DIRECTOR_COPY = 'This invite has expired. Ask for a new one.';

export type AcceptResult =
  | { status: 'none' }
  | { status: 'accepted'; orgName: string }
  /** The invite is dead; the waiting token is gone. */
  | { status: 'expired' }
  /** Signed in with the wrong email; `message` already names the masked address. The token is kept. */
  | { status: 'wrong_email'; message: string }
  /** Couldn't reach us; the token is kept and the next resume tries again. */
  | { status: 'retry' }
  | { status: 'failed'; message: string };

export interface AcceptOpts {
  /** Attach the daycare to this child instead of adding the invited child. */
  existingChildId?: string;
  /** The safety-net prompt: accept this invite by its id, not by a waiting token. */
  inviteId?: string;
}

/** The server's own wording when it is plain English; otherwise our plain fallback for the code. */
const plain = (e: ApiError): string => {
  const m = (e.message ?? '').trim();
  return m && !technical(m) ? m : friendlyMessage(e.code);
};

async function run(call: () => Promise<{ orgName?: string }>, token: () => Promise<void>): Promise<AcceptResult> {
  try {
    const out = await call();
    await token();
    return { status: 'accepted', orgName: typeof out?.orgName === 'string' ? out.orgName : '' };
  } catch (e) {
    if (!(e instanceof ApiError)) return { status: 'retry' };
    if (e.code === 'INVITE_INVALID') {
      await token();
      return { status: 'expired' };
    }
    if (e.code === 'INVITE_WRONG_EMAIL') return { status: 'wrong_email', message: plain(e) };
    if (e.code === 'NETWORK' || e.code === 'RESTING' || e.code === 'RATE_LIMITED' || e.code === 'INTERNAL' || e.code === 'UNAUTHENTICATED') return { status: 'retry' };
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
  );
}

/** Accepts the director invite waiting on this phone: the signed-in person becomes an admin of that daycare. */
export async function acceptPendingDirectorInvite(api: Api): Promise<AcceptResult> {
  const token = await getPendingToken('director');
  if (!token) return { status: 'none' };
  return run(
    () => api<{ orgName?: string }>('/invites/director/accept', { method: 'POST', json: { token } }),
    () => clearPendingToken('director'),
  );
}

export interface InvitePeek {
  orgName: string;
  childName: string;
}

/** Who the waiting invite is from and for (public; the token is the secret). null = dead (token removed) or unreachable. */
export async function peekPendingInvite(api: Api): Promise<{ peek: InvitePeek | null; dead: boolean }> {
  const token = await getPendingToken('invite');
  if (!token) return { peek: null, dead: false };
  try {
    const r = await api<{ orgName: string; childName: string }>('/family-invites/peek', { method: 'POST', json: { token } });
    return { peek: { orgName: r.orgName, childName: r.childName }, dead: false };
  } catch (e) {
    if (e instanceof ApiError && e.code === 'INVITE_INVALID') {
      await clearPendingToken('invite');
      return { peek: null, dead: true };
    }
    return { peek: null, dead: false };
  }
}
