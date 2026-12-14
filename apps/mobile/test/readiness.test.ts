import { describe, expect, it } from 'vitest';
import { missingForCall, readiness } from '../src/features/plan/readiness';

const profile = (over = {}) => ({ loves: [], people: [], comfortThings: [], words: [], hardThings: '', memories: [], stories: [], ...over });
const plan = (over = {}) => ({ parentTitle: 'Mom', nicknames: [], phrases: [], ...over });

describe('readiness', () => {
  it('is canCall=false with 2 loves and true with 3', () => {
    expect(readiness(profile({ loves: ['a', 'b'] }), plan(), 'Mia').canCall).toBe(false);
    expect(readiness(profile({ loves: ['a', 'b', 'c'] }), plan(), 'Mia').canCall).toBe(true);
  });
  it('needs a name and a parent title', () => {
    const p = profile({ loves: ['a', 'b', 'c'] });
    expect(readiness(p, plan(), '  ').canCall).toBe(false);
    expect(readiness(p, plan({ parentTitle: '' }), 'Mia').canCall).toBe(false);
    expect(readiness(p, null, 'Mia').canCall).toBe(false);
  });
  it('percent rounds to tens', () => {
    expect(readiness(profile(), plan()).percent).toBe(0);
    expect(readiness(profile({ loves: ['a'] }), plan()).percent).toBe(10); // 1/9 = 11%
    expect(readiness(profile({ loves: ['a'], people: ['b'] }), plan()).percent).toBe(20); // 22%
    expect(readiness(profile({ loves: ['a'], people: ['b'], words: ['c'] }), plan()).percent).toBe(30); // 33%
    const all = readiness(
      profile({ loves: ['a'], people: ['b'], comfortThings: ['c'], words: ['d'], hardThings: 'x', memories: [{}], stories: [{}] }),
      plan({ nicknames: ['n'], phrases: ['p'] }),
    );
    expect(all.percent).toBe(100);
    expect(readiness(profile({ loves: ['a'], people: ['b'], comfortThings: ['c'], words: ['d'] }), plan()).percent).toBe(40); // 44%
  });
  it('lists what is missing in plain words', () => {
    expect(missingForCall(profile({ loves: ['a'] }), plan(), 'Mia')).toEqual(['2 more things Mia loves']);
  });
});
