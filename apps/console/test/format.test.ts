import { describe, it, expect } from 'vitest';
import { money, duration, relativeTime } from '../src/ui/format';

describe('format', () => {
  it('formats money, including negatives and zero', () => {
    expect(money(123456)).toBe('$1,234.56');
    expect(money(0)).toBe('$0.00');
    expect(money(-250)).toBe('-$2.50');
  });
  it('formats durations and rounds to the nearest minute', () => {
    expect(duration(45)).toBe('45 sec');
    expect(duration(60)).toBe('1 min');
    expect(duration(89)).toBe('1 min');
    expect(duration(90)).toBe('2 min');
    expect(duration(720)).toBe('12 min');
    expect(duration(3600)).toBe('1 hr');
    expect(duration(5400)).toBe('1 hr 30 min');
  });
  it('formats relative time at the boundaries', () => {
    const now = 1_000_000_000;
    expect(relativeTime(now - 44_000, now)).toBe('just now');
    expect(relativeTime(now - 45_000, now)).toBe('just now');
    expect(relativeTime(now - 60_000, now)).toBe('1 min ago');
    expect(relativeTime(now - 3_600_000, now)).toBe('1 hour ago');
    expect(relativeTime(now - 7_200_000, now)).toBe('2 hours ago');
    expect(relativeTime(now - 86_400_000, now)).toBe('1 day ago');
    expect(relativeTime(now + 5_000, now)).toBe('in the future');
  });
});
