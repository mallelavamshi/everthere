import type { NannyCreateResponse, NannyListResponse, NannySignInResponse } from '@everthere/shared';
import { api } from '../../lib/api';

const enc = encodeURIComponent;
const post = (path: string, json: unknown) => api<{ ok: true }>(path, { method: 'POST', json });

/** Parent-made nanny logins: a username and password the parent hands over. */
export const nannyApi = {
  create: (familyId: string, body: { name: string; username: string; password: string; childIds: string[] }) =>
    api<NannyCreateResponse>(`/families/${enc(familyId)}/nannies`, { method: 'POST', json: body }),
  list: (familyId: string, signal?: AbortSignal) => api<NannyListResponse>(`/families/${enc(familyId)}/nannies`, { signal }),
  resetPassword: (userId: string, password: string) => post(`/nannies/${enc(userId)}/password`, { password }),
  setChildren: (userId: string, childIds: string[]) => api<{ ok: true }>(`/nannies/${enc(userId)}/children`, { method: 'PUT', json: { childIds } }),
  remove: (userId: string) => api<{ ok: true }>(`/nannies/${enc(userId)}`, { method: 'DELETE' }),
  /** Public: no account needed yet. */
  signIn: (username: string, password: string) => api<NannySignInResponse>('/nanny/sign-in', { method: 'POST', json: { username, password } }),
};

const WORDS = 'abcdefghjkmnpqrstuvwxyz';
const DIGITS = '23456789';

/** A readable password a parent can say aloud: 12 letters and digits, no look-alike characters. */
export function generatePassword(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const pool = WORDS + DIGITS;
  const chars = Array.from(bytes, (b, i) => (i % 4 === 3 ? DIGITS[b % DIGITS.length]! : pool[b % pool.length]!));
  return chars.join('');
}

/** "Jess Rivera" becomes "jess.rivera": lowercase letters and numbers joined by dots, at most 20 characters. */
export function suggestUsername(name: string): string {
  const parts = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/\s+/)
    .map((p) => p.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean);
  return parts.join('.').slice(0, 20).replace(/\.+$/, '');
}
