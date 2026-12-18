import { api } from '../../lib/api';

export interface RulesView {
  maxCallMin: 5 | 10 | 15;
  callsPerDay: number | null;
  /** 'HH:MM', both set or both null. */
  quietStart: string | null;
  quietEnd: string | null;
  notifyOnStart: boolean;
}

export const CALL_LENGTHS = [5, 10, 15] as const;
export const CALLS_PER_DAY = [1, 2, 3, 4, 5] as const;
export const DEFAULT_QUIET = { start: '20:00', end: '07:00' } as const;

const base = (childId: string) => `/children/${encodeURIComponent(childId)}/rules`;

export const fetchRules = (childId: string, signal?: AbortSignal) => api<RulesView>(base(childId), { signal });
/** FULL REPLACE: always send every field. Parents only. */
export const putRules = (childId: string, body: RulesView) => api<unknown>(base(childId), { method: 'PUT', json: body });

/** "Report this reply": tells the team about one line the avatar said. Parents only. */
export const reportReply = (sessionId: string, quote: string, note?: string) =>
  api<unknown>(`/sessions/${encodeURIComponent(sessionId)}/report`, {
    method: 'POST',
    json: { quote: quote.slice(0, 1000), ...(note?.trim() ? { note: note.trim().slice(0, 500) } : {}) },
  });

/** '20:00' -> '8:00 PM'. */
export function timeLabel(hhmm: string): string {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
