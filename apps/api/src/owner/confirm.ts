import { apiError } from '../http';

/** Typed confirmation: strings compare trimmed and case-insensitive, numbers exactly. */
export function requireConfirm(given: unknown, expected: string | number): void {
  const ok =
    typeof expected === 'number'
      ? given === expected
      : typeof given === 'string' && given.trim().toLowerCase() === expected.trim().toLowerCase();
  if (!ok) throw apiError('CONFIRM_REQUIRED', 'Type the confirmation text exactly to continue');
}
