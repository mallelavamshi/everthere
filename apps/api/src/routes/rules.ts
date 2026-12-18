import { Hono } from 'hono';
import { RulesBody, type ChildRulesView } from '@everthere/shared';
import type { AppEnv } from '../env';
import { apiError, readJson } from '../http';
import { isParentOf } from '../auth/access';
import { loadRules, saveRules } from '../services/rules';

export const rulesRoutes = new Hono<AppEnv>();

/** Parents only (demo users included); a nanny, another family or a stranger gets NOT_FOUND. */
async function parentOr404(c: { env: AppEnv['Bindings']; var: AppEnv['Variables']; req: { param(k: string): string } }): Promise<string> {
  const childId = c.req.param('id');
  if (!(await isParentOf(c.env, c.var.userId, childId))) throw apiError('NOT_FOUND', 'Child not found');
  return childId;
}

rulesRoutes.get('/children/:id/rules', async (c) => c.json(await loadRules(c.env, await parentOr404(c))));

rulesRoutes.put('/children/:id/rules', async (c) => {
  const childId = await parentOr404(c);
  const b = RulesBody.parse(await readJson(c)) as ChildRulesView;
  await saveRules(c.env, childId, b);
  return c.json(await loadRules(c.env, childId));
});
