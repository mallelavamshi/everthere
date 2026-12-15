// Response shapes of the HTTP API (apps/api), as consumed by the mobile app. Keep in step with the route views.
import type { MoodAfter, Reason, Severity, Tone, FlagCategory } from './domain';
import type { AvatarKind } from './schemas';

export const API_ERROR_CODES = [
  'UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'INVALID', 'SESSION_ACTIVE', 'AVATARS_BUSY',
  'RESTING', 'DEMO_READ_ONLY', 'INVITE_INVALID', 'PIN_LOCKED', 'DEVICE_UNKNOWN', 'RATE_LIMITED', 'INTERNAL',
  'QUIET_HOURS', 'DAILY_LIMIT', 'NO_SUBSCRIPTION', 'OUT_OF_MINUTES', 'TEST_CALLS_USED',
  'CONFIRM_REQUIRED', 'ACCOUNT_SUSPENDED', 'CALLS_PAUSED', 'FAMILY_CALLS_PAUSED', 'AVATAR_DISABLED',
  'FAMILY_DAILY_CAP', 'DAYCARE_NOT_APPROVED', 'DEMO_MINUTES_USED', 'INVITE_WRONG_EMAIL',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];
export type ApiErrorBody = { error: { code: ApiErrorCode; message: string } };

export interface MeResponse {
  user: { id: string; name: string; email: string; isDemo: boolean; parentConsentAt?: number | null };
  roles: {
    parent: boolean;
    adminOrgs: { id: string; name: string }[];
    teacherOrgs: { id: string; name: string }[];
    homeCaregiverFamilies: { id: string; label: string }[];
  };
}

/** One avatar owned by a parent in the child's family. */
export interface FamilyAvatarView {
  avatarId: string;
  ownerUserId: string;
  ownerName: string;
  parentTitle: string;
  status: string;
  isMine: boolean;
  /** The avatar's own face, a signed media URL (1 hour). Omitted when the avatar has no photo. */
  photoUrl?: string;
  /** True when the platform has switched this avatar off: show "Not available right now". */
  disabled?: boolean;
}

/**
 * GET /children: parents get every field (raw photoKey included, for editing) plus familyAvatars; children reached as a
 * caregiver only id, name and a signed photoUrl (1 hour). photoUrl is omitted when the child has no photo.
 */
export interface ChildView {
  id: string;
  name: string;
  photoUrl?: string;
  photoKey?: string | null;
  familyId?: string;
  birthday?: string | null;
  timezone?: string;
  familyAvatars?: FamilyAvatarView[];
}

export interface AvatarView {
  id: string;
  /** How it was made: photo + ready-made voice, photo + own voice, or a video. */
  kind: AvatarKind;
  status: string;
  voiceId: string;
  photoKey: string | null;
  photoUrl: string | null;
  parentTitle: string;
  consentName: string;
  consentAt: number | null;
  approvedAt: number | null;
  createdAt: number;
  hasAgent: boolean;
  /** True when the platform has switched this avatar off. */
  disabled?: boolean;
}

export interface PlanView {
  childId: string;
  avatarId: string;
  parentTitle: string;
  tone: Tone;
  nicknames: string[];
  favorites: string[];
  phrases: string[];
  songTitle: string | null;
  songLyrics: string | null;
  neverTopics: string[];
  todayNote: string | null;
  todayNoteExpiresAt: number | null;
}

export interface SessionFlagView {
  id: string;
  /** live/post: the child's own words; manual: the caregiver's note. */
  source?: 'live' | 'manual' | 'post';
  category: FlagCategory;
  severity: Severity;
  quote: string | null;
  [k: string]: unknown;
}

export interface SessionItem {
  id: string;
  child: { id: string; name: string } | null;
  caregiverName: string;
  /** What the child calls the parent whose avatar was in this session (plan title, else the avatar's title). */
  parentTitle: string;
  reason: Reason | null;
  startedAt: number;
  durationS: number | null;
  moodAfter: MoodAfter | null;
  summary: string | null;
  moodSignal: string | null;
  flags: SessionFlagView[];
}
export interface SessionsPage { items: SessionItem[]; nextCursor: string | null }

/** "Our song" from the child's comfort plan: present only when the plan has a title (never for test calls). */
export interface SessionSong { title: string; lyrics?: string }
/** GET /api/sessions/:id/context: the system message for the agent, plus the song the call's song button sings. */
export interface SessionContextView {
  systemMessage: string;
  song?: SessionSong;
  /** The parent's stories for the child (full text, for the Story button); the system message only names them. */
  stories?: { id: string; title: string; body: string }[];
}
/** GET/PUT /api/children/:id/rules: what the parents allow for calls. */
export interface ChildRulesView {
  maxCallMin: 5 | 10 | 15;
  callsPerDay: 1 | 2 | 3 | 4 | 5 | null;
  quietStart: string | null;
  quietEnd: string | null;
  notifyOnStart: boolean;
}
/** GET /api/children/:id/profile. */
export interface ChildProfileView {
  loves: string[];
  people: string[];
  comfortThings: string[];
  words: string[];
  neverTopics: string[];
  hardThings: string;
  memories: { id: string; text: string; createdAt: number }[];
  stories: { id: string; title: string; body: string }[];
}

export interface AlertView {
  id: string;
  kind: string;
  refId: string | null;
  title: string;
  body: string | null;
  readAt: number | null;
  createdAt: number;
}

/** A family's plan status as the server applies it now (a cancelled plan stays usable until its period ends). */
export type PlanStatus = 'none' | 'trial' | 'active' | 'grace' | 'cancelled' | 'expired';

/** GET /api/families/:id/usage (parents only). Times are epoch ms; durations are seconds. */
export interface UsageView {
  status: PlanStatus;
  /** 12000 (200 min) a month while active, in grace or cancelled-but-paid; 1800 (30 min) for the whole trial; else 0. */
  includedSeconds: number;
  /** Pack seconds left (after any used this window): minutes left = max(0, included - used) + packSeconds. */
  packSeconds: number;
  usedSeconds: number;
  /** The current minutes window; the minutes reset at windowEnd (monthly, or the trial's end). */
  windowStart: number;
  windowEnd: number;
  /** When the store renews the plan; null when it won't (cancelled, expired, none). */
  renewsAt: number | null;
  /** True when the plan is a free one granted by EverThere (no store plan behind it). */
  comp?: boolean;
}

export interface RosterTile {
  enrollmentId: string;
  childId?: string;
  name: string;
  photoUrl?: string;
  status: 'ready' | 'setup_pending' | 'invite_sent';
  readyAvatars: ReadyAvatarView[];
  /** The family's plan has ended: the child stays on the roster and calls are paused. */
  planEnded?: boolean;
  /** The daycare's own demo family. */
  demo?: boolean;
}

/** GET /api/billing/offering: which store offering the app shows. 'daycare' is the plan without a free trial. */
export interface BillingOfferingView {
  offering: 'daycare' | 'default';
}

/** An approved parent avatar a caregiver can call. `parentName` is the parent's first name (for "Send to Sarah"). */
export interface ReadyAvatarView {
  avatarId: string;
  parentTitle: string;
  parentName?: string;
  /** The parent avatar's own face, a signed media URL (1 hour). Omitted when the avatar has no photo. */
  photoUrl?: string;
  /** True when the platform has switched this avatar off: show "Not available right now". */
  disabled?: boolean;
}

/** GET /api/caregiver/children: a home caregiver's children, shaped like a roster tile. */
export interface CaregiverChild {
  id: string;
  name: string;
  photoUrl?: string;
  readyAvatars: ReadyAvatarView[];
  familyLabel: string;
}

/** GET /api/orgs/:id/my-classrooms */
export interface MyClassroom {
  id: string;
  orgId: string;
  name: string;
  emoji: string | null;
  assetKey: string | null;
}

/** GET /api/orgs/:id/staff/switch */
export interface StaffSwitchEntry {
  userId: string;
  name: string;
  hasPin: boolean;
}

export interface DashboardView {
  readyCount: number;
  todaySessions: number;
  monthSessions: number;
  monthCostUsd: number;
  openFlags: {
    id: string;
    sessionId: string;
    childName: string;
    category: FlagCategory;
    quote: string | null;
    severity: Severity;
    createdAt: number;
  }[];
}

/** GET /api/orgs/:id. `logoUrl` is a signed URL (1 hour), or null when there is no logo. */
export interface OrgView {
  id: string;
  name: string;
  address: string | null;
  timezone: string;
  logoKey: string | null;
  logoUrl: string | null;
  /** 'pending' and 'rejected' daycares can set up rooms and staff but not invite families or start calls. */
  status: 'pending' | 'approved' | 'rejected' | 'suspended';
  /** The plain reason the owner gave when rejecting; null otherwise. */
  rejectedReason: string | null;
  /** 'code': families join with an enrollment code (hackathon). 'email': they are invited by email (production). */
  inviteMode: 'email' | 'code';
  role: 'admin' | 'teacher';
}

/** One emailed family invite (admin). Cancelled ones are not listed. `paying` is only set for a joined family. */
export interface FamilyInviteView {
  id: string;
  /** `p•••@gmail.com`: the daycare never sees the full address again. */
  emailMasked: string;
  childName: string;
  classroomId: string | null;
  status: 'sent' | 'opened' | 'joined' | 'cancelled' | 'declined' | 'expired';
  sentAt: number;
  expiresAt: number;
  paying?: boolean;
}

/** GET /api/orgs/:id/classrooms (admin). */
export interface ClassroomView {
  id: string;
  orgId: string;
  name: string;
  emoji: string | null;
  assetKey: string | null;
  staffUserIds: string[];
}

/** GET /api/orgs/:id/staff (admin). */
export interface StaffMember {
  userId: string;
  name: string;
  email: string;
  role: 'admin' | 'teacher';
  hasPin: boolean;
  classroomIds: string[];
}

/** GET /api/orgs/:id/enrollments (admin). `inviteCode` is the parent invite, good for 7 days from `createdAt`. */
export interface EnrollmentView {
  id: string;
  orgId: string;
  classroomId: string;
  childName: string;
  inviteCode: string;
  childId: string | null;
  status: 'invited' | 'linked';
  createdAt: number;
}

export interface CaregiversView {
  daycare?: {
    connectionId: string;
    org: { id: string; name: string };
    teachers: { userId: string; name: string }[];
    transcriptAccess: boolean;
  };
  home: { connectionId: string; userId: string; name: string; transcriptAccess: boolean }[];
}


/** One parent-made nanny login (GET /families/:familyId/nannies). */
export interface NannyView {
  userId: string;
  name: string;
  username: string;
  childIds: string[];
}
export interface NannyListResponse {
  nannies: NannyView[];
}
/** POST /families/:familyId/nannies */
export interface NannyCreateResponse {
  userId: string;
  username: string;
  name: string;
}
/** POST /nanny/sign-in: a one-time Clerk ticket (`signIn.create({ strategy: 'ticket', ticket })`). */
export interface NannySignInResponse {
  ticket: string;
}

/** GET /api/platform/status (public): what every app needs before it shows anything. */
export interface PlatformStatus {
  banner: { text: string; level: 'info' | 'warning'; endsAt: number | null } | null;
  callsPaused: boolean;
}
