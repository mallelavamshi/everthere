import type { ChildProfileView, ChildProfileInput } from '@everthere/shared';
import type { Env } from '../env';

type E = Pick<Env, 'DB'>;

/** At most this many memories and stories per child. */
export const MAX_MEMORIES = 30;
export const MAX_STORIES = 5;

type ProfileRow = { loves: string; people: string; comfort_things: string; words: string; never_topics: string; hard_things: string };
type MemoryRow = { id: string; text: string; created_at: number };
type StoryRow = { id: string; title: string; body: string };

const list = (v: string | undefined): string[] => {
  try {
    const a: unknown = JSON.parse(v ?? '[]');
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

const fetchProfile = (env: E, childId: string) =>
  env.DB.prepare('SELECT loves, people, comfort_things, words, never_topics, hard_things FROM child_profile WHERE child_id = ?')
    .bind(childId)
    .first<ProfileRow>();

/** The newest memories first. */
export async function loadMemories(env: E, childId: string, limit = MAX_MEMORIES): Promise<MemoryRow[]> {
  const { results } = await env.DB
    .prepare('SELECT id, text, created_at FROM child_memory WHERE child_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .bind(childId, limit)
    .all<MemoryRow>();
  return results;
}

/** Oldest first, so the order stays stable as stories are added. */
export async function loadStories(env: E, childId: string): Promise<{ id: string; title: string; body: string }[]> {
  const { results } = await env.DB
    .prepare('SELECT id, title, body FROM child_story WHERE child_id = ? ORDER BY created_at ASC, rowid ASC')
    .bind(childId)
    .all<StoryRow>();
  return results.map((r) => ({ id: r.id, title: r.title, body: r.body }));
}

/** The parent-facing view (defaults when no profile row exists yet). */
export async function profileView(env: E, childId: string): Promise<ChildProfileView> {
  const [p, memories, stories] = await Promise.all([fetchProfile(env, childId), loadMemories(env, childId), loadStories(env, childId)]);
  return {
    loves: list(p?.loves),
    people: list(p?.people),
    comfortThings: list(p?.comfort_things),
    words: list(p?.words),
    neverTopics: list(p?.never_topics),
    hardThings: p?.hard_things ?? '',
    memories: memories.map((m) => ({ id: m.id, text: m.text, createdAt: m.created_at })),
    stories,
  };
}

/** What the call prompt needs: the profile, the newest 30 memories (newest first) and story titles. */
export async function loadProfileInput(env: E, childId: string): Promise<ChildProfileInput> {
  const v = await profileView(env, childId);
  return {
    loves: v.loves,
    people: v.people,
    comfortThings: v.comfortThings,
    words: v.words,
    neverTopics: v.neverTopics,
    hardThings: v.hardThings || undefined,
    memories: v.memories.map((m) => m.text),
    storyTitles: v.stories.map((s) => s.title),
  };
}
