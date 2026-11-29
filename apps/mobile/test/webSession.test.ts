import { describe, expect, it } from 'vitest';
import { finishWebVisitReset, noteWebVisit, takeFreshWebVisit } from '../src/lib/webSession';

const memStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('web demo resets on a new visit (closing the tab signs the demo out)', () => {
  it('the first load in a tab is a new visit, once; a reload after the reset is not', () => {
    const tab = memStore();
    expect(noteWebVisit(false, tab)).toBe(true);
    expect(takeFreshWebVisit()).toBe(true);
    expect(takeFreshWebVisit()).toBe(false);
    finishWebVisitReset();
    // Reload: sessionStorage survives in the same tab.
    expect(noteWebVisit(false, tab)).toBe(false);
    expect(takeFreshWebVisit()).toBe(false);
  });
  it('a reload before the reset finished resets again', () => {
    const tab = memStore();
    noteWebVisit(false, tab);
    expect(takeFreshWebVisit()).toBe(true);
    // The page reloads before finishWebVisitReset() ran.
    expect(noteWebVisit(false, tab)).toBe(true);
  });
  it('a new tab (or reopening the browser) is a new visit again', () => {
    noteWebVisit(false, memStore());
    expect(takeFreshWebVisit()).toBe(true);
  });
  it('never resets the Android or iPhone app', () => {
    expect(noteWebVisit(true, memStore())).toBe(false);
    expect(takeFreshWebVisit()).toBe(false);
  });
  it('never resets when the browser blocks storage', () => {
    expect(noteWebVisit(false, null)).toBe(false);
    const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => {} };
    expect(noteWebVisit(false, broken)).toBe(false);
    expect(takeFreshWebVisit()).toBe(false);
  });
});
