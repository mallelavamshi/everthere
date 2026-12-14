import { api, ApiError } from '../../lib/api';

/** R2 wants every part but the last to be the same size (and at least 5 MiB). */
export const PART_SIZE = 8 * 1024 * 1024;
export const MAX_PARTS = 30;
const PART_RETRIES = 3;
const PART_TIMEOUT_MS = 120_000;

/** What has been sent so far. Pass the same object to a second call and it carries on where it stopped. */
export interface UploadState {
  uploadId?: string;
  key?: string;
  parts: Record<number, string>;
  done?: boolean;
}

export interface UploadOptions {
  state?: UploadState;
  /** Pause before a part is tried again, multiplied by the attempt number. Tests pass 0. */
  retryDelayMs?: number;
}

export type UploadPurpose = 'avatar-video' | 'avatar-voice';

/** The upload is gone (or already finished and the answer was lost): the next try starts a fresh one. */
const resetState = (state: UploadState) => {
  state.uploadId = undefined;
  state.key = undefined;
  state.parts = {};
  state.done = false;
};
/** Only a slow or busy server is worth another try; any other 4xx will not change. */
const retryable = (e: unknown) => !(e instanceof ApiError) || e.status < 400 || e.status >= 500 || e.status === 408 || e.status === 429;

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Sends a recording to the API in 8 MiB parts and resolves with the stored key.
 * A failed part is tried again up to 3 times. If it still fails the promise rejects, and calling again with the same
 * `state` sends only what is missing.
 */
export async function uploadInParts(
  blob: Blob,
  purpose: UploadPurpose,
  contentType: string,
  onProgress: (fraction: number) => void,
  opts: UploadOptions = {},
): Promise<string> {
  const state = opts.state ?? { parts: {} };
  const type = contentType.split(';')[0]!.trim();
  if (state.done && state.key) {
    onProgress(1);
    return state.key;
  }
  const total = Math.max(1, Math.ceil(blob.size / PART_SIZE));
  if (total > MAX_PARTS) throw new Error('That recording is too long to send.');

  if (!state.uploadId) {
    const started = await api<{ uploadId: string; key: string }>('/uploads', { method: 'POST', json: { purpose, contentType: type } });
    state.uploadId = started.uploadId;
    state.key = started.key;
  }
  const id = encodeURIComponent(state.uploadId);
  const delay = opts.retryDelayMs ?? 800;
  const doneCount = () => Object.keys(state.parts).length;
  onProgress(doneCount() / total);

  for (let n = 1; n <= total; n++) {
    if (state.parts[n]) continue;
    const slice = blob.slice((n - 1) * PART_SIZE, n * PART_SIZE, type);
    for (let attempt = 0; ; attempt++) {
      try {
        const { etag } = await api<{ etag: string }>(`/uploads/${id}/parts/${n}`, {
          method: 'PUT',
          body: slice,
          headers: { 'Content-Type': 'application/octet-stream' },
          timeoutMs: PART_TIMEOUT_MS,
        });
        state.parts[n] = etag;
        break;
      } catch (e) {
        if (e instanceof ApiError && e.code === 'NOT_FOUND') {
          resetState(state);
          throw e;
        }
        if (attempt >= PART_RETRIES || !retryable(e)) throw e;
        await wait(delay * (attempt + 1));
      }
    }
    onProgress(doneCount() / total);
  }

  const parts = Array.from({ length: total }, (_, i) => ({ n: i + 1, etag: state.parts[i + 1]! }));
  let done: { key: string; size: number };
  try {
    done = await api<{ key: string; size: number }>(`/uploads/${id}/complete`, { method: 'POST', json: { parts } });
  } catch (e) {
    if (e instanceof ApiError && e.code === 'NOT_FOUND') resetState(state);
    throw e;
  }
  state.key = done.key;
  state.done = true;
  onProgress(1);
  return done.key;
}
