import { buildAgentInstructions, customVoice, isCustomVoice, type AvatarCreateBody, type AvatarKind } from '@everthere/shared';
import type { Env } from '../env';
import { NapsterError, type NapsterClient, type ProviderSettings } from '../napster/client';
import { MEDIA_URL_TTL_MS, signMediaUrl } from '../routes/media';
import { apiError } from '../http';
import { twinClientId } from '../lib/clientIds';
import { newId } from '../lib/ids';
import { recordOps } from './ops';
import { AVATAR_READY_BODY, PUSH_TITLE, type Notify } from './notify';

/** The slice of the Napster client the avatar flows use (injectable for tests). */
export type AvatarNapster = Pick<
  NapsterClient,
  'createCompanion' | 'createDigitalTwin' | 'listEthnicities' | 'getCompanion' | 'createAgent' | 'patchAgent' | 'createConnection' | 'deleteAgent' | 'deleteCompanion'
>;

/** `retired`: replaced by an approved redo, waiting for a live call on it to end before it is deleted. */
export type AvatarStatus = 'creating' | 'ready' | 'approved' | 'failed' | 'retired';

export type AvatarRow = {
  id: string;
  user_id: string;
  napster_companion_id: string | null;
  napster_agent_id: string | null;
  voice_id: string | null;
  photo_key: string | null;
  status: AvatarStatus;
  approved_at: number | null;
  consent_name: string | null;
  consent_at: number | null;
  is_synthetic: number;
  parent_title: string;
  created_at: number;
  kind: AvatarKind;
  source_video_key: string | null;
  source_voice_key: string | null;
  /** Set on approval: the raw source recordings (video, voice) are deleted after this (cron). The photo stays. */
  raw_delete_after: number | null;
  gender: string | null;
  ethnicity: string | null;
  disabled_at: number | null;
  /** Set when the owner retired it: the replaced-avatar cleanup never deletes it. */
  retired_by_owner_at: number | null;
};

export const CREATE_TIMEOUT_MS = 30 * 60_000;
/** A v2 (video) twin takes a few hours at Napster (spec 7.2): give it a day before calling it failed. */
export const VIDEO_CREATE_TIMEOUT_MS = 24 * 60 * 60_000;
export const createTimeoutMs = (a: Pick<AvatarRow, 'kind'>): number => (a.kind === 'video' ? VIDEO_CREATE_TIMEOUT_MS : CREATE_TIMEOUT_MS);

/**
 * Whether a Napster companion has finished generating. Observed on the device spike (docs/notes/napster-events.md 4):
 * `pending` -> `generationCompleted` -> `readyToUse`; stock companions report `completed`. Only `readyToUse`
 * (and stock `completed`) is ready: `previewUrl` is filled while still pending, so no picture field is trusted.
 */
export function companionReadiness(companion: unknown): 'creating' | 'ready' | 'failed' {
  if (typeof companion !== 'object' || companion === null) return 'creating';
  const c = companion as Record<string, unknown>;
  const texts = (['status', 'generationStatus'] as const).map((f) => c[f]).filter((v): v is string => typeof v === 'string' && v !== '');
  // Failure wins over ready.
  if (texts.some((t) => /(fail|error)/i.test(t))) return 'failed';
  if (c.status === 'readyToUse' || c.status === 'completed') return 'ready';
  return 'creating';
}

/**
 * Every agent's provider settings (new agents here and in the seed; the same object PATCHes an existing agent).
 * Device test P-4: the phone or tablet sits on a classroom table, so room speech reached the agent and cut the avatar
 * off mid-sentence. `farField` noise reduction is Napster's setting for a mic at a distance. Turn detection is left
 * at Napster's defaults on purpose (fix round 1): young children pause mid-sentence, and a stricter threshold or a
 * shorter silence window risks cutting them off; an override would need a device test first.
 */
export const AGENT_AUDIO = {
  noiseReduction: { type: 'farField' },
} as const satisfies Pick<ProviderSettings, 'noiseReduction'>;

export const agentProviderSettings = (instructions: string): ProviderSettings => ({
  instructions,
  temperature: 0.6,
  noiseReduction: { ...AGENT_AUDIO.noiseReduction },
});

/**
 * What every agent carries besides its prompt (task 32), for new agents here and in the seed and for the agent sync:
 * - the shared FAQ collection (gentle, rule-keeping answers to what children ask) and knowledge base (calm-down
 *   stories and breathing games), when their ids are configured;
 * - no Napster idle timeout: a child resting quietly at nap time must not be cut off after 3 minutes; our own
 *   10-minute cap (LIMITS.sessionMaxMs) ends every call.
 */
export function agentResources(env: Partial<Pick<Env, 'NAPSTER_FAQ_COLLECTION_ID' | 'NAPSTER_KNOWLEDGE_BASE_ID'>>): {
  disableIdleTimeout: true;
  faqCollections?: string[];
  knowledgeBaseId?: string;
} {
  const faq = env.NAPSTER_FAQ_COLLECTION_ID?.trim();
  const kb = env.NAPSTER_KNOWLEDGE_BASE_ID?.trim();
  return { disableIdleTimeout: true, ...(faq ? { faqCollections: [faq] } : {}), ...(kb ? { knowledgeBaseId: kb } : {}) };
}

export const firstNameOf = (fullName: string): string => fullName.trim().split(/\s+/)[0] || 'Parent';
/** Everything after the first name ("Pat Q Doe" -> "Q Doe"); '' for a single name. */
export const lastNameOf = (fullName: string): string => fullName.trim().split(/\s+/).slice(1).join(' ');

/** Warm, generic persona: no child specifics. */
export function companionDescription(firstName: string, parentTitle: string): string {
  return `A warm, gentle, caring ${parentTitle} figure named ${firstName}, who comforts young children with a soft smile and a kind, reassuring manner.`;
}

export async function pictureUrl(env: Env, photoKey: string): Promise<string> {
  return signMediaUrl(env, photoKey, MEDIA_URL_TTL_MS);
}

/** Links handed to Napster for digital-twin creation live a day: Napster may fetch a video hours later. */
export const TWIN_SOURCE_URL_TTL_MS = 24 * 60 * 60_000;
export async function twinSourceUrl(env: Env, key: string): Promise<string> {
  return signMediaUrl(env, key, TWIN_SOURCE_URL_TTL_MS);
}

export async function loadAvatar(env: Pick<Env, 'DB'>, id: string): Promise<AvatarRow | null> {
  return env.DB.prepare('SELECT * FROM avatar WHERE id = ?').bind(id).first<AvatarRow>();
}

/**
 * Advances a `creating` avatar: companion ready -> create the agent once -> `ready`;
 * companion failed, or creating for over 30 minutes (a day for a video twin) -> `failed`. Idempotent; also used by the cron.
 * Transient Napster errors leave the avatar `creating` (retried on the next poll).
 */
export async function advanceAvatar(env: Env, napster: AvatarNapster, avatar: AvatarRow, now = Date.now(), notify?: Notify): Promise<AvatarRow> {
  if (avatar.status !== 'creating') return avatar;

  // Only the writer whose update turned the avatar `ready` tells the owner (never throws).
  const announceReady = async (): Promise<void> => {
    await notify?.([avatar.user_id], {
      title: PUSH_TITLE,
      body: AVATAR_READY_BODY,
      data: { route: '/parent/avatar', kind: 'avatar_ready', avatarId: avatar.id },
    });
  };

  let readiness: 'creating' | 'ready' | 'failed' = 'creating';
  if (avatar.napster_companion_id) {
    try {
      readiness = companionReadiness(await napster.getCompanion(avatar.napster_companion_id));
    } catch (e) {
      console.error('getCompanion failed', avatar.id, e);
    }
  }

  const setStatus = async (status: AvatarStatus): Promise<AvatarRow> => {
    // Guarded on the companion id so a concurrent photo change (new companion) is never overwritten.
    const res = await env.DB
      .prepare(`UPDATE avatar SET status = ? WHERE id = ? AND status = 'creating' AND napster_companion_id IS ?`)
      .bind(status, avatar.id, avatar.napster_companion_id)
      .run();
    if (status === 'ready' && res.meta.changes) await announceReady();
    return (await loadAvatar(env, avatar.id)) ?? avatar;
  };

  if (readiness === 'failed') return setStatus('failed');
  if (readiness === 'creating') {
    return now - avatar.created_at > createTimeoutMs(avatar) ? setStatus('failed') : avatar;
  }

  // Ready: create the agent exactly once.
  if (avatar.napster_agent_id) return setStatus('ready');
  const owner = await env.DB.prepare('SELECT name FROM user WHERE id = ?').bind(avatar.user_id).first<{ name: string }>();
  const flagId = env.NAPSTER_FLAG_FUNCTION_ID;
  if (!flagId) console.warn('NAPSTER_FLAG_FUNCTION_ID is empty: creating the agent without the flag_concern tool');
  // Napster rejects agents without a voice (400 VoiceIdRequired): refuse here rather than call it.
  if (!avatar.voice_id) {
    console.error('avatar has no voice_id; not creating its agent', avatar.id);
    return now - avatar.created_at > createTimeoutMs(avatar) ? setStatus('failed') : avatar;
  }
  let agentId: string;
  try {
    ({ id: agentId } = await napster.createAgent({
      companionId: avatar.napster_companion_id!,
      name: `everthere-${avatar.id}-${avatar.napster_companion_id!.slice(-6)}`,
      // A digital twin's own cloned voice (`custom:<id>`) is not a stock voice: omit voiceId and the twin speaks with it.
      ...(isCustomVoice(avatar.voice_id) ? {} : { voiceId: avatar.voice_id }),
      language: 'en',
      mode: 'conversation',
      providerSettings: agentProviderSettings(buildAgentInstructions(firstNameOf(owner?.name ?? ''), avatar.parent_title)),
      functions: flagId ? [flagId] : [],
      ...agentResources(env),
    }));
  } catch (e) {
    console.error('createAgent failed', avatar.id, e);
    return now - avatar.created_at > createTimeoutMs(avatar) ? setStatus('failed') : avatar;
  }
  const res = await env.DB
    .prepare(
      `UPDATE avatar SET napster_agent_id = ?, status = 'ready'
       WHERE id = ? AND status = 'creating' AND napster_agent_id IS NULL AND napster_companion_id IS ? AND voice_id IS ?`,
    )
    .bind(agentId, avatar.id, avatar.napster_companion_id, avatar.voice_id)
    .run();
  if (res.meta.changes) await announceReady();
  if (!res.meta.changes) {
    const cur = await loadAvatar(env, avatar.id);
    if (cur && cur.status === 'creating' && cur.napster_companion_id === avatar.napster_companion_id && !cur.napster_agent_id) {
      // Only the voice changed meanwhile: adopt the agent and apply the current voice.
      const r2 = await env.DB
        .prepare(`UPDATE avatar SET napster_agent_id = ?, status = 'ready' WHERE id = ? AND status = 'creating' AND napster_agent_id IS NULL AND napster_companion_id IS ?`)
        .bind(agentId, avatar.id, avatar.napster_companion_id)
        .run();
      if (r2.meta.changes) {
        await announceReady();
        if (cur.voice_id && !isCustomVoice(cur.voice_id)) await napster.patchAgent(agentId, { voiceId: cur.voice_id }).catch((e) => console.error('voice patch failed', avatar.id, e));
        return (await loadAvatar(env, avatar.id)) ?? avatar;
      }
    }
    console.warn('avatar changed while its agent was being created; deleting the losing agent', avatar.id, agentId);
    await napster.deleteAgent(agentId).catch((e) => console.error('deleteAgent failed', agentId, e));
  }
  return (await loadAvatar(env, avatar.id)) ?? avatar;
}

// ---- raw files, redo limit, approval (Task 14) --------------------------------------------------------------------

/**
 * Raw source recordings (video, voice) are kept this long after approval, then deleted by the cron. The photo is
 * kept: it is the display image on parent and caregiver screens, and goes only with the avatar itself.
 */
export const RAW_KEEP_MS = 7 * 24 * 60 * 60_000;
export const AVATAR_CREATES_PER_MONTH = 3;
export const REDO_LIMIT_MESSAGE = 'You can redo your avatar 3 times a month';

/** Every R2 object an avatar row points at (deleted with the avatar). */
const allKeys = (a: Pick<AvatarRow, 'photo_key' | 'source_video_key' | 'source_voice_key'>): string[] =>
  [a.photo_key, a.source_video_key, a.source_voice_key].filter((k): k is string => !!k);
/** The raw source recordings only (deleted 7 days after approval). */
const sourceKeys = (a: Pick<AvatarRow, 'source_video_key' | 'source_voice_key'>): string[] =>
  [a.source_video_key, a.source_voice_key].filter((k): k is string => !!k);

/**
 * Best-effort: deletes the R2 objects and their upload rows, skipping any key an avatar row (other than
 * `exceptAvatarId`) still points at: a redo may reuse the earlier selfie or voice. Failures are logged, never thrown.
 */
export async function deleteRawFiles(env: Pick<Env, 'DB' | 'MEDIA'>, keys: string[], exceptAvatarId: string | null = null): Promise<void> {
  if (!keys.length) return;
  const { results: inUse } = await env.DB
    .prepare(
      `SELECT k.value AS key FROM json_each(?) k
       WHERE EXISTS (SELECT 1 FROM avatar a WHERE a.id IS NOT ? AND k.value IN (a.photo_key, a.source_video_key, a.source_voice_key))
          OR EXISTS (SELECT 1 FROM demo_avatar d WHERE d.removed_at IS NULL AND d.photo_key = k.value)`,
    )
    .bind(JSON.stringify(keys), exceptAvatarId)
    .all<{ key: string }>();
  const keep = new Set(inUse.map((r) => r.key));
  const doomed = keys.filter((k) => !keep.has(k));
  for (const key of doomed) {
    try {
      await env.MEDIA.delete(key);
    } catch (e) {
      console.error('R2 delete failed', key, e);
    }
  }
  if (doomed.length) {
    await env.DB
      .prepare(`DELETE FROM upload WHERE key IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(doomed))
      .run()
      .catch((e) => console.error('upload row cleanup failed', e));
  }
}

/**
 * The monthly creation counter lives in `rate_limit` under `avatar-create:<userId>`. Its `window_start` column holds
 * the START OF NEXT MONTH (UTC), i.e. the end of the counting window: the nightly prune drops windows whose
 * window_start is in the past, so keying on the month's end keeps the row for the whole month. Counting rows of
 * `avatar` would not work: an approved redo deletes the older row.
 */
function creationWindow(userId: string, now: number): { key: string; windowEnd: number } {
  const d = new Date(now);
  return { key: `avatar-create:${userId}`, windowEnd: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) };
}

/**
 * Reserves one of this month's avatar creations atomically, or throws INVALID when all are used. The caller must
 * `releaseCreation` if Napster then refuses, so only creations Napster accepted count.
 */
export async function reserveCreation(env: Pick<Env, 'DB'>, userId: string, now = Date.now()): Promise<void> {
  const { key, windowEnd } = creationWindow(userId, now);
  const row = await env.DB
    .prepare(
      `INSERT INTO rate_limit (key, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(key, windowEnd)
    .first<{ count: number }>();
  if ((row?.count ?? 1) > AVATAR_CREATES_PER_MONTH) {
    await releaseCreation(env, userId, now);
    throw apiError('INVALID', REDO_LIMIT_MESSAGE);
  }
}

export async function releaseCreation(env: Pick<Env, 'DB'>, userId: string, now = Date.now()): Promise<void> {
  const { key, windowEnd } = creationWindow(userId, now);
  await env.DB
    .prepare('UPDATE rate_limit SET count = MAX(0, count - 1) WHERE key = ? AND window_start = ?')
    .bind(key, windowEnd)
    .run()
    .catch((e) => console.error('releaseCreation failed', userId, e));
}

/** A call on this avatar may still be live (the same statuses capOverdue closes). */
const LIVE_SESSION_ON = (avatarIdSql: string) =>
  `EXISTS (SELECT 1 FROM comfort_session s WHERE s.avatar_id = ${avatarIdSql} AND s.status IN ('pending', 'started', 'active') AND s.ended_at IS NULL)`;

/**
 * Approves a `ready` avatar (false if it isn't ready) and starts the 7-day raw-file clock. A redo replaces the
 * parent's OLDER avatars only now (older by created_at, then insertion order; avatars still `creating` and seeded
 * synthetic ones and a live demo-library source are left alone). Each older one is first `retired`: out of sight at once (no new calls, not listed),
 * its comfort plans moved to this avatar. Every step is guarded on this avatar still being approved, so concurrent
 * approvals can never wipe each other. `finishRetirement` then deletes it, now or (if a child is on a call with it)
 * from the cron once that call has ended.
 */
export async function approveAvatar(env: Env, napster: AvatarNapster, avatar: AvatarRow, now = Date.now()): Promise<boolean> {
  const res = await env.DB
    .prepare(
      `UPDATE avatar SET status = 'approved', approved_at = ?, raw_delete_after = COALESCE(raw_delete_after, ?)
       WHERE id = ? AND status = 'ready'`,
    )
    .bind(now, now + RAW_KEEP_MS, avatar.id)
    .run();
  if (!res.meta.changes) return false;
  if (avatar.is_synthetic) return true;

  const { results: olds } = await env.DB
    .prepare(
      `SELECT o.* FROM avatar o JOIN avatar n ON n.id = ?
       WHERE o.user_id = n.user_id AND o.id != n.id AND o.is_synthetic = 0 AND o.status NOT IN ('creating', 'retired')
         AND (o.created_at, o.rowid) < (n.created_at, n.rowid)
         AND NOT EXISTS (SELECT 1 FROM demo_avatar d WHERE d.removed_at IS NULL
                           AND (d.source_avatar_id = o.id OR (o.napster_agent_id IS NOT NULL AND d.napster_agent_id = o.napster_agent_id)))`,
    )
    .bind(avatar.id)
    .all<AvatarRow>();
  const stillApproved = `EXISTS (SELECT 1 FROM avatar n WHERE n.id = ? AND n.status = 'approved')`;
  for (const old of olds) {
    const [, , retired] = await env.DB.batch([
      // A plan the parent already wrote for the new avatar wins; the old one's other plans move over.
      env.DB.prepare(`UPDATE OR IGNORE comfort_plan SET avatar_id = ? WHERE avatar_id = ? AND ${stillApproved}`).bind(avatar.id, old.id, avatar.id),
      env.DB.prepare(`DELETE FROM comfort_plan WHERE avatar_id = ? AND ${stillApproved}`).bind(old.id, avatar.id),
      env.DB.prepare(`UPDATE avatar SET status = 'retired' WHERE id = ? AND status NOT IN ('creating', 'retired') AND ${stillApproved}`).bind(old.id, avatar.id),
    ]);
    if (retired!.meta.changes) await finishRetirement(env, napster, old, avatar.id);
  }
  return true;
}

/**
 * Deletes a `retired` avatar unless a call on it is still live (then it waits for the cron): call history moves to
 * `successorId`, the row goes, then its Napster agent and companion (best-effort, logged) and every file of it that
 * no other avatar uses. True when it was deleted.
 */
export async function finishRetirement(env: Env, napster: AvatarNapster, old: AvatarRow, successorId: string): Promise<boolean> {
  const notLive = `NOT ${LIVE_SESSION_ON('?')}`;
  const [, gone] = await env.DB.batch([
    env.DB.prepare(`UPDATE comfort_session SET avatar_id = ? WHERE avatar_id = ? AND ${notLive}`).bind(successorId, old.id, old.id),
    env.DB.prepare(`DELETE FROM avatar WHERE id = ? AND status = 'retired' AND ${notLive}`).bind(old.id, old.id),
  ]);
  if (!gone!.meta.changes) return false;
  // Best-effort: a failure leaves an orphan at Napster (logged with its ids), never a broken approval.
  const keepAgent = await agentInUse(env, { avatarId: old.id, agentId: old.napster_agent_id, companionId: old.napster_companion_id });
  if (old.napster_agent_id && !keepAgent) {
    try {
      await napster.deleteAgent(old.napster_agent_id);
    } catch (e) {
      console.error('redo: deleteAgent failed', old.id, old.napster_agent_id, e);
    }
  }
  if (old.napster_companion_id && !keepAgent) {
    try {
      await napster.deleteCompanion(old.napster_companion_id);
    } catch (e) {
      console.error('redo: deleteCompanion failed', old.id, old.napster_companion_id, e);
    }
  }
  await deleteRawFiles(env, allKeys(old));
  return true;
}

/** Cron: finishes retirements that waited for a live call to end (successor: the owner's newest approved avatar). */
export async function finishDeferredRetirements(env: Env, napster: AvatarNapster, limit = 20): Promise<number> {
  const { results } = await env.DB
    .prepare(
      `SELECT o.*, (SELECT n.id FROM avatar n WHERE n.user_id = o.user_id AND n.status = 'approved' ORDER BY n.created_at DESC, n.rowid DESC LIMIT 1) AS successor_id
       FROM avatar o WHERE o.status = 'retired' AND o.retired_by_owner_at IS NULL AND NOT ${LIVE_SESSION_ON('o.id')} ORDER BY o.created_at LIMIT ${limit}`,
    )
    .all<AvatarRow & { successor_id: string | null }>();
  let done = 0;
  for (const o of results) {
    if (!o.successor_id) continue; // no approved avatar to hand the history to: keep it out of sight, retry later
    if (await finishRetirement(env, napster, o, o.successor_id)) done++;
  }
  return done;
}

/** Cron: deletes the raw source video and voice of avatars whose raw_delete_after has passed, then clears those keys. */
export async function deleteDueRawFiles(env: Env, now: number, limit = 20): Promise<number> {
  const { results } = await env.DB
    .prepare(
      `SELECT id, source_video_key, source_voice_key FROM avatar
       WHERE raw_delete_after IS NOT NULL AND raw_delete_after <= ?
       ORDER BY raw_delete_after LIMIT ${limit}`,
    )
    .bind(now)
    .all<Pick<AvatarRow, 'id' | 'source_video_key' | 'source_voice_key'>>();
  for (const a of results) {
    await deleteRawFiles(env, sourceKeys(a), a.id);
    // The photo is the display image: never touched here. Guarded on the keys read.
    await env.DB
      .prepare(
        `UPDATE avatar SET source_video_key = NULL, source_voice_key = NULL, raw_delete_after = NULL
         WHERE id = ? AND source_video_key IS ? AND source_voice_key IS ?`,
      )
      .bind(a.id, a.source_video_key, a.source_voice_key)
      .run();
  }
  return results.length;
}

// ---- starting a build (parent creation and owner retry) ------------------------------------------------------------

/**
 * Napster refusals the parent can fix by trying again, with plain copy. Everything else is our problem: a generic
 * INTERNAL. Codes as Napster documents them for companion and digital-twin creation.
 */
const RETRYABLE_CREATE_ERRORS: Record<string, string> = {
  VideoTooShort: 'We need at least 90 seconds of you talking. Please record again.',
  VideoMissingAudio: "We couldn't hear you in the video. Please record again somewhere quiet.",
  VideoUnsupportedFormat: "That video didn't work on our side. Please record it again in the app.",
  VideoValidationFailed: "We couldn't use that video. Please record again, facing the camera near a window.",
  ImageValidationNoFaceDetected: "We couldn't see your face clearly. Try again near a window.",
  ImageValidationMultipleFaceDetected: 'We could see more than one face. Please try again with only you in the picture.',
};
/** Account-level problems at Napster (twins not enabled, consent not on file): ops must fix them, not the parent. */
const OPS_CREATE_ERRORS = new Set(['CompanionV2NotEnabled', 'DigitalTwinConsentRequired']);

function createError(e: unknown, what: string): Error {
  if (e instanceof NapsterError) {
    const retry = RETRYABLE_CREATE_ERRORS[e.code];
    if (retry) return apiError('INVALID', retry);
    if (OPS_CREATE_ERRORS.has(e.code)) {
      console.error(`OPS: Napster refused ${what} with ${e.code}: the Napster account needs digital twins enabled / consent on file`, e);
      return apiError('INTERNAL', "We couldn't start your avatar right now. Please try again later.");
    }
  }
  console.error(`${what} failed`, e);
  return apiError('INTERNAL', 'Could not create the avatar right now');
}

export async function newCompanion(napster: AvatarNapster, env: Env, photoKey: string, firstName: string, parentTitle: string): Promise<string> {
  try {
    const { id } = await napster.createCompanion({
      description: companionDescription(firstName, parentTitle),
      firstName,
      pictureUrl: await pictureUrl(env, photoKey),
      version: 'v1',
    });
    return id;
  } catch (e) {
    throw createError(e, 'createCompanion');
  }
}

export type AvatarBuildInput = {
  userId: string;
  /** The parent's full name (the companion's first name and the twin's last name come from it). */
  userName: string;
  body: AvatarCreateBody;
  /** The failed avatar this build replaces (owner Retry). */
  retryOf?: string;
  /** Written in the same batch as the new row, given its id (the owner audit row). */
  extra?: (avatarId: string) => D1PreparedStatement[];
};

/**
 * Starts a Napster build (companion, or a digital twin) and inserts the `creating` avatar row. The caller owns the
 * monthly creation limit (`reserveCreation` / `releaseCreation`): a parent's own build counts, an owner Retry does not.
 */
export async function startAvatarBuild(env: Env, napster: AvatarNapster, input: AvatarBuildInput): Promise<AvatarRow> {
  const { userId, body: b } = input;
  const id = newId();
  const firstName = firstNameOf(input.userName);
  let companionId: string;
  let voiceId: string;
  if (b.kind === 'photo_stock') {
    companionId = await newCompanion(napster, env, b.photoKey, firstName, b.parentTitle);
    voiceId = b.voiceId;
  } else {
    const twin = {
      firstName,
      lastName: lastNameOf(input.userName) || lastNameOf(b.consentName) || firstName,
      description: companionDescription(firstName, b.parentTitle),
      gender: b.gender,
      ethnicity: b.ethnicity,
      externalClientId: await twinClientId(id),
      tags: { avatarId: id },
    };
    try {
      ({ id: companionId } = await napster.createDigitalTwin(
        b.kind === 'video'
          ? { ...twin, version: 'v2', videoUrl: await twinSourceUrl(env, b.videoKey) }
          : { ...twin, version: 'v1', pictureUrl: await twinSourceUrl(env, b.photoKey), voiceUrl: await twinSourceUrl(env, b.voiceKey) },
      ));
    } catch (e) {
      throw createError(e, `createDigitalTwin (${b.kind})`);
    }
    // The twin speaks with its own cloned voice: the agent gets no stock voiceId (the `custom:` case).
    voiceId = customVoice(companionId);
  }
  const now = Date.now();
  await env.DB.batch([
    env.DB
      .prepare(
        `INSERT INTO avatar (id, user_id, napster_companion_id, voice_id, photo_key, status, consent_name, consent_at, parent_title, created_at,
           kind, source_video_key, source_voice_key, gender, ethnicity, retry_of)
         VALUES (?, ?, ?, ?, ?, 'creating', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        userId,
        companionId,
        voiceId,
        b.photoKey ?? null,
        b.consentName,
        now,
        b.parentTitle,
        now,
        b.kind,
        b.kind === 'video' ? b.videoKey : null,
        b.kind === 'photo_voice' ? b.voiceKey : null,
        b.kind === 'photo_stock' ? null : b.gender,
        b.kind === 'photo_stock' ? null : b.ethnicity,
        input.retryOf ?? null,
      ),
    ...(input.extra?.(id) ?? []),
  ]);
  return (await loadAvatar(env, id))!;
}

// ---- owner: retry and retire (owner console) ------------------------------------------------------------------------

export const RECORDINGS_GONE = 'The recordings are gone. The parent needs to make a new avatar.';

/**
 * The creation input a retry would send, rebuilt from what the failed avatar kept (its raw recordings and photo), or
 * null when something it needs is gone (raw recordings are deleted after approval).
 */
export function retryBody(a: AvatarRow, userName: string): AvatarCreateBody | null {
  const consent = { consentName: a.consent_name?.trim() || userName.trim() || 'Parent', consentAccepted: true as const, parentTitle: a.parent_title };
  if (a.kind === 'photo_stock') {
    return a.photo_key && a.voice_id && !isCustomVoice(a.voice_id)
      ? { kind: 'photo_stock', photoKey: a.photo_key, voiceId: a.voice_id as Extract<AvatarCreateBody, { kind: 'photo_stock' }>['voiceId'], ...consent }
      : null;
  }
  const looks = a.gender && a.ethnicity ? { gender: a.gender as Extract<AvatarCreateBody, { kind: 'video' }>['gender'], ethnicity: a.ethnicity } : null;
  if (!looks) return null;
  if (a.kind === 'video') {
    return a.source_video_key ? { kind: 'video', videoKey: a.source_video_key, ...(a.photo_key ? { photoKey: a.photo_key } : {}), ...looks, ...consent } : null;
  }
  return a.photo_key && a.source_voice_key ? { kind: 'photo_voice', photoKey: a.photo_key, voiceKey: a.source_voice_key, ...looks, ...consent } : null;
}

/** Whether a retry can be started from this avatar's stored recordings and photo. */
export const canRetryAvatar = (a: AvatarRow): boolean => a.status === 'failed' && retryBody(a, '') != null;

/**
 * Owner Retry: starts a fresh Napster build from the failed avatar's stored recordings or photo, as a new `creating`
 * row linked by `retry_of`. The failed row stays for history. It does not touch the parent's monthly creation limit.
 */
export async function retryAvatar(env: Env, napster: AvatarNapster, failed: AvatarRow, _now: number, extra?: (avatarId: string) => D1PreparedStatement[]): Promise<AvatarRow> {
  const owner = await env.DB.prepare('SELECT name FROM user WHERE id = ?').bind(failed.user_id).first<{ name: string }>();
  const userName = owner?.name ?? '';
  const body = retryBody(failed, userName);
  if (!body) throw apiError('INVALID', RECORDINGS_GONE);
  return startAvatarBuild(env, napster, { userId: failed.user_id, userName, body, retryOf: failed.id, extra });
}

/** An avatar from the demo library: a live demo_avatar row points at it (by avatar id or Napster agent). */
export async function isLibraryAvatar(env: Pick<Env, 'DB'>, a: Pick<AvatarRow, 'id' | 'napster_agent_id'>): Promise<boolean> {
  const r = await env.DB
    .prepare(`SELECT 1 AS x FROM demo_avatar WHERE removed_at IS NULL AND (source_avatar_id = ?1 OR (?2 IS NOT NULL AND napster_agent_id = ?2)) LIMIT 1`)
    .bind(a.id, a.napster_agent_id)
    .first();
  return r != null;
}

/**
 * True when something else still needs this Napster agent or companion: a live demo-library entry on it, or another
 * avatar row (not retired, not `avatarId`) using it, such as a daycare's demo copy. Every delete of an agent checks this.
 */
export async function agentInUse(
  env: Pick<Env, 'DB'>,
  a: { avatarId: string; agentId: string | null; companionId: string | null },
): Promise<boolean> {
  if (!a.agentId && !a.companionId) return false;
  const r = await env.DB
    .prepare(
      `SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM demo_avatar WHERE removed_at IS NULL
                                    AND ((?2 IS NOT NULL AND napster_agent_id = ?2) OR (?3 IS NOT NULL AND napster_companion_id = ?3)))
         OR EXISTS (SELECT 1 FROM avatar WHERE id <> ?1 AND status <> 'retired'
                      AND ((?2 IS NOT NULL AND napster_agent_id = ?2) OR (?3 IS NOT NULL AND napster_companion_id = ?3)))`,
    )
    .bind(a.avatarId, a.agentId, a.companionId)
    .first();
  return r !== null;
}

/**
 * Owner Retire: deletes the Napster agent and companion (each failure is kept in ops, never thrown), then marks the
 * row `retired` and disabled in one batch with `extra` (the owner audit row, which goes first). Call history stays on the row. A demo
 * library avatar is refused.
 */
export async function retireAvatarNow(env: Env, napster: AvatarNapster, avatar: AvatarRow, now: number, extra: D1PreparedStatement[] = []): Promise<void> {
  if (await isLibraryAvatar(env, avatar)) throw apiError('INVALID', 'This avatar is used as a demo avatar. Remove it from the demo library first.');
  if (await env.DB.prepare(`SELECT 1 AS x FROM avatar a WHERE a.id = ? AND ${LIVE_SESSION_ON('a.id')}`).bind(avatar.id).first()) {
    throw apiError('INVALID', 'End the live call first.');
  }
  // The agent stays while a library entry or another avatar (a daycare's demo copy) still uses it.
  const sharedWithDemo = await agentInUse(env, { avatarId: avatar.id, agentId: avatar.napster_agent_id, companionId: avatar.napster_companion_id });
  if (avatar.napster_agent_id && !sharedWithDemo) {
    await napster.deleteAgent(avatar.napster_agent_id).catch((e) => {
      console.error('retire: deleteAgent failed', avatar.id, avatar.napster_agent_id, e);
      return recordOps(env, { source: 'napster', kind: 'deleteAgent_failed', detail: `avatar ${avatar.id} agent ${avatar.napster_agent_id}` }, now);
    });
  }
  if (avatar.napster_companion_id && !sharedWithDemo) {
    await napster.deleteCompanion(avatar.napster_companion_id).catch((e) => {
      console.error('retire: deleteCompanion failed', avatar.id, avatar.napster_companion_id, e);
      return recordOps(env, { source: 'napster', kind: 'deleteCompanion_failed', detail: `avatar ${avatar.id} companion ${avatar.napster_companion_id}` }, now);
    });
  }
  // The audit row (written only while the avatar is not yet retired) comes first: it is judged before the update.
  await env.DB.batch([
    ...extra,
    env.DB
      .prepare(`UPDATE avatar SET status = 'retired', disabled_at = COALESCE(disabled_at, ?), retired_by_owner_at = ? WHERE id = ? AND status != 'retired'`)
      .bind(now, now, avatar.id),
  ]);
}
