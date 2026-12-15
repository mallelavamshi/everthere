import { z } from 'zod';
import { SELECTABLE_FLAG_CATEGORIES, SEVERITIES, VOICES } from './domain';

// Each later task adds its own fields to these when it first uses them.
export const StartSessionBody = z.object({
  childId: z.string().min(1).max(64),
  avatarId: z.string().min(1).max(64),
  reason: z.enum(['missing_parent', 'upset_nap', 'new_nervous', 'boo_boo']),
});

/** `live`: relayed from the agent's flag_concern call during the session. `manual`: added by a person, any time. */
export const FlagBody = z.object({
  category: z.enum(SELECTABLE_FLAG_CATEGORIES),
  severity: z.enum(SEVERITIES),
  quote: z.string().trim().min(1).max(1000),
  source: z.enum(['live', 'manual']),
});

export const CheckinBody = z.object({
  moodAfter: z.enum(['calmer', 'same', 'upset']),
  note: z.string().trim().max(500).optional(),
});

export const PlanBody = z.object({
  /** What this child calls the parent ("Mommy"). Omit to keep the stored title. */
  parentTitle: z.string().trim().min(1).max(20).optional(),
  tone: z.enum(['calm', 'playful', 'soothing']),
  nicknames: z.array(z.string().min(1).max(40)).max(12).default([]),
  phrases: z.array(z.string().min(1).max(40)).max(12).default([]),
  songTitle: z.string().max(120).optional(),
  songLyrics: z.string().max(1500).optional(),
  todayNote: z.string().max(120).optional(),
});

/** A list of short strings: trimmed, empties dropped, at most `max` items of `len` characters. */
const shortList = (max: number, len: number) =>
  z
    .array(z.string().transform((v) => v.trim()))
    .transform((a) => a.filter((v) => v.length > 0))
    .pipe(z.array(z.string().max(len)).max(max))
    .default([]);

/** What the parent tells us about the child; shared by every avatar. */
export const ProfileBody = z.object({
  loves: shortList(12, 40),
  people: shortList(12, 40),
  comfortThings: shortList(8, 60),
  words: shortList(12, 60),
  neverTopics: shortList(12, 40),
  hardThings: z.string().trim().max(300).default(''),
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM (24 hour)');

/** Parent rules for calls. Quiet hours are both set or both null. */
export const RulesBody = z
  .object({
    maxCallMin: z.union([z.literal(5), z.literal(10), z.literal(15)]),
    callsPerDay: z.number().int().min(1).max(5).nullable(),
    quietStart: hhmm.nullable(),
    quietEnd: hhmm.nullable(),
    notifyOnStart: z.boolean(),
  })
  .refine((b) => (b.quietStart == null) === (b.quietEnd == null), { message: 'quietStart and quietEnd must both be set or both empty' });

/** A parent reports something the avatar said. */
export const ReportBody = z.object({ quote: z.string().trim().min(1).max(1000), note: z.string().trim().max(500).optional() });

export const MemoryBody = z.object({ text: z.string().trim().min(1).max(300) });

export const StoryBody = z.object({ title: z.string().trim().min(1).max(60), body: z.string().trim().min(1).max(3000) });

export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be an ISO date (YYYY-MM-DD)')
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, 'not a real calendar date');

export const ianaZone = z
  .string()
  .min(1)
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'must be an IANA time zone');

export const ChildBody = z.object({
  name: z.string().trim().min(1).max(60),
  birthday: isoDate,
  timezone: ianaZone,
  photoKey: z.string().min(1).max(200).nullable().optional(), // null clears (PATCH); ownership checked in the route
  callsParent: z.string().min(1).max(30).optional(),
});

export const InviteCreateBody = z.discriminatedUnion('type', [
  z.object({ type: z.literal('co_parent'), familyId: z.string().min(1) }),
  z.object({
    type: z.literal('home_caregiver'),
    familyId: z.string().min(1),
    childIds: z.array(z.string().min(1)).min(1).max(20),
  }),
]);

export const InviteCodeBody = z.object({
  code: z.string().min(1).max(32),
});

export const InviteRedeemBody = z.object({
  code: z.string().min(1).max(32),
  existingChildId: z.string().min(1).optional(),
  pin: z.string().optional(),
});

/** Nanny usernames, checked after trim + lowercase. */
export const NANNY_USERNAME_RE = /^[a-z0-9.]{4,20}$/;
export const MAX_NANNIES_PER_FAMILY = 3;

const nannyPassword = z.string().min(8).max(128);
const nannyChildIds = z.array(z.string().min(1).max(64)).min(1).max(20);

/** `username` keeps the parent's spelling (trimmed); uniqueness and sign-in use its lowercase form. */
export const NannyCreateBody = z.object({
  name: z.string().trim().min(1).max(60),
  username: z
    .string()
    .trim()
    .refine((u) => NANNY_USERNAME_RE.test(u.toLowerCase()), 'Usernames are 4 to 20 letters, numbers or dots'),
  password: nannyPassword,
  childIds: nannyChildIds,
});

/** Format is not checked here: a malformed username gets the same answer as a wrong one. */
export const NannySignInBody = z.object({
  username: z.string().max(200),
  password: z.string().max(200),
});

export const NannyPasswordBody = z.object({ password: nannyPassword });

export const NannyChildrenBody = z.object({ childIds: nannyChildIds });

export const AVATAR_KINDS = ['photo_stock', 'photo_voice', 'video'] as const;
export type AvatarKind = (typeof AVATAR_KINDS)[number];
/** What Napster's digital twins take for gender (the app shows "Non-binary" for `nonBinary`). */
export const TWIN_GENDERS = ['male', 'female', 'nonBinary'] as const;
export type TwinGender = (typeof TWIN_GENDERS)[number];

const mediaKey = z.string().min(1).max(200);
const avatarConsent = {
  consentName: z.string().trim().min(1).max(100),
  consentAccepted: z.literal(true),
  parentTitle: z.string().trim().min(1).max(20),
};
/** Napster needs these for a twin; `ethnicity` is one of GET /api/avatars/ethnicities. */
const twinLooks = {
  gender: z.enum(TWIN_GENDERS),
  ethnicity: z.string().trim().min(1).max(60),
};

/**
 * POST /api/avatars, one shape per kind:
 * - `photo_stock`: a selfie and a ready-made voice (Napster companion);
 * - `photo_voice`: a selfie and the parent's own recorded voice (v1 digital twin);
 * - `video`: a live recording (v2 digital twin; the voice comes from the video). `photoKey` is an optional still
 *   taken from the recording, shown in the app only and never sent to Napster.
 * App builds before 2.0 send no `kind`: it defaults to `photo_stock`.
 */
export const AvatarCreateBody = z.preprocess(
  (b) => (typeof b === 'object' && b !== null && !Array.isArray(b) && (b as { kind?: unknown }).kind === undefined ? { ...b, kind: 'photo_stock' } : b),
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('photo_stock'), photoKey: mediaKey, voiceId: z.enum(VOICES), ...avatarConsent }),
    z.object({ kind: z.literal('photo_voice'), photoKey: mediaKey, voiceKey: mediaKey, ...twinLooks, ...avatarConsent }),
    z.object({ kind: z.literal('video'), videoKey: mediaKey, photoKey: mediaKey.optional(), ...twinLooks, ...avatarConsent }),
  ]),
);
export type AvatarCreateBody = z.infer<typeof AvatarCreateBody>;

export const AvatarPatchBody = z
  .object({
    photoKey: z.string().min(1).max(200).optional(),
    voiceId: z.enum(VOICES).optional(),
    // A new likeness needs fresh consent.
    consentName: z.string().trim().min(1).max(100).optional(),
    consentAccepted: z.literal(true).optional(),
  })
  .refine((b) => b.photoKey !== undefined || b.voiceId !== undefined, 'photoKey or voiceId is required')
  .refine(
    (b) => b.photoKey === undefined || (b.consentName !== undefined && b.consentAccepted === true),
    'changing the photo requires consentName and consentAccepted: true',
  );

const pin4 = z.string().regex(/^\d{4}$/, 'PIN must be exactly 4 digits');

export const PinBody = z.object({
  pin: pin4,
});

export const ActingBody = z.object({
  deviceId: z.string().min(1).max(64),
  teacherUserId: z.string().min(1).max(64),
  pin: pin4,
});

/** The 50 US states and DC. */
export const US_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA',
  'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX',
  'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
] as const;

/** POST /api/invites/director/accept: the token from the emailed link. */
export const DirectorAcceptBody = z.object({ token: z.string().trim().min(16).max(128) });

/** POST /api/orgs/:id/family-invites and PUT /api/family-invites/:id/email. */
const inviteEmail = z.string().trim().toLowerCase().email().max(254);
export const FamilyInviteBody = z.object({
  email: inviteEmail,
  childName: z.string().trim().min(1).max(60),
  classroomId: z.string().min(1).max(64),
});
export const FamilyInviteEmailBody = z.object({ email: inviteEmail });
/** POST /api/family-invites/accept (and peek): the emailed token, or the invite's id from the sign-in prompt. */
export const FamilyInviteAcceptBody = z
  .object({
    token: z.string().trim().min(16).max(128).optional(),
    inviteId: z.string().min(1).max(64).optional(),
    existingChildId: z.string().min(1).max(64).optional(),
  })
  .refine((b) => (b.token == null) !== (b.inviteId == null), { message: 'Send either token or inviteId' });
export const FamilyInvitePeekBody = z.object({ token: z.string().trim().min(16).max(128) });

/** POST /api/orgs. Strict: the logo is set with PATCH after upload (its key needs the org id). */
export const OrgBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    address: z.string().trim().max(200),
    timezone: ianaZone,
    // Registration details: optional on the hackathon stack; the route requires them when DEMO_ENABLED is '0'.
    licenceNumber: z.string().trim().min(1).max(50).optional(),
    state: z
      .string()
      .trim()
      .toUpperCase()
      .refine((v) => (US_STATES as readonly string[]).includes(v), 'must be a US state code, like TX')
      .optional(),
    phone: z.string().trim().min(1).max(30).optional(),
    website: z.string().trim().max(200).optional(),
    directorName: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export const OrgPatchBody = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  address: z.string().trim().max(200).optional(),
  timezone: ianaZone.optional(),
  logoKey: z.string().min(1).max(200).nullable().optional(), // null clears; ownership checked in the route
});

export const ClassroomBody = z
  .object({
    name: z.string().trim().min(1).max(40),
    emoji: z.string().min(1).max(16).optional(),
    assetKey: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/).optional(),
  })
  .refine((b) => (b.emoji === undefined) !== (b.assetKey === undefined), 'exactly one of emoji or assetKey');

/** PATCH /classrooms/:id: any of name / badge; a badge is an emoji or a curated assetKey, never both. */
export const ClassroomPatchBody = z
  .object({
    name: z.string().trim().min(1).max(40).optional(),
    emoji: z.string().min(1).max(16).optional(),
    assetKey: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/).optional(),
  })
  .refine((b) => b.emoji === undefined || b.assetKey === undefined, 'at most one of emoji or assetKey');

export const ClassroomStaffBody = z.object({
  userIds: z.array(z.string().min(1).max(64)).max(50),
});

export const EnrollmentBody = z.object({
  childName: z.string().trim().min(1).max(60),
  classroomId: z.string().min(1).max(64),
});
