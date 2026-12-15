import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';

const calls: { url: string; init: RequestInit }[] = [];
afterEach(() => {
  calls.length = 0;
  vi.unstubAllGlobals();
});
const stub = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }))),
  );
const contentType = (i: number) => new Headers(calls[i]!.init.headers).get('Content-Type');

describe('api client', () => {
  it('marks every change as JSON, even one with no body; plain reads carry no content type', async () => {
    stub();
    await api('/owner-api/owner/families/f1/suspend', { method: 'POST', body: { reason: 'abcde' } });
    await api('/owner-api/owner/something', { method: 'POST' });
    await api('/owner-api/owner/staff/x', { method: 'DELETE' });
    await api('/owner-api/owner/me');
    expect([0, 1, 2, 3].map(contentType)).toEqual(['application/json', 'application/json', 'application/json', null]);
    expect(calls[0]!.init.body).toBe('{"reason":"abcde"}');
  });
});
