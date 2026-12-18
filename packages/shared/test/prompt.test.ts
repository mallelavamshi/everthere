import { describe, expect, test } from 'vitest';
import { buildAgentInstructions, buildClientProfile, buildInitialSpeech, buildSessionContext, buildStoryMessage, CONTEXT_BUDGET_CHARS, PLATFORM_RULES, type CallSituation, type ChildProfileInput } from '../src/prompt';

const plan = { childName:'Mia', childAgeYears:3, parentTitle:'Mommy', parentFirstName:'Sarah',
  nicknames:['Sunshine','Mia-bear'], tone:'playful', phrases:['remember our bedtime song'],
  songTitle:'Twinkle Twinkle', todayNote:'Grandma picks up today',
  profile: { loves:['Bunny'], people:[], comfortThings:[], words:[], neverTopics:["Grandpa's hospital stay"], memories:[], storyTitles:[] } satisfies ChildProfileInput } as const;
const REASONS = ['missing_parent','upset_nap','new_nervous','boo_boo'] as const;
const daycare = (reason: CallSituation['reason']): CallSituation => ({ reason, caregiverName: 'Ms. Jess', placeName: 'Little Acorns Daycare', setting: 'daycare' });

describe('prompt builder', () => {
  test('locked rules always present', () => {
    const s = buildAgentInstructions('Sarah','Mommy');
    for (const must of ['Never promise','secret','Never scold','medical','flag_concern','video helper'])
      expect(s).toContain(must);
  });
  test('agent instructions stay a reasonable size for a realtime voice model (under 5000 characters)', () => {
    expect(buildAgentInstructions('Sarah','Mommy').length).toBeLessThan(5000);
  });
  test('locked rules forbid saying the parent is physically coming', () => {
    expect(buildAgentInstructions('Sarah','Mommy')).toContain('Never say you are physically coming');
  });
  test('client profile has no undefined values', () => {
    expect(Object.values(buildClientProfile({...plan, songLyrics: undefined})).includes(undefined)).toBe(false);
    expect(Object.values(buildClientProfile(plan, { reason: 'upset_nap', setting: 'home' })).includes(undefined)).toBe(false);
  });
});

describe('comforting method (task 32)', () => {
  const s = buildAgentInstructions('Sarah','Mommy');
  test('speaks as the parent in the first person, to a young upset child, with a caregiver holding the screen', () => {
    expect(s).toContain('You are Mommy (Sarah)');
    expect(s).toContain('first person');
    expect(s).toMatch(/teacher or nanny is holding the screen/);
    expect(s).toMatch(/upset right now/);
  });
  test('the method: connect, name the feeling, one easy question then wait, reflect, calm the body, shift, hand back', () => {
    for (const step of ['Connect.', 'Name the feeling.', 'one small, easy question', 'Then wait', 'Reflect what you heard', 'Calm the body together', 'shift attention', 'Hand back to the grown-up'])
      expect(s).toContain(step);
    expect(s).toMatch(/one to three short sentences/);
  });
  test("unclear toddler speech: never says it didn't understand, answers the feeling instead", () => {
    expect(s).toMatch(/garbled/);
    expect(s).toContain('If you could not make out the words, never say so');
    expect(s).toMatch(/The grown-up may speak for them/);
  });
  test('uses Napster memory gently and never names its documents or FAQ answers', () => {
    expect(s).toMatch(/MEMORY: you may remember earlier calls/);
    expect(s).toMatch(/Never bring up past hurts/);
    expect(s).toContain('Never mention documents, files, lists or answers you were given');
  });
  test('the rules still come last and still win', () => {
    expect(s.indexOf('RULES (always first')).toBeGreaterThan(s.indexOf('HOW TO COMFORT'));
    expect(s).toMatch(/the rules above always win\.$/);
  });
  test('the flag tool is called first, in the same turn, even for a small bump (it was being skipped live)', () => {
    expect(s).toMatch(/SAFETY TOOL/);
    expect(s).toMatch(/call flag_concern FIRST/);
    expect(s).toMatch(/small bump/);
    expect(s.indexOf('SAFETY TOOL')).toBeLessThan(s.indexOf('HOW TO COMFORT'));
  });
  test('works for any parent title', () => {
    expect(buildAgentInstructions('Vamshi','Daddy')).toContain('You are Daddy (Vamshi)');
  });
});

describe('opening guidance (Napster initialSpeech is guidance, not a verbatim line)', () => {
  test('every opener: as the parent, first person, nickname, ends by listening; never "right here"', () => {
    for (const reason of REASONS) {
      const o = buildInitialSpeech(plan, daycare(reason));
      expect(o).toContain('Open the call as Mommy, in the first person.');
      expect(o).toContain('Greet Sunshine');
      expect(o).toContain('then stop and listen');
      expect(o.toLowerCase()).not.toContain('right here');
    }
  });
  test('each opener asks the child one easy question that fits the reason', () => {
    expect(buildInitialSpeech(plan, daycare('missing_parent'))).toMatch(/are they missing you\?/);
    expect(buildInitialSpeech(plan, daycare('upset_nap'))).toMatch(/nap time.*slow, cozy breaths/);
    expect(buildInitialSpeech(plan, daycare('new_nervous'))).toMatch(/a little bit nervous\?/);
    expect(buildInitialSpeech(plan, daycare('boo_boo'))).toContain('show Ms. Jess where it hurts');
  });
  test('a bare reason still works (defaults to daycare, "their teacher")', () => {
    expect(buildInitialSpeech(plan, 'boo_boo')).toContain('show their teacher where it hurts');
  });
});

describe('situation in the profile and the session context', () => {
  test('profile carries why, who and where from the first word', () => {
    expect(buildClientProfile(plan, daycare('missing_parent'))).toMatchObject({
      whyThisCall: 'missing Mommy',
      whoIsHoldingTheScreen: 'Ms. Jess',
      whereTheChildIs: 'Little Acorns Daycare',
    });
    expect(buildClientProfile(plan, { reason: 'upset_nap', setting: 'home' })).toMatchObject({
      whoIsHoldingTheScreen: 'the grown-up looking after them',
      whereTheChildIs: 'at home',
    });
    expect(buildClientProfile(plan)).not.toHaveProperty('whyThisCall');
  });
  test('context opens with the situation and the plan for that reason', () => {
    const c = buildSessionContext(plan, daycare('missing_parent'));
    expect(c.split('\n')[0]).toBe('Right now: Mia is at Little Acorns Daycare with Ms. Jess, who called you because Mia is missing Mommy.');
    expect(c).toMatch(/Plan for this call: Missing Mommy is okay/);
    expect(c).toMatch(/pocket hug/);
    expect(c).toMatch(/no promise of when/);
  });
  test('each reason has its own plan', () => {
    expect(buildSessionContext(plan, daycare('upset_nap'))).toMatch(/whispery voice.*do not have to sleep/);
    expect(buildSessionContext(plan, daycare('new_nervous'))).toMatch(/brave steps/);
    const boo = buildSessionContext(plan, daycare('boo_boo'));
    expect(boo).toContain('flag_concern');
    expect(boo).toContain('Never say what the hurt is or how to treat it');
  });
  test('home calls say so', () => {
    expect(buildSessionContext(plan, { reason: 'new_nervous', caregiverName: 'Ana', setting: 'home' })).toContain('Mia is at home with Ana');
  });
  test('the plan details are kept: never-topics forbidden, today note, song', () => {
    const s = buildSessionContext(plan, daycare('upset_nap'));
    expect(s).toContain("Grandpa's hospital stay"); expect(s).toContain('Grandma picks up today');
    expect(s).toContain('Our song: "Twinkle Twinkle"');
  });
  test('without a situation (test calls) the context is the plan only', () => {
    expect(buildSessionContext(plan)).not.toContain('Right now:');
  });
});

describe('child profile and the 6000-character budget (task 7)', () => {
  const sit = daycare('missing_parent');
  const withProfile = (p: Partial<ChildProfileInput>) => ({ ...plan, profile: { ...plan.profile, ...p } });
  const memories = Array.from({ length: 30 }, (_, i) => `m${String(i).padStart(2, '0')} ` + 'x'.repeat(296));

  test('context never exceeds 6000 chars with 30 memories of 300 chars and 5 story titles', () => {
    const c = buildSessionContext(withProfile({ memories, storyTitles: ['A', 'B', 'C', 'D', 'E'].map((t) => t.repeat(40)) }), sit);
    expect(CONTEXT_BUDGET_CHARS).toBe(6000);
    expect(c.length).toBeLessThanOrEqual(6000);
  });
  test('today note and never-talk-about survive when memories overflow', () => {
    const c = buildSessionContext(withProfile({ memories }), sit);
    expect(c).toContain('Grandma picks up today');
    expect(c).toContain("Grandpa's hospital stay");
    expect(c.length).toBeLessThanOrEqual(6000);
  });
  test('memories are trimmed oldest-first', () => {
    const c = buildSessionContext(withProfile({ memories }), sit);
    expect(c).toContain('m00 ');
    expect(c).not.toContain('m29 ');
    const kept = memories.filter((m) => c.includes(m)).length;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(30);
    expect(c).toContain(memories[kept - 1]);
    expect(c).not.toContain(memories[kept]);
  });
  test('lower-priority sections drop whole before higher ones', () => {
    const big = 'y'.repeat(2500);
    const c = buildSessionContext(withProfile({ hardThings: big, storyTitles: ['Moon story'], memories: ['one memory'] }), sit);
    expect(c.length).toBeLessThanOrEqual(6000);
    expect(c).toContain('Right now:');
    const tiny = buildSessionContext(withProfile({ loves: ['x'.repeat(5000)], hardThings: 'the dog', storyTitles: ['Moon story'] }), sit);
    expect(tiny.length).toBeLessThanOrEqual(6000);
    expect(tiny).not.toContain('Moon story');
  });
  test('loves, people, comfort things and words appear', () => {
    const c = buildSessionContext(withProfile({ loves: ['Bluey'], people: ['Grandma Rosa'], comfortThings: ['blue blanket'], words: ['blankie'] }), sit);
    for (const x of ['Bluey', 'Grandma Rosa', 'blue blanket', 'blankie']) expect(c).toContain(x);
  });
  test('hard things appear with the instruction to be gentle only if the child brings it up', () => {
    const c = buildSessionContext(withProfile({ hardThings: 'a new baby brother' }), sit);
    expect(c).toContain('Something hard right now: a new baby brother. Only talk about it gently if Mia brings it up.');
  });
  test('no hard-things line when there are none', () => {
    expect(buildSessionContext(plan, sit)).not.toContain('Something hard');
  });
  test('story titles are listed', () => {
    expect(buildSessionContext(withProfile({ storyTitles: ['The Moon Bear'] }), sit)).toContain('The Moon Bear');
  });
});

describe('platform rules and stories (task 7)', () => {
  test('there are seven rules, each with short and plain text', () => {
    expect(PLATFORM_RULES).toHaveLength(7);
    for (const r of PLATFORM_RULES) { expect(r.short.length).toBeGreaterThan(5); expect(r.plain.length).toBeGreaterThan(5); }
  });
  test("buildAgentInstructions contains every PLATFORM_RULES entry's text", () => {
    const s = buildAgentInstructions('Sarah', 'Mommy');
    PLATFORM_RULES.forEach((r, i) => expect(s).toContain(`${i + 1}. ${r.short.replaceAll('{parentTitle}', 'Mommy')}`));
    expect(s).toContain('a "video helper Mommy made for you"');
  });
  test('buildStoryMessage includes the title and body', () => {
    expect(buildStoryMessage('The Moon Bear', 'Once upon a time...', 'Mommy')).toBe(
      'Now tell the story "The Moon Bear" in your own warm words, slowly, as Mommy would. Here it is: Once upon a time...',
    );
  });
});
