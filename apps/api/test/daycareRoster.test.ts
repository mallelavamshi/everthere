// End to end on the production stack: what a daycare's roster shows after the real flows (registration, owner
// approval, first classroom, emailed invite, accept). No enrollment rows are seeded by hand here.
import { describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import type { Env } from '../src/env';
import { createOwnerApp } from '../src/owner/app';
import type { EmailMessage, EmailSender } from '../src/services/email';
import { authAs, makeAppFor, seedRows } from './helpers';

const NOW = Date.now();
const DAY = 86_400_000;
const BOSS = 'boss@roster.test';
const prod: Env = { ...env, DEMO_ENABLED: '0', BILLING_ENABLED: '1', OWNER_EMAILS: BOSS, APP_LINK_HOST: 'app.everthere.test' };
type Json = Record<string, any>;
type Tile = { enrollmentId: string; childId?: string; name: string; status: string; demo?: boolean; planEnded?: boolean };

const json = async (res: Response) => (await res.json()) as Json;
const q = <T = Json>(sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b).all<T>().then((r) => r.results);

const sent: EmailMessage[] = [];
const fakeEmail: EmailSender = { send: vi.fn(async (m: EmailMessage) => void sent.push(m)) };
const verified: Record<string, string> = {};
const api = (method: string, path: string, user: string, body?: unknown) =>
  makeAppFor(
    prod,
    path,
    { method, headers: { ...authAs(user), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) },
    { email: fakeEmail, fetchVerifiedEmail: async (id: string) => verified[id] ?? null },
  );
const ownerApp = createOwnerApp({ verify: async (t) => ({ email: t }), email: fakeEmail, push: (async () => {}) as never, fetchVerifiedEmail: async () => null });
const owner = (method: string, path: string, body: unknown) =>
  ownerApp.request(path, { method, headers: { 'Cf-Access-Jwt-Assertion': BOSS, 'content-type': 'application/json' }, body: JSON.stringify(body) }, prod);
const TOKEN_IN_TEXT = /\/i\/([A-Za-z0-9_-]{43})(?=\s|$)/;
const users = (...ids: string[]) => seedRows(env, { user: ids.map((id) => ({ id, name: `N ${id}`, email: `${id}@x`, created_at: NOW })) });

const roster = async (orgId: string, user: string) => (await json(await api('GET', `/api/orgs/${orgId}/roster`, user))).tiles as Tile[];
const dashboard = async (orgId: string, user: string) => json(await api('GET', `/api/orgs/${orgId}/dashboard`, user));

/** A director registers a daycare, the owner approves it, and the director makes the first classroom. */
async function approvedDaycare(p: string) {
  await users(`${p}dir`);
  await seedRows(env, { demo_avatar: [{ id: `${p}lib`, napster_agent_id: `${p}ag`, parent_title: 'Mommy', added_at: 1 }] });
  const reg = await api('POST', '/api/orgs', `${p}dir`, {
    name: `Daycare ${p}`, address: '1 Oak St', timezone: 'America/Chicago', licenceNumber: 'L-1', state: 'TX', phone: '555-0100', directorName: 'Dee',
  });
  expect(reg.status).toBe(201);
  const orgId = (await json(reg)).id as string;
  expect((await owner('POST', `/owner/daycares/${orgId}/approve`, { reason: 'Licence checked' })).status).toBe(200);
  const room = await api('POST', `/api/orgs/${orgId}/classrooms`, `${p}dir`, { name: 'Sunflowers', emoji: 'x' });
  expect(room.status).toBe(201);
  return { orgId, director: `${p}dir`, classroomId: (await json(room)).id as string };
}

/** The director invites `email` for `childName`; returns the token read from the email. */
async function invite(o: { orgId: string; director: string; classroomId: string }, email: string, childName: string) {
  sent.length = 0;
  const res = await api('POST', `/api/orgs/${o.orgId}/family-invites`, o.director, { email, childName, classroomId: o.classroomId });
  expect(res.status).toBe(201);
  return TOKEN_IN_TEXT.exec(sent.find((m) => m.to === email)!.text)![1]!;
}

describe('daycare roster on production', () => {
  it('the first classroom puts the demo child on the roster, labelled Demo, once', async () => {
    const o = await approvedDaycare('dr1');
    const tiles = await roster(o.orgId, o.director);
    expect(tiles).toEqual([expect.objectContaining({ childId: `demo-child-${o.orgId}`, name: 'Demo child', status: 'ready', demo: true })]);
    // Making a second classroom (or any later demo repair) never adds a second demo tile.
    expect((await api('POST', `/api/orgs/${o.orgId}/classrooms`, o.director, { name: 'Bees', emoji: 'y' })).status).toBe(201);
    expect((await owner('POST', `/owner/daycares/${o.orgId}/demo-setup`, { reason: 'Trying the demo again' })).status).toBe(200);
    expect(await q('SELECT status, child_id FROM enrollment WHERE org_id = ?', o.orgId)).toEqual([{ status: 'linked', child_id: `demo-child-${o.orgId}` }]);
    // The director's list shows it too, and the dashboard counts what the roster shows as ready.
    expect((await json(await api('GET', `/api/orgs/${o.orgId}/enrollments`, o.director))).enrollments.map((e: Json) => e.childName)).toEqual(['Demo child']);
    expect((await dashboard(o.orgId, o.director)).readyCount).toBe(1);
  });

  it('an emailed invite, accepted and paid for, puts the child on the roster', async () => {
    const o = await approvedDaycare('dr2');
    const token = await invite(o, 'mum@dr2.test', 'Mia');
    await users('dr2p');
    verified.dr2p = 'mum@dr2.test';
    const acc = await api('POST', '/api/family-invites/accept', 'dr2p', { token });
    expect(acc.status).toBe(200);
    const { childId, familyId } = await json(acc);
    expect(await q('SELECT classroom_id, child_name, child_id, status FROM enrollment WHERE org_id = ? AND child_id = ?', o.orgId, childId)).toEqual([
      { classroom_id: o.classroomId, child_name: 'Mia', child_id: childId, status: 'linked' },
    ]);

    // Joined but not paying yet: hidden on the roster (billing on), and not counted.
    expect((await roster(o.orgId, o.director)).map((t) => t.name)).toEqual(['Demo child']);
    // The family pays and makes their avatar: the child is on the roster and ready, and the dashboard agrees.
    await seedRows(env, {
      family_subscription: [{ family_id: familyId, status: 'active', is_trial: 0, sub_started_at: NOW - DAY, period_end: NOW + 20 * DAY, updated_at: NOW }],
      avatar: [{ id: 'dr2av', user_id: 'dr2p', status: 'approved', created_at: NOW }],
    });
    const tiles = await roster(o.orgId, o.director);
    expect(tiles.map((t) => [t.name, t.status, t.demo === true])).toEqual([
      ['Demo child', 'ready', true],
      ['Mia', 'ready', false],
    ]);
    const dash = await dashboard(o.orgId, o.director);
    expect(dash.readyCount).toBe(tiles.filter((t) => t.status === 'ready' && !t.planEnded).length);
    expect(dash.readyCount).toBe(2);
  });

  it('a second invite accepted for the same child adds no second tile; unlinking the daycare removes it', async () => {
    const o = await approvedDaycare('dr3');
    await users('dr3p');
    verified.dr3p = 'dad@dr3.test';
    const first = await json(await api('POST', '/api/family-invites/accept', 'dr3p', { token: await invite(o, 'dad@dr3.test', 'Leo') }));
    const again = await api('POST', '/api/family-invites/accept', 'dr3p', { token: await invite(o, 'dad@dr3.test', 'Leo'), existingChildId: first.childId });
    expect(again.status).toBe(200);
    expect(await q('SELECT COUNT(*) AS n FROM enrollment WHERE org_id = ? AND child_id = ?', o.orgId, first.childId)).toEqual([{ n: 1 }]);

    // The parent removes the daycare: no "invite sent" ghost is left behind.
    const [cn] = await q<{ id: string }>(`SELECT id FROM connection WHERE child_id = ? AND kind = 'daycare'`, first.childId);
    expect((await api('DELETE', `/api/children/${first.childId}/caregivers/${cn!.id}`, 'dr3p')).status).toBe(200);
    expect(await q('SELECT id FROM enrollment WHERE org_id = ? AND child_id IS NOT ? ', o.orgId, `demo-child-${o.orgId}`)).toEqual([]);
  });

  it('the dashboard counts the same children as the roster when billing is off', async () => {
    const o = await approvedDaycare('dr4');
    await users('dr4p');
    verified.dr4p = 'p@dr4.test';
    await api('POST', '/api/family-invites/accept', 'dr4p', { token: await invite(o, 'p@dr4.test', 'Ivy') });
    await seedRows(env, { avatar: [{ id: 'dr4av', user_id: 'dr4p', status: 'approved', created_at: NOW }] });
    const off: Env = { ...prod, BILLING_ENABLED: '0' };
    const get = async (path: string) => json(await makeAppFor(off, path, { headers: authAs(o.director) }));
    const tiles = (await get(`/api/orgs/${o.orgId}/roster`)).tiles as Tile[];
    expect(tiles.map((t) => t.name).sort()).toEqual(['Demo child', 'Ivy']);
    expect((await get(`/api/orgs/${o.orgId}/dashboard`)).readyCount).toBe(tiles.filter((t) => t.status === 'ready').length);
  });
});
