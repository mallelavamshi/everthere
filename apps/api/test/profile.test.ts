import { describe, it, expect } from 'vitest';
import { makeApp, authAs, seedRows } from './helpers';

const { env, request } = makeApp();
const NOW = Date.now();
const j = (user: string, method: string, body?: unknown): RequestInit => ({
  method,
  headers: { ...authAs(user), 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const errCode = async (res: Response) => ((await res.json()) as { error?: { code: string } }).error?.code;

async function world(p: string) {
  await seedRows(env, {
    user: [`${p}m`, `${p}d`, `${p}n`, `${p}x`].map((id) => ({ id, name: id, email: `${id}@x`, created_at: NOW })),
    family: [{ id: `${p}f`, created_at: NOW }, { id: `${p}f2`, created_at: NOW }],
    family_member: [
      { family_id: `${p}f`, user_id: `${p}m`, role: 'parent' },
      { family_id: `${p}f`, user_id: `${p}d`, role: 'parent' },
      { family_id: `${p}f2`, user_id: `${p}x`, role: 'parent' },
    ],
    child: [{ id: `${p}c`, family_id: `${p}f`, name: 'Kid' }],
    connection: [{ id: `${p}cn`, child_id: `${p}c`, kind: 'home', caregiver_user_id: `${p}n`, transcript_access: 0 }],
    nanny_login: [
      { user_id: `${p}n`, family_id: `${p}f`, username: `${p}nan`, username_lc: `${p}nan`, password_hash: 'x', created_by: `${p}m`, created_at: NOW },
    ],
  });
}
const base = (p: string) => `/api/children/${p}c`;

describe('child profile', () => {
  it('either parent can edit the profile; the other parent sees the change', async () => {
    await world('a1');
    const empty = await (await request(`${base('a1')}/profile`, { headers: authAs('a1m') })).json();
    expect(empty).toEqual({ loves: [], people: [], comfortThings: [], words: [], neverTopics: [], hardThings: '', memories: [], stories: [] });
    const put = await request(
      `${base('a1')}/profile`,
      j('a1m', 'PUT', { loves: [' trains ', '', 'bunnies'], people: ['Nana'], comfortThings: ['blue blanket'], words: ['bubba'], neverTopics: ['dentist'], hardThings: ' naps ' }),
    );
    expect(put.status).toBe(200);
    const put2 = await request(`${base('a1')}/profile`, j('a1d', 'PUT', { loves: ['trains'], hardThings: 'bedtime' }));
    expect(put2.status).toBe(200);
    const got = await (await request(`${base('a1')}/profile`, { headers: authAs('a1m') })).json();
    expect(got).toMatchObject({ loves: ['trains'], people: [], hardThings: 'bedtime' });
    const mem = await request(`${base('a1')}/memories`, j('a1d', 'POST', { text: 'We saw a train' }));
    expect(mem.status).toBe(200);
    const seen = (await (await request(`${base('a1')}/profile`, { headers: authAs('a1m') })).json()) as { memories: { text: string }[] };
    expect(seen.memories.map((m) => m.text)).toEqual(['We saw a train']);
  });

  it('trims and drops empty list items; enforces the limits', async () => {
    await world('a2');
    const ok = await request(`${base('a2')}/profile`, j('a2m', 'PUT', { loves: ['  a  ', '  '], hardThings: '' }));
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { loves: string[] }).loves).toEqual(['a']);
    const bad = [
      { loves: Array(13).fill('a') },
      { loves: ['x'.repeat(41)] },
      { people: ['x'.repeat(41)] },
      { words: ['x'.repeat(61)] },
      { comfortThings: Array(9).fill('a') },
      { comfortThings: ['x'.repeat(61)] },
      { neverTopics: ['x'.repeat(41)] },
      { hardThings: 'x'.repeat(301) },
    ];
    for (const b of bad) expect((await request(`${base('a2')}/profile`, j('a2m', 'PUT', b))).status, JSON.stringify(b).slice(0, 40)).toBe(400);
  });

  it('nanny gets NOT_FOUND on GET and PUT profile; so does another family', async () => {
    await world('a3');
    for (const u of ['a3n', 'a3x']) {
      const g = await request(`${base('a3')}/profile`, { headers: authAs(u) });
      expect(g.status).toBe(404);
      expect(await errCode(g)).toBe('NOT_FOUND');
      const p = await request(`${base('a3')}/profile`, j(u, 'PUT', { loves: ['x'] }));
      expect(await errCode(p)).toBe('NOT_FOUND');
      expect(await errCode(await request(`${base('a3')}/memories`, j(u, 'POST', { text: 'x' })))).toBe('NOT_FOUND');
      expect(await errCode(await request(`${base('a3')}/stories`, j(u, 'POST', { title: 't', body: 'b' })))).toBe('NOT_FOUND');
    }
  });

  it('31st memory refused; 6th story refused', async () => {
    await world('a4');
    for (let i = 0; i < 30; i++) expect((await request(`${base('a4')}/memories`, j('a4m', 'POST', { text: `m${i}` }))).status).toBe(200);
    const r = await request(`${base('a4')}/memories`, j('a4m', 'POST', { text: 'one too many' }));
    expect(r.status).toBe(400);
    expect(await errCode(r)).toBe('INVALID');
    for (let i = 0; i < 5; i++) expect((await request(`${base('a4')}/stories`, j('a4m', 'POST', { title: `t${i}`, body: 'once upon' }))).status).toBe(200);
    const s = await request(`${base('a4')}/stories`, j('a4m', 'POST', { title: 'sixth', body: 'b' }));
    expect(await errCode(s)).toBe('INVALID');
  });

  it('memories list newest first; delete works and is scoped to the child', async () => {
    await world('a5');
    await world('a6');
    const a = (await (await request(`${base('a5')}/memories`, j('a5m', 'POST', { text: 'first' }))).json()) as { id: string };
    await new Promise((r) => setTimeout(r, 3));
    await request(`${base('a5')}/memories`, j('a5m', 'POST', { text: 'second' }));
    const list = (await (await request(`${base('a5')}/profile`, { headers: authAs('a5m') })).json()) as { memories: { id: string; text: string }[] };
    expect(list.memories.map((m) => m.text)).toEqual(['second', 'first']);
    // another family's parent can't delete it through their own child
    expect((await request(`${base('a6')}/memories/${a.id}`, j('a6m', 'DELETE'))).status).toBe(404);
    expect((await request(`${base('a5')}/memories/${a.id}`, j('a5d', 'DELETE'))).status).toBe(200);
    const after = (await (await request(`${base('a5')}/profile`, { headers: authAs('a5m') })).json()) as { memories: unknown[] };
    expect(after.memories).toHaveLength(1);
  });

  it('stories: create, edit, delete; validates bounds', async () => {
    await world('a7');
    const bad = await request(`${base('a7')}/stories`, j('a7m', 'POST', { title: 'x'.repeat(61), body: 'b' }));
    expect(bad.status).toBe(400);
    expect((await request(`${base('a7')}/stories`, j('a7m', 'POST', { title: 't', body: 'x'.repeat(3001) }))).status).toBe(400);
    const made = (await (await request(`${base('a7')}/stories`, j('a7m', 'POST', { title: 'Bear', body: 'A bear.' }))).json()) as { id: string };
    expect((await request(`${base('a7')}/stories/${made.id}`, j('a7d', 'PUT', { title: 'Bear 2', body: 'Two bears.' }))).status).toBe(200);
    let prof = (await (await request(`${base('a7')}/profile`, { headers: authAs('a7m') })).json()) as { stories: { id: string; title: string; body: string }[] };
    expect(prof.stories).toEqual([{ id: made.id, title: 'Bear 2', body: 'Two bears.' }]);
    expect((await request(`${base('a7')}/stories/nope`, j('a7m', 'PUT', { title: 't', body: 'b' }))).status).toBe(404);
    expect((await request(`${base('a7')}/stories/${made.id}`, j('a7m', 'DELETE'))).status).toBe(200);
    prof = (await (await request(`${base('a7')}/profile`, { headers: authAs('a7m') })).json()) as typeof prof;
    expect(prof.stories).toEqual([]);
  });
});
