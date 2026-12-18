import type { ChildProfileView, PlanView } from '@everthere/shared';

type ProfileLike = Pick<ChildProfileView, 'loves' | 'people' | 'comfortThings' | 'words' | 'hardThings' | 'memories' | 'stories'>;
type PlanLike = Pick<PlanView, 'parentTitle' | 'nicknames' | 'phrases'>;

export const MIN_LOVES = 3;

export function sections(profile: ProfileLike | null | undefined, plan: PlanLike | null | undefined) {
  return {
    loves: (profile?.loves.length ?? 0) > 0,
    people: (profile?.people.length ?? 0) > 0,
    comfortThings: (profile?.comfortThings.length ?? 0) > 0,
    words: (profile?.words.length ?? 0) > 0,
    hardThings: !!profile?.hardThings.trim(),
    memories: (profile?.memories.length ?? 0) > 0,
    stories: (profile?.stories.length ?? 0) > 0,
    nicknames: (plan?.nicknames.length ?? 0) > 0,
    phrases: (plan?.phrases.length ?? 0) > 0,
  };
}

/**
 * How much the avatar knows (share of 9 sections filled, to the nearest 10) and whether a call can start:
 * the child has a name, the plan has a title for the parent, and at least 3 loves. `childName` is optional so that
 * callers that already know the child is named can leave it out.
 */
export function readiness(profile: ProfileLike | null | undefined, plan: PlanLike | null | undefined, childName?: string): { percent: number; canCall: boolean } {
  const filled = Object.values(sections(profile, plan)).filter(Boolean).length;
  const percent = Math.round(((filled / 9) * 100) / 10) * 10;
  const named = childName === undefined || childName.trim().length > 0;
  const canCall = named && !!plan?.parentTitle?.trim() && (profile?.loves.length ?? 0) >= MIN_LOVES;
  return { percent, canCall };
}

/** What still stops a call, in plain words. */
export function missingForCall(profile: ProfileLike | null | undefined, plan: PlanLike | null | undefined, childName: string): string[] {
  const out: string[] = [];
  if (!childName.trim()) out.push("your child's name");
  if (!plan?.parentTitle?.trim()) out.push('what your child calls you');
  const loves = profile?.loves.length ?? 0;
  if (loves < MIN_LOVES) out.push(`${MIN_LOVES - loves} more thing${MIN_LOVES - loves === 1 ? '' : 's'} ${childName.trim() || 'your child'} loves`);
  return out;
}
