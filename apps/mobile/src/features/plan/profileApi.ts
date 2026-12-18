import type { ChildProfileView } from '@everthere/shared';
import { api } from '../../lib/api';

export type ProfileFields = Pick<ChildProfileView, 'loves' | 'people' | 'comfortThings' | 'words' | 'neverTopics' | 'hardThings'>;
export type Story = ChildProfileView['stories'][number];

export const PROFILE_LIMITS = { loves: 12, people: 12, words: 12, comfortThings: 8, neverTopics: 12, item: 40, longItem: 60, hardThings: 300, memory: 300, memories: 30, storyTitle: 60, storyBody: 3000, stories: 5 } as const;

const base = (childId: string) => `/children/${encodeURIComponent(childId)}`;
const enc = encodeURIComponent;

export const fetchProfile = (childId: string, signal?: AbortSignal) => api<ChildProfileView>(`${base(childId)}/profile`, { signal });
/** FULL REPLACE: always send every field. */
export const putProfile = (childId: string, body: ProfileFields) => api<unknown>(`${base(childId)}/profile`, { method: 'PUT', json: body });
export const addMemory = (childId: string, text: string) => api<unknown>(`${base(childId)}/memories`, { method: 'POST', json: { text } });
export const removeMemory = (childId: string, id: string) => api<unknown>(`${base(childId)}/memories/${enc(id)}`, { method: 'DELETE' });
export const addStory = (childId: string, title: string, body: string) => api<unknown>(`${base(childId)}/stories`, { method: 'POST', json: { title, body } });
export const putStory = (childId: string, id: string, title: string, body: string) => api<unknown>(`${base(childId)}/stories/${enc(id)}`, { method: 'PUT', json: { title, body } });
export const removeStory = (childId: string, id: string) => api<unknown>(`${base(childId)}/stories/${enc(id)}`, { method: 'DELETE' });
