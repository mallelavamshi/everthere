import { describe, it, expect } from 'vitest';
import { makeApp, makeAppFor } from './helpers';

const { env } = makeApp();

describe('owner-dev mount (local development only)', () => {
  it('is 404 without OWNER_DEV_EMAIL', async () => {
    const res = await makeAppFor({ ...env, OWNER_DEV_EMAIL: '', ACCESS_TEAM_DOMAIN: '' }, '/owner-dev/me');
    expect(res.status).toBe(404);
  });

  it('is 404 when OWNER_DEV_EMAIL is set but Access is configured', async () => {
    const res = await makeAppFor({ ...env, OWNER_DEV_EMAIL: 'dev@test.local', ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com' }, '/owner-dev/me');
    expect(res.status).toBe(404);
  });

  it('serves /owner-dev/me as the dev owner when only OWNER_DEV_EMAIL is set', async () => {
    const res = await makeAppFor({ ...env, OWNER_DEV_EMAIL: 'Dev@Test.local', ACCESS_TEAM_DOMAIN: '' }, '/owner-dev/me');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: 'dev@test.local', role: 'owner' });
  });
});
