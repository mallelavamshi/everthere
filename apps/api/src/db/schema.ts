import { sqliteTable, text, integer, real, primaryKey, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

// Keep in exact sync with migrations/*.sql (enforced by test/schema-sync.test.ts).
// Timestamps: integer epoch ms. JSON: text. Booleans: integer 0/1.

export const user = sqliteTable('user', {
  id: text('id').primaryKey(), // Clerk user id
  name: text('name').notNull(),
  email: text('email').notNull(),
  avatarEmoji: text('avatar_emoji'),
  createdAt: integer('created_at').notNull(),
  isDemo: integer('is_demo').notNull().default(0),
  parentConsentAt: integer('parent_consent_at'), // 0007
  // 0009
  suspendedAt: integer('suspended_at'),
  suspendedReason: text('suspended_reason'),
});

export const org = sqliteTable('org', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  logoKey: text('logo_key'),
  address: text('address'),
  timezone: text('timezone').notNull().default('UTC'),
  // 0009
  status: text('status', { enum: ['pending', 'approved', 'rejected', 'suspended'] }).notNull().default('pending'),
  licenceNumber: text('licence_number'),
  state: text('state'),
  phone: text('phone'),
  website: text('website'),
  directorName: text('director_name'),
  directorEmail: text('director_email'),
  rejectedReason: text('rejected_reason'),
  createdByOwner: integer('created_by_owner').notNull().default(0),
  approvedAt: integer('approved_at'),
  approvedBy: text('approved_by'),
  commissionCents: integer('commission_cents'),
  demoEnabled: integer('demo_enabled').notNull().default(1),
  demoMinutesMonthly: integer('demo_minutes_monthly'),
  demoTopupSeconds: integer('demo_topup_seconds').notNull().default(0),
  demoTopupWindowStart: integer('demo_topup_window_start'),
});

export const orgMember = sqliteTable(
  'org_member',
  {
    orgId: text('org_id').notNull(),
    userId: text('user_id').notNull(),
    role: text('role', { enum: ['admin', 'teacher'] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

export const family = sqliteTable('family', {
  id: text('id').primaryKey(),
  createdAt: integer('created_at').notNull(),
  // 0009
  suspendedAt: integer('suspended_at'),
  callsPausedAt: integer('calls_paused_at'),
  dailyMinutesCap: integer('daily_minutes_cap'),
  kind: text('kind', { enum: ['standard', 'daycare_demo'] }).notNull().default('standard'),
  orgId: text('org_id'),
});

export const familyMember = sqliteTable(
  'family_member',
  {
    familyId: text('family_id').notNull(),
    userId: text('user_id').notNull(),
    role: text('role', { enum: ['parent'] }).notNull().default('parent'),
  },
  (t) => [primaryKey({ columns: [t.familyId, t.userId] })],
);

export const child = sqliteTable(
  'child',
  {
    id: text('id').primaryKey(),
    familyId: text('family_id').notNull(),
    name: text('name').notNull(),
    photoKey: text('photo_key'),
    birthday: text('birthday'),
    timezone: text('timezone').notNull().default('UTC'),
  },
  (t) => [index('child_family_idx').on(t.familyId)],
);

export const avatar = sqliteTable(
  'avatar',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    napsterCompanionId: text('napster_companion_id'),
    napsterAgentId: text('napster_agent_id'),
    voiceId: text('voice_id'),
    photoKey: text('photo_key'),
    // 'retired': replaced by an approved redo, deleted once no live call uses it (no CHECK constraint: no migration).
    status: text('status', { enum: ['creating', 'ready', 'approved', 'failed', 'retired'] })
      .notNull()
      .default('creating'),
    approvedAt: integer('approved_at'),
    consentName: text('consent_name'),
    consentAt: integer('consent_at'),
    isSynthetic: integer('is_synthetic').notNull().default(0),
    parentTitle: text('parent_title').notNull().default(''),
    createdAt: integer('created_at').notNull().default(0),
    // 0007
    kind: text('kind', { enum: ['photo_stock', 'photo_voice', 'video'] }).notNull().default('photo_stock'),
    sourceVideoKey: text('source_video_key'),
    sourceVoiceKey: text('source_voice_key'),
    rawDeleteAfter: integer('raw_delete_after'),
    gender: text('gender'),
    ethnicity: text('ethnicity'),
    // 0009
    disabledAt: integer('disabled_at'),
    disabledReason: text('disabled_reason'),
    retryOf: text('retry_of'),
    retiredByOwnerAt: integer('retired_by_owner_at'), // the owner retired it: never cleaned up, call history stays
  },
  (t) => [index('avatar_user_idx').on(t.userId)],
);

export const comfortPlan = sqliteTable(
  'comfort_plan',
  {
    childId: text('child_id').notNull(),
    avatarId: text('avatar_id').notNull(),
    parentTitle: text('parent_title').notNull(),
    nicknames: text('nicknames').notNull().default('[]'),
    tone: text('tone', { enum: ['calm', 'playful', 'soothing'] }).notNull().default('calm'),
    favorites: text('favorites').notNull().default('[]'),
    phrases: text('phrases').notNull().default('[]'),
    songTitle: text('song_title'),
    songLyrics: text('song_lyrics'),
    neverTopics: text('never_topics').notNull().default('[]'),
    todayNote: text('today_note'),
    todayNoteExpiresAt: integer('today_note_expires_at'),
  },
  (t) => [primaryKey({ columns: [t.childId, t.avatarId] })],
);

export const connection = sqliteTable(
  'connection',
  {
    id: text('id').primaryKey(),
    childId: text('child_id').notNull(),
    kind: text('kind', { enum: ['daycare', 'home'] }).notNull(),
    orgId: text('org_id'),
    caregiverUserId: text('caregiver_user_id'),
    transcriptAccess: integer('transcript_access').notNull().default(0),
  },
  (t) => [index('connection_child_idx').on(t.childId), index('connection_caregiver_idx').on(t.caregiverUserId)],
);

export const classroom = sqliteTable(
  'classroom',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull(),
    name: text('name').notNull(),
    emoji: text('emoji'),
  },
  (t) => [index('classroom_org_idx').on(t.orgId)],
);

export const classroomChild = sqliteTable(
  'classroom_child',
  {
    classroomId: text('classroom_id').notNull(),
    childId: text('child_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.classroomId, t.childId] })],
);

export const classroomStaff = sqliteTable(
  'classroom_staff',
  {
    classroomId: text('classroom_id').notNull(),
    userId: text('user_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.classroomId, t.userId] })],
);

export const staffPin = sqliteTable(
  'staff_pin',
  {
    userId: text('user_id').notNull(),
    orgId: text('org_id').notNull(),
    pinHash: text('pin_hash').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.orgId] })],
);

export const inviteCode = sqliteTable('invite_code', {
  code: text('code').primaryKey(),
  type: text('type').notNull(),
  payload: text('payload').notNull().default('{}'),
  createdBy: text('created_by').notNull(),
  expiresAt: integer('expires_at').notNull(),
  usedBy: text('used_by'),
  usedAt: integer('used_at'),
  claimNonce: text('claim_nonce'), // per-request nonce proving which redeem won the claim
});

export const comfortSession = sqliteTable(
  'comfort_session',
  {
    id: text('id').primaryKey(),
    napsterSessionId: text('napster_session_id'),
    childId: text('child_id'),
    avatarId: text('avatar_id').notNull(),
    caregiverUserId: text('caregiver_user_id').notNull(),
    orgId: text('org_id'),
    reason: text('reason'),
    startedAt: integer('started_at').notNull(),
    endedAt: integer('ended_at'),
    durationS: integer('duration_s'),
    costUsd: real('cost_usd'),
    moodAfter: text('mood_after'),
    caregiverNote: text('caregiver_note'),
    summary: text('summary'),
    moodSignal: text('mood_signal'),
    status: text('status').notNull().default('active'),
    kind: text('kind', { enum: ['child', 'test'] }).notNull().default('child'),
    transcriptJson: text('transcript_json'),
    napsterStatus: text('napster_status'),
    endedReason: text('ended_reason'),
    maxCallMs: integer('max_call_ms'), // 0007: call-length rule frozen at call start
  },
  (t) => [
    index('comfort_session_child_idx').on(t.childId),
    index('comfort_session_napster_idx').on(t.napsterSessionId),
    index('comfort_session_status_idx').on(t.status),
  ],
);

export const sessionFlag = sqliteTable(
  'session_flag',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    source: text('source', { enum: ['live', 'manual', 'post'] }).notNull(), // live/manual via API; post from analysis
    category: text('category').notNull(),
    quote: text('quote'),
    severity: text('severity').notNull(),
    createdAt: integer('created_at').notNull(),
    acknowledgedBy: text('acknowledged_by'),
    acknowledgedAt: integer('acknowledged_at'),
  },
  (t) => [index('session_flag_session_idx').on(t.sessionId)],
);

export const alert = sqliteTable(
  'alert',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    kind: text('kind', { enum: ['summary', 'flag', 'invite', 'avatar_ready', 'usage'] }).notNull(),
    refId: text('ref_id'),
    title: text('title').notNull(),
    body: text('body'),
    readAt: integer('read_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('alert_user_idx').on(t.userId, t.createdAt)],
);

export const usageLedger = sqliteTable('usage_ledger', {
  day: text('day').primaryKey(),
  minutes: real('minutes').notNull().default(0),
  costUsd: real('cost_usd').notNull().default(0),
});

export const webhookEvent = sqliteTable('webhook_event', {
  eventId: text('event_id').primaryKey(),
  receivedAt: integer('received_at').notNull(),
});

export const enrollment = sqliteTable(
  'enrollment',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull(),
    classroomId: text('classroom_id').notNull(),
    childName: text('child_name').notNull(),
    inviteCode: text('invite_code').notNull(),
    childId: text('child_id'),
    status: text('status', { enum: ['invited', 'linked'] }).notNull().default('invited'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('enrollment_org_idx').on(t.orgId)],
);

export const device = sqliteTable('device', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  registeredBy: text('registered_by').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const pinAttempt = sqliteTable(
  'pin_attempt',
  {
    deviceId: text('device_id').notNull(),
    at: integer('at').notNull(),
    orgId: text('org_id'), // 0003: target of the attempt (nullable for pre-0003 rows)
    teacherUserId: text('teacher_user_id'),
  },
  (t) => [
    index('pin_attempt_device_idx').on(t.deviceId, t.at),
    index('pin_attempt_target_idx').on(t.orgId, t.teacherUserId, t.at),
  ],
);

export const creditGuard = sqliteTable('credit_guard', {
  id: integer('id').primaryKey(), // always 1 (CHECK constraint in migration)
  capUsd: real('cap_usd').notNull().default(120),
  spentUsd: real('spent_usd').notNull().default(0),
  periodStart: integer('period_start'), // 0009
});

export const rateLimit = sqliteTable(
  'rate_limit',
  {
    key: text('key').notNull(),
    windowStart: integer('window_start').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);

export const demoPersona = sqliteTable('demo_persona', {
  persona: text('persona').primaryKey(), // 'parent' | 'teacher'
  userId: text('user_id').notNull(),
});

export const demoFixture = sqliteTable('demo_fixture', {
  id: integer('id').primaryKey(), // always 1 (CHECK constraint in migration)
  json: text('json').notNull(),
  seededAt: integer('seeded_at').notNull(),
  firstSeededAt: integer('first_seeded_at'), // 0006: earliest seed time (reset cutoff); null = seeded_at
});

export const nannyLogin = sqliteTable(
  'nanny_login',
  {
    userId: text('user_id').primaryKey(),
    familyId: text('family_id').notNull(),
    username: text('username').notNull(),
    usernameLc: text('username_lc').notNull(),
    passwordHash: text('password_hash').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: integer('created_at').notNull(),
    passwordChangedAt: integer('password_changed_at'),
    lastSignInAt: integer('last_sign_in_at'),
  },
  (t) => [uniqueIndex('nanny_login_username_lc_unique').on(t.usernameLc), index('nanny_login_family_idx').on(t.familyId)],
);

export const childProfile = sqliteTable('child_profile', {
  childId: text('child_id').primaryKey(),
  loves: text('loves').notNull().default('[]'),
  people: text('people').notNull().default('[]'),
  comfortThings: text('comfort_things').notNull().default('[]'),
  words: text('words').notNull().default('[]'),
  neverTopics: text('never_topics').notNull().default('[]'),
  hardThings: text('hard_things').notNull().default(''),
  updatedAt: integer('updated_at').notNull().default(0),
});

export const childMemory = sqliteTable(
  'child_memory',
  {
    id: text('id').primaryKey(),
    childId: text('child_id').notNull(),
    text: text('text').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('child_memory_child_idx').on(t.childId)],
);

export const childStory = sqliteTable(
  'child_story',
  {
    id: text('id').primaryKey(),
    childId: text('child_id').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('child_story_child_idx').on(t.childId)],
);

export const childRules = sqliteTable('child_rules', {
  childId: text('child_id').primaryKey(),
  maxCallMin: integer('max_call_min').notNull().default(10),
  callsPerDay: integer('calls_per_day').default(3), // NULL = no limit
  quietStart: text('quiet_start'), // 'HH:MM'
  quietEnd: text('quiet_end'),
  notifyOnStart: integer('notify_on_start').notNull().default(1),
});

export const familySubscription = sqliteTable('family_subscription', {
  familyId: text('family_id').primaryKey(),
  status: text('status', { enum: ['active', 'trial', 'grace', 'cancelled', 'expired'] }).notNull(),
  isTrial: integer('is_trial').notNull().default(0),
  subStartedAt: integer('sub_started_at'),
  periodEnd: integer('period_end'),
  productId: text('product_id'),
  updatedAt: integer('updated_at').notNull(),
});

export const minutePack = sqliteTable(
  'minute_pack',
  {
    id: text('id').primaryKey(),
    familyId: text('family_id').notNull(),
    minutes: integer('minutes').notNull(),
    purchasedAt: integer('purchased_at').notNull(),
    storeTxnId: text('store_txn_id').notNull(),
  },
  (t) => [uniqueIndex('minute_pack_store_txn_unique').on(t.storeTxnId), index('minute_pack_family_idx').on(t.familyId)],
);

export const usageEntry = sqliteTable(
  'usage_entry',
  {
    sessionId: text('session_id').primaryKey(),
    familyId: text('family_id').notNull(),
    seconds: integer('seconds').notNull(),
    windowStart: integer('window_start').notNull(),
    createdAt: integer('created_at').notNull(),
    /** The window's included seconds when this was counted (0: no usable plan). Migration 0008. */
    includedS: integer('included_s').notNull().default(0),
  },
  (t) => [index('usage_entry_family_window_idx').on(t.familyId, t.windowStart)],
);

export const pushToken = sqliteTable(
  'push_token',
  {
    token: text('token').primaryKey(),
    userId: text('user_id').notNull(),
    platform: text('platform').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('push_token_user_idx').on(t.userId)],
);

export const revenuecatEvent = sqliteTable('revenuecat_event', {
  eventId: text('event_id').primaryKey(),
  receivedAt: integer('received_at').notNull(),
  // 0009
  familyId: text('family_id'),
  type: text('type'),
  productId: text('product_id'),
  periodType: text('period_type'),
  priceUsd: real('price_usd'),
  cancelReason: text('cancel_reason'),
  eventAt: integer('event_at'),
  outcome: text('outcome'), // applied | duplicate | ignored:<reason>
  storeOrderId: text('store_order_id'),
});

export const upload = sqliteTable(
  'upload',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    key: text('key').notNull(),
    r2UploadId: text('r2_upload_id'),
    purpose: text('purpose').notNull(),
    createdAt: integer('created_at').notNull(),
    completedAt: integer('completed_at'),
  },
  (t) => [index('upload_user_idx').on(t.userId)],
);

// ---- 0009: owner console and daycare program ----

export const ownerStaff = sqliteTable('owner_staff', {
  email: text('email').primaryKey(),
  role: text('role').notNull(),
  addedBy: text('added_by').notNull(),
  addedAt: integer('added_at').notNull(),
  removedAt: integer('removed_at'),
});

// Append-only: triggers audit_log_no_update / audit_log_no_delete abort any change.
export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    at: integer('at').notNull(),
    actorEmail: text('actor_email').notNull(),
    actorRole: text('actor_role').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    reason: text('reason'),
    detailsJson: text('details_json'),
  },
  (t) => [index('audit_log_at_idx').on(t.at)],
);

export const platformSetting = sqliteTable('platform_setting', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: integer('updated_at').notNull(),
  updatedBy: text('updated_by'),
});

export const flagReview = sqliteTable('flag_review', {
  flagId: text('flag_id').primaryKey(),
  status: text('status').notNull(),
  note: text('note'),
  reviewedBy: text('reviewed_by'),
  reviewedAt: integer('reviewed_at'),
});

export const planGrant = sqliteTable(
  'plan_grant',
  {
    id: text('id').primaryKey(),
    familyId: text('family_id').notNull(),
    startsAt: integer('starts_at').notNull(),
    endsAt: integer('ends_at').notNull(),
    reason: text('reason').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: integer('created_at').notNull(),
    revokedAt: integer('revoked_at'),
  },
  (t) => [index('plan_grant_family_idx').on(t.familyId)],
);

export const creditGuardMonth = sqliteTable('credit_guard_month', {
  month: text('month').primaryKey(), // 'YYYY-MM'
  spentUsd: real('spent_usd').notNull().default(0),
  capUsd: real('cap_usd'),
});

export const opsEvent = sqliteTable(
  'ops_event',
  {
    id: text('id').primaryKey(),
    at: integer('at').notNull(),
    source: text('source').notNull(),
    kind: text('kind').notNull(),
    statusCode: integer('status_code'),
    route: text('route'),
    detail: text('detail'),
  },
  (t) => [index('ops_event_source_at_idx').on(t.source, t.at)],
);

export const cronRun = sqliteTable(
  'cron_run',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at'),
    ok: integer('ok'),
    countsJson: text('counts_json'),
  },
  (t) => [index('cron_run_name_started_idx').on(t.name, t.startedAt)],
);

export const deletionRequest = sqliteTable('deletion_request', {
  id: text('id').primaryKey(),
  receivedAt: integer('received_at').notNull(),
  channel: text('channel').notNull(),
  requesterEmail: text('requester_email'),
  familyId: text('family_id'),
  status: text('status').notNull(),
  dueAt: integer('due_at'),
  completedAt: integer('completed_at'),
  note: text('note'),
  eraseUserIds: text('erase_user_ids'), // JSON array: the parents a carry-out is erasing (so a retry can finish)
});

export const cleanupCandidate = sqliteTable('cleanup_candidate', {
  r2Key: text('r2_key').primaryKey(),
  reason: text('reason').notNull(),
  size: integer('size'),
  foundAt: integer('found_at').notNull(),
  deletedAt: integer('deleted_at'),
});

export const familyInvite = sqliteTable(
  'family_invite',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull(),
    classroomId: text('classroom_id'),
    childName: text('child_name').notNull(),
    emailLc: text('email_lc').notNull(),
    tokenHash: text('token_hash').notNull(),
    status: text('status').notNull(),
    sentAt: integer('sent_at').notNull(),
    openedAt: integer('opened_at'),
    joinedAt: integer('joined_at'),
    familyId: text('family_id'),
    childId: text('child_id'),
    expiresAt: integer('expires_at').notNull(),
    resendCount: integer('resend_count').notNull().default(0),
  },
  (t) => [
    uniqueIndex('family_invite_token_hash_unique').on(t.tokenHash),
    index('family_invite_email_idx').on(t.emailLc),
    index('family_invite_org_idx').on(t.orgId),
  ],
);

export const daycareReferral = sqliteTable('daycare_referral', {
  familyId: text('family_id').primaryKey(),
  orgId: text('org_id').notNull(),
  inviteId: text('invite_id'),
  joinedAt: integer('joined_at').notNull(),
  eligible: integer('eligible').notNull().default(1),
  ineligibleReason: text('ineligible_reason'),
  firstPaidAt: integer('first_paid_at'),
  realCalls: integer('real_calls').notNull().default(0),
  paidMonths: integer('paid_months').notNull().default(0),
  status: text('status').notNull(),
  amountCents: integer('amount_cents'),
  lastEvaluatedAt: integer('last_evaluated_at'),
});

export const daycareLedger = sqliteTable('daycare_ledger', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  familyId: text('family_id'),
  kind: text('kind').notNull(),
  amountCents: integer('amount_cents').notNull(),
  createdAt: integer('created_at').notNull(),
  statementId: text('statement_id'),
});

export const daycareStatement = sqliteTable('daycare_statement', {
  id: text('id').primaryKey(),
  orgId: text('org_id').notNull(),
  periodMonth: text('period_month').notNull(),
  totalCents: integer('total_cents').notNull(),
  status: text('status').notNull(),
  paidAt: integer('paid_at'),
  paidReference: text('paid_reference'),
  paidBy: text('paid_by'),
});

export const demoAvatar = sqliteTable('demo_avatar', {
  id: text('id').primaryKey(),
  sourceAvatarId: text('source_avatar_id'),
  napsterAgentId: text('napster_agent_id'),
  napsterCompanionId: text('napster_companion_id'),
  photoKey: text('photo_key'),
  parentTitle: text('parent_title').notNull(),
  addedAt: integer('added_at').notNull(),
  removedAt: integer('removed_at'),
});

export type UserRow = typeof user.$inferSelect;
