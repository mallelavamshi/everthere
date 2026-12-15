import { useQuery } from '@tanstack/react-query';
import type { StaffRole } from '@everthere/shared';

export const NETWORK_MESSAGE = "Couldn't reach the server. Check your connection and try again.";

/** An error from the owner API: the server's code and plain message, plus the HTTP status. */
export class ApiError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

/** Sends the request and returns the response, or throws an ApiError for a network failure, an ended session or an error reply. */
async function send(path: string, init: { method?: string; body?: unknown }): Promise<Response> {
  let res: Response;
  const method = init.method ?? 'GET';
  try {
    res = await fetch(path.startsWith('/owner-api') ? path : `/owner-api${path}`, {
      method,
      credentials: 'same-origin',
      redirect: 'manual',
      // Every change says it is JSON, even with no body: the API refuses changes that don't (a cross-site form can't).
      headers: method === 'GET' && init.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError('NETWORK', NETWORK_MESSAGE, 0);
  }
  // A redirect (e.g. to the Access sign-in page after the session ends) comes back opaque with status 0.
  if (res.type === 'opaqueredirect' || res.status === 0) {
    throw new ApiError('SESSION_ENDED', 'Your session has ended. Reload the page to sign in again.', 0);
  }
  if (!res.ok) {
    let code = 'ERROR';
    let message = 'Something went wrong. Please try again.';
    try {
      const j = (await res.json()) as { error?: { code?: string; message?: string } };
      if (j.error?.code) code = j.error.code;
      if (j.error?.message) message = j.error.message;
    } catch {
      /* not JSON: keep the generic message */
    }
    throw new ApiError(code, message, res.status);
  }
  return res;
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await send(path, init);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** A POST whose answer is a file (e.g. a data export): the bytes, and the file name the server suggested, if any. */
export async function apiDownload(path: string, body: unknown): Promise<{ blob: Blob; filename: string | null }> {
  const res = await send(path, { method: 'POST', body });
  const m = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '');
  return { blob: await res.blob(), filename: m?.[1] ?? null };
}

export type Me = { email: string; role: StaffRole };

export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: () => api<Me>('/owner-api/me'),
    retry: (count, err) => !(err instanceof ApiError) && count < 2,
    staleTime: 5 * 60_000,
  });
}
