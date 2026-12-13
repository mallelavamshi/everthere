import { Hono } from 'hono';
import { MemoryBody, ProfileBody, StoryBody } from '@everthere/shared';
import type { AppEnv } from '../env';
import { apiError, readJson } from '../http';
import { isParentOf } from '../auth/access';
import { forbidDemo } from '../auth/demo';
import { newId } from '../lib/ids';
import { MAX_MEMORIES, MAX_STORIES, profileView } from '../services/profile';

/** Parents only; a nanny, another family or a stranger all get NOT_FOUND (no existence leak). */
async function parentOr404(c: { env: AppEnv['Bindings']; var: AppEnv['Variables']; req: { param(k: string): string } }): Promise<string> {
  const childId = c.req.param('id');
  if (!(await isParentOf(c.env, c.var.userId, childId))) throw apiError('NOT_FOUND', 'Child not found');
  return childId;
}

export const profileRoutes = new Hono<AppEnv>();

profileRoutes.get('/children/:id/profile', async (c) => {
  const childId = await parentOr404(c);
  return c.json(await profileView(c.env, childId));
});

profileRoutes.put('/children/:id/profile', forbidDemo, async (c) => {
  const childId = await parentOr404(c);
  const b = ProfileBody.parse(await readJson(c));
  await c.env.DB
    .prepare(
      `INSERT INTO child_profile (child_id, loves, people, comfort_things, words, never_topics, hard_things, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (child_id) DO UPDATE SET loves = excluded.loves, people = excluded.people,
         comfort_things = excluded.comfort_things, words = excluded.words, never_topics = excluded.never_topics,
         hard_things = excluded.hard_things, updated_at = excluded.updated_at`,
    )
    .bind(
      childId, JSON.stringify(b.loves), JSON.stringify(b.people), JSON.stringify(b.comfortThings),
      JSON.stringify(b.words), JSON.stringify(b.neverTopics), b.hardThings, Date.now(),
    )
    .run();
  return c.json(await profileView(c.env, childId));
});

profileRoutes.post('/children/:id/memories', forbidDemo, async (c) => {
  const childId = await parentOr404(c);
  const b = MemoryBody.parse(await readJson(c));
  const id = newId();
  // One statement: the insert only happens while the child has fewer than the cap (no race past 30).
  const r = await c.env.DB
    .prepare(
      `INSERT INTO child_memory (id, child_id, text, created_by, created_at)
       SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM child_memory WHERE child_id = ?) < ?`,
    )
    .bind(id, childId, b.text, c.var.userId, Date.now(), childId, MAX_MEMORIES)
    .run();
  if (!r.meta.changes) throw apiError('INVALID', `Up to ${MAX_MEMORIES} memories. Remove one to add another.`);
  return c.json({ id });
});

profileRoutes.delete('/children/:id/memories/:memoryId', forbidDemo, async (c) => {
  const childId = await parentOr404(c);
  const r = await c.env.DB.prepare('DELETE FROM child_memory WHERE id = ? AND child_id = ?').bind(c.req.param('memoryId'), childId).run();
  if (!r.meta.changes) throw apiError('NOT_FOUND', 'Memory not found');
  return c.json({ ok: true });
});

profileRoutes.post('/children/:id/stories', forbidDemo, async (c) => {
  const childId = await parentOr404(c);
  const b = StoryBody.parse(await readJson(c));
  const id = newId();
  const r = await c.env.DB
    .prepare(
      `INSERT INTO child_story (id, child_id, title, body, created_by, created_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM child_story WHERE child_id = ?) < ?`,
    )
    .bind(id, childId, b.title, b.body, c.var.userId, Date.now(), childId, MAX_STORIES)
    .run();
  if (!r.meta.changes) throw apiError('INVALID', `Up to ${MAX_STORIES} stories. Remove one to add another.`);
  return c.json({ id });
});

profileRoutes.put('/children/:id/stories/:storyId', forbidDemo, async (c) => {
  const childId = await parentOr404(c);
  const b = StoryBody.parse(await readJson(c));
  const r = await c.env.DB
    .prepare('UPDATE child_story SET title = ?, body = ? WHERE id = ? AND child_id = ?')
    .bind(b.title, b.body, c.req.param('storyId'), childId)
    .run();
  if (!r.meta.changes) throw apiError('NOT_FOUND', 'Story not found');
  return c.json({ id: c.req.param('storyId') });
});

profileRoutes.delete('/children/:id/stories/:storyId', forbidDemo, async (c) => {
  const childId = await parentOr404(c);
  const r = await c.env.DB.prepare('DELETE FROM child_story WHERE id = ? AND child_id = ?').bind(c.req.param('storyId'), childId).run();
  if (!r.meta.changes) throw apiError('NOT_FOUND', 'Story not found');
  return c.json({ ok: true });
});
