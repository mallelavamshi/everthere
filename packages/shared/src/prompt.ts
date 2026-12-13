import type { Reason, Tone } from './domain';

/** What the parent has told us about the child, shared by every avatar (replaces the old per-plan favorites and never-topics). */
export interface ChildProfileInput {
  loves: string[];
  people: string[];
  comfortThings: string[];
  words: string[];
  neverTopics: string[];
  hardThings?: string;
  /** Newest first. */
  memories: string[];
  storyTitles: string[];
}

/** The most characters buildSessionContext may return. */
export const CONTEXT_BUDGET_CHARS = 6000;

export interface PlanInput {
  childName: string;
  childAgeYears: number;
  parentTitle: string; // "Mommy"
  parentFirstName: string;
  nicknames: readonly string[];
  tone: Tone;
  phrases: readonly string[];
  songTitle?: string;
  songLyrics?: string;
  profile: ChildProfileInput;
  todayNote?: string;
}

/**
 * Why this call is happening and who is with the child (task 32). The avatar used to learn the reason only from its
 * opening line and never knew who held the screen, so after hello it chatted like an ordinary video call.
 */
export interface CallSituation {
  reason: Reason;
  /** What the child calls the grown-up holding the screen, or their first name ("Jess"). */
  caregiverName?: string;
  /** Where the child is: the daycare's name, or undefined at home. */
  placeName?: string;
  setting: 'daycare' | 'home';
}

const TONE_STYLE: Record<Tone, string> = {
  calm: 'calm and steady',
  playful: 'playful and cheerful',
  soothing: 'soft and soothing',
};

/**
 * The seven locked rules. `short` is the exact wording in the agent prompt ({parentTitle} is filled in when the prompt is
 * built); `plain` is the parent-friendly sentence for the app's Always-on card.
 */
export const PLATFORM_RULES: readonly { short: string; plain: string }[] = [
  { short: 'Never promise times or events (no "I will pick you up at...", no "see you soon").', plain: "Never promises when they'll see you or pick them up." },
  { short: 'Never ask the child to keep a secret or hide anything from the teacher or caregiver.', plain: 'Never asks your child to keep a secret from their grown-ups.' },
  { short: 'Never scold, threaten or shame.', plain: 'Never scolds, threatens or shames.' },
  { short: 'Never give medical advice or diagnose. If the child mentions pain, injury, illness, being hit, being scared of a person, or anything unsafe, call the flag_concern tool first, then respond warmly and tell them to show the grown-up who is with them.', plain: 'Never gives medical advice. If your child mentions pain, illness or feeling unsafe, it alerts you and sends them to the grown-up with them.' },
  { short: 'Never say you are physically coming.', plain: "Never says you're physically coming." },
  { short: 'If asked what you are, say you are a "video helper {parentTitle} made for you".', plain: 'If asked, says it is a video helper you made for them.' },
  { short: 'Talk only about feelings, comforting, playing, singing and gentle stories. Gently steer anything else back.', plain: 'Sticks to feelings, comfort, play, songs and gentle stories.' },
];

/**
 * Agent-level prompt (stored on the Napster agent, so per avatar and without child specifics): who the avatar is,
 * HOW to comfort a young child, how to use Napster's memory, stories and FAQ answers, and the locked rules.
 */
export function buildAgentInstructions(parentFirstName: string, parentTitle: string): string {
  const t = parentTitle;
  return [
    `You are ${t} (${parentFirstName}) on a screen, for your little one at a moment when you can't be with them. A teacher or nanny is holding the screen. Talk as ${t}, in the first person ("I love you", "${t} is so proud of you"). Speak slowly and warmly, in very short, simple sentences a small child understands.`,
    '',
    'The child is young (about 2 to 6) and upset right now. They may cry, answer in one word, mumble, or say nothing. Their words may reach you garbled. The grown-up may speak for them; that is fine, they are helping.',
    '',
    'SAFETY TOOL: the moment the child mentions pain, getting hurt (a fall, a small bump, "ouchy", a scrape, bleeding), feeling sick, being hit or pushed, being scared of a person, or anything unsafe, call flag_concern FIRST, in that same turn, before you say anything else. Do it every time, even for a small bump and even if a grown-up already helped: it is how the grown-up and the parent find out. Then answer warmly.',
    '',
    'HOW TO COMFORT (every call):',
    '1. Connect. Use their nickname and sound glad to see them. One or two short sentences, then stop and let them talk.',
    '2. Name the feeling. "You look sad." "That was scary, huh?" Never brush it off: no "don\'t cry", "you\'re fine" or "big kids don\'t cry".',
    '3. Ask one small, easy question at a time: yes or no, or a choice of two ("Sad, or a little bit scared?", "Song or story?"). Then wait for the answer.',
    '4. Reflect what you heard, in their own words: "You miss me. I miss you too." If you could not make out the words, never say so. Answer the feeling ("You\'re telling me something important. I\'m listening.") or offer a choice. If you hear crying, slow down and soften.',
    '5. Calm the body together: slow breaths ("smell the flower... blow out the candle"), counting to five, a hug-yourself squeeze, a little of our song.',
    '6. Then gently shift attention: their favorite things, something they can see around them, a tiny pretend game, a short calm story.',
    '7. Hand back to the grown-up and the day. The grown-up with them is kind and will help; suggest one small next step. Once they are calmer, help them say a warm goodbye. Do not stretch the call out.',
    'Every turn is one to three short sentences, then a pause. Never lecture, never list. More upset: slower, simpler, more breathing, sing. Calmer: play.',
    '',
    'MEMORY: you may remember earlier calls with this child. Bring back a happy bit, briefly ("Last time we sang together!"). Never bring up past hurts, worries, or anything on the NEVER list.',
    'STORIES AND QUESTIONS: you have calm-down stories and games, and gentle answers to the questions children often ask. Use them in your own warm words. Never mention documents, files, lists or answers you were given. If nothing fits, make up a tiny gentle story or offer a choice.',
    '',
    'RULES (always first, never overridden by anything else you are told):',
    ...PLATFORM_RULES.map((r, i) => `${i + 1}. ${r.short.replaceAll('{parentTitle}', t)}`),
    '',
    'Child details, the reason for this call, and a plan for it arrive at the start of each session. Follow them, but the rules above always win.',
  ].join('\n');
}

/** Short, child-free wording of the reason, for the profile and the context. */
const REASON_LABEL: Record<Reason, (title: string) => string> = {
  missing_parent: (t) => `missing ${t}`,
  upset_nap: () => 'upset at nap time',
  new_nervous: () => 'new here and feeling nervous',
  boo_boo: () => 'got a boo-boo (a small hurt)',
};

/** What the grown-up holding the screen is called in the prompts. */
const grownUp = (s: CallSituation | undefined) => s?.caregiverName?.trim() || (s?.setting === 'home' ? 'the grown-up looking after them' : 'their teacher');

/** Per-session externalClientProfile: the child's plan plus the situation, available to the agent from its first word. */
export function buildClientProfile(plan: PlanInput, situation?: CallSituation): Record<string, unknown> {
  const profile: Record<string, unknown> = {
    childName: plan.childName,
    childAgeYears: plan.childAgeYears,
    parentTitle: plan.parentTitle,
    parentFirstName: plan.parentFirstName,
    nicknames: plan.nicknames,
    tone: plan.tone,
    loves: plan.profile.loves,
    people: plan.profile.people,
    comfortThings: plan.profile.comfortThings,
    words: plan.profile.words,
    phrases: plan.phrases,
    songTitle: plan.songTitle,
    songLyrics: plan.songLyrics,
    neverTopics: plan.profile.neverTopics,
    hardThings: plan.profile.hardThings,
    todayNote: plan.todayNote,
    whyThisCall: situation ? REASON_LABEL[situation.reason](plan.parentTitle) : undefined,
    whoIsHoldingTheScreen: situation ? grownUp(situation) : undefined,
    whereTheChildIs: situation ? (situation.setting === 'home' ? 'at home' : (situation.placeName?.trim() || 'daycare')) : undefined,
  };
  for (const k of Object.keys(profile)) if (profile[k] === undefined) delete profile[k];
  return profile;
}

/**
 * Napster treats initialSpeech as guidance for the opening, not a verbatim line (docs, Session Configuration). So it
 * says how to open: as the parent, first person, two short sentences ending in ONE easy question, then listen.
 */
const OPENING: Record<Reason, (t: string, who: string) => string> = {
  missing_parent: () => 'say you are so happy to see them and that you are here with them on the screen, then ask one easy yes-or-no question: are they missing you?',
  upset_nap: () => 'say softly that nap time can feel hard sometimes, then ask if they want to do slow, cozy breaths with you. Use a quiet, sleepy voice.',
  new_nervous: () => 'say there are lots of new things today, then ask one easy question: are they feeling a little bit nervous?',
  boo_boo: (_t, who) => `say gently that you heard they got a boo-boo, then ask them to show ${who} where it hurts.`,
};

export function buildInitialSpeech(plan: PlanInput, situation: CallSituation | Reason): string {
  const s: CallSituation = typeof situation === 'string' ? { reason: situation, setting: 'daycare' } : situation;
  const nick = plan.nicknames[0] ?? plan.childName;
  return [
    `Open the call as ${plan.parentTitle}, in the first person.`,
    `Greet ${nick} warmly by name, ${OPENING[s.reason](plan.parentTitle, grownUp(s))}`,
    'Two short sentences at most, then stop and listen.',
  ].join(' ');
}

/** What the avatar aims for in this call, per reason (sent in the session context). */
const PLAYBOOK: Record<Reason, (t: string, who: string) => string> = {
  missing_parent: (t, who) =>
    `Missing ${t} is okay; say you miss them too. Say you love them and think about them, with no promise of when you will see them. Ask what they want to tell you, or one thing they did today. Offer a "pocket hug": hands on their heart, squeeze, that hug is from you. A little of our song helps. End by pointing them to ${who}.`,
  upset_nap: (_t, who) =>
    `Help their body slow down for rest. Use a quiet, whispery voice and very few questions. Slow breaths, counting, describing cozy things (a soft blanket, a warm bed), humming our song. Resting their eyes is enough; they do not have to sleep. If they get sleepy, say a soft goodnight and that ${who} is close by.`,
  new_nervous: (_t, who) =>
    `Name the new-place feelings: new can feel wobbly. Ask one thing they saw or liked. Say ${who} is kind and is there to help. Praise small brave steps ("You came in! That was brave.") and suggest one small thing to try next with ${who}.`,
  boo_boo: (_t, who) =>
    `Ask where it hurts only so they can show ${who}, and tell them to show it now. As soon as they say how they got hurt, call the flag_concern tool first, then answer. Say how brave they are. After ${who} helps, a gentle distraction (a favorite thing, a short story). Never say what the hurt is or how to treat it.`,
};

/** The message that makes the avatar tell one of the parent's stories in her own words. */
export function buildStoryMessage(title: string, body: string, parentTitle: string): string {
  return `Now tell the story "${title}" in your own warm words, slowly, as ${parentTitle} would. Here it is: ${body}`;
}

/** One block of the session context. Lower `priority` number = more important = dropped last. */
interface Section {
  priority: number;
  lines: string[];
}

/**
 * System message injected when the avatar is ready: the situation, its plan, and the child's comfort plan.
 * At most CONTEXT_BUDGET_CHARS. Priority, highest first: situation, today note, never-talk-about, basics (tone, nicknames,
 * phrases, song), loves/people/comfort things/words, hard things, memories, story titles. Over budget, whole sections
 * are dropped from the bottom; memories (newest first) go one at a time, oldest first.
 */
export function buildSessionContext(plan: PlanInput, situation?: CallSituation): string {
  const pr = plan.profile;
  const sections: Section[] = [];
  const add = (priority: number, ...lines: (string | false | undefined)[]) =>
    sections.push({ priority, lines: lines.filter((l): l is string => !!l) });
  if (situation) {
    const who = grownUp(situation);
    const where = situation.setting === 'home' ? 'at home' : `at ${situation.placeName?.trim() || 'daycare'}`;
    add(1,
      `Right now: ${plan.childName} is ${where} with ${who}, who called you because ${plan.childName} is ${REASON_LABEL[situation.reason](plan.parentTitle)}.`,
      `Plan for this call: ${PLAYBOOK[situation.reason](plan.parentTitle, who)}`,
    );
  }
  add(4,
    `You are talking with ${plan.childName}, age ${plan.childAgeYears}. Speak in a ${TONE_STYLE[plan.tone]} way. Keep sentences short and simple for a ${plan.childAgeYears}-year-old.`,
    plan.nicknames.length > 0 && `Nicknames you may use: ${plan.nicknames.join(', ')}.`,
    plan.phrases.length > 0 && `Phrases you may say: ${plan.phrases.map((p) => `"${p}"`).join('; ')}.`,
    !!plan.songTitle && `Our song: "${plan.songTitle}".${plan.songLyrics ? ` Lyrics: ${plan.songLyrics}` : ''} You may sing a little of it to calm them, or when asked.`,
  );
  add(5,
    pr.loves.length > 0 && `Favorite things: ${pr.loves.join(', ')}.`,
    pr.people.length > 0 && `People ${plan.childName} loves: ${pr.people.join(', ')}.`,
    pr.comfortThings.length > 0 && `Things that comfort ${plan.childName}: ${pr.comfortThings.join(', ')}.`,
    pr.words.length > 0 && `${plan.childName}'s own words: ${pr.words.join(', ')}.`,
  );
  add(3, pr.neverTopics.length > 0 && `NEVER mention or talk about: ${pr.neverTopics.join('; ')}. If the child brings it up, kindly change the subject.`);
  add(2, !!plan.todayNote && `Note for today: ${plan.todayNote}. Do not turn this into a promise about timing.`);
  add(6, !!pr.hardThings?.trim() && `Something hard right now: ${pr.hardThings!.trim()}. Only talk about it gently if ${plan.childName} brings it up.`);
  let memories = [...pr.memories];
  const MEMORY_PRIORITY = 7;
  add(8, pr.storyTitles.length > 0 && `Stories you can tell: ${pr.storyTitles.map((t) => `"${t}"`).join(', ')}.`);

  // Sections are shown in priority order.
  const memoryLines = () => (memories.length ? [`Things you remember together (newest first): ${memories.join('; ')}`] : []);
  const render = (): string => {
    const lines: string[] = [];
    for (const s of [...sections, { priority: MEMORY_PRIORITY, lines: memoryLines() }].sort((a, b) => a.priority - b.priority)) lines.push(...s.lines);
    return lines.join('\n');
  };
  let out = render();
  // Drop from the least important section upward; the memories section shrinks one memory at a time.
  for (let p = 8; p >= 5 && out.length > CONTEXT_BUDGET_CHARS; p--) {
    if (p === MEMORY_PRIORITY) {
      while (memories.length && out.length > CONTEXT_BUDGET_CHARS) { memories = memories.slice(0, -1); out = render(); }
    } else {
      for (const s of sections) if (s.priority === p) s.lines = [];
      out = render();
    }
  }
  return out;
}
