import { Hono } from 'hono';
import { AvatarCreateBody, AvatarPatchBody, customVoice } from '@everthere/shared';
import type { AppEnv, Env } from '../env';
import { apiError, readJson } from '../http';
import { recordOps } from '../services/ops';
import { forbidDemo } from '../auth/demo';
import { forbidNanny } from '../auth/access';
import { newId } from '../lib/ids';
import { testClientId, twinClientId } from '../lib/clientIds';
import { TEST_CALL_OPENING } from '../services/sessions';
import { isOwnedKey } from '../lib/mediaKeys';
import { MEDIA_URL_TTL_MS, signMediaUrl } from './media';
import { napster as makeNapster, NapsterError } from '../napster/client';
import * as creditGuard from '../services/creditGuard';
import { billingEnabled, hasActivePlan, TEST_CALL_MAX_MS, TEST_CALLS_PER_AVATAR } from '../services/billing';
import {
  advanceAvatar,
  approveAvatar,
  companionDescription,
  deleteRawFiles,
  firstNameOf,
  lastNameOf,
  loadAvatar,
  pictureUrl,
  releaseCreation,
  reserveCreation,
  twinSourceUrl,
  type AvatarNapster,
  type AvatarRow,
} from '../services/avatars';
import type { UploadPurpose } from '../lib/mediaKeys';
import { requestNotifier, type PushSender } from '../services/notify';
import { assertCallAllowed } from '../services/gates';

async function view(env: Env, a: AvatarRow) {
  return {
    id: a.id,
    kind: a.kind,
    status: a.status,
    voiceId: a.voice_id,
    photoKey: a.photo_key,
    photoUrl: a.photo_key ? await signMediaUrl(env, a.photo_key, MEDIA_URL_TTL_MS) : null,
    parentTitle: a.parent_title,
    consentName: a.consent_name,
    consentAt: a.consent_at,
    approvedAt: a.approved_at,
    createdAt: a.created_at,
    hasAgent: a.napster_agent_id != null,
    ...(a.disabled_at != null ? { disabled: true } : {}),
  };
}

/** Owner-only: anyone else gets NOT_FOUND so existence is not leaked. A retired (replaced) avatar is gone too. */
async function ownedAvatar(env: Env, id: string, userId: string): Promise<AvatarRow> {
  const a = await loadAvatar(env, id);
  if (!a || a.user_id !== userId || a.status === 'retired') throw apiError('NOT_FOUND', 'Avatar not found');
  return a;
}

function assertPhotoKey(key: string, userId: string): void {
  if (!isOwnedKey(key, 'avatar', userId)) throw apiError('INVALID', 'photoKey is not valid for this user');
}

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

async function newCompanion(napster: AvatarNapster, env: Env, photoKey: string, firstName: string, parentTitle: string): Promise<string> {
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

/**
 * A part-by-part upload (Task 13) the caller finished: the key must have this purpose and owner AND an `upload` row
 * of the caller with that key, purpose and a completed_at. Anything else is INVALID.
 */
async function assertFinishedUpload(env: Env, key: string, purpose: UploadPurpose, userId: string, field: string): Promise<void> {
  const row = isOwnedKey(key, purpose, userId)
    ? await env.DB
        .prepare('SELECT 1 AS ok FROM upload WHERE key = ? AND user_id = ? AND purpose = ? AND completed_at IS NOT NULL LIMIT 1')
        .bind(key, userId, purpose)
        .first<{ ok: number }>()
    : null;
  if (!row) {
    console.warn('avatar create: not a finished upload of the caller', field, userId);
    throw apiError('INVALID', "That recording didn't finish uploading. Please try again.");
  }
}

/** With AVATAR_NEEDS_TRIAL = '1', making an avatar needs the family on a trial or a plan. */
async function assertPlanIfRequired(env: Env, userId: string): Promise<void> {
  if (env.AVATAR_NEEDS_TRIAL !== '1') return;
  const fam = await env.DB
    .prepare('SELECT family_id FROM family_member WHERE user_id = ? ORDER BY family_id LIMIT 1')
    .bind(userId)
    .first<{ family_id: string }>();
  if (!fam || !(await hasActivePlan(env, fam.family_id))) throw apiError('NO_SUBSCRIPTION', 'Start your free trial to make your avatar');
}

const ETHNICITIES_TTL_MS = 24 * 60 * 60_000;

export function avatarRoutes(opts: { napster?: AvatarNapster; push?: PushSender } = {}) {
  const r = new Hono<AppEnv>();
  const client = (env: Env): AvatarNapster => opts.napster ?? makeNapster(env.NAPSTER_API_KEY);

  // Napster's ethnicity list for the twin form, cached for a day (per isolate; the list rarely changes).
  let ethnicities: { list: string[]; at: number } | null = null;
  r.get('/avatars/ethnicities', async (c) => {
    if (!ethnicities || Date.now() - ethnicities.at > ETHNICITIES_TTL_MS) {
      try {
        ethnicities = { list: await client(c.env).listEthnicities(), at: Date.now() };
      } catch (e) {
        console.error('listEthnicities failed', e);
        await recordOps(c.env, { source: 'napster', kind: 'listEthnicities_failed', route: c.req.routePath });
        throw apiError('INTERNAL', "We couldn't load this list right now. Please try again.");
      }
    }
    c.header('Cache-Control', 'private, max-age=86400');
    return c.json({ ethnicities: ethnicities.list });
  });

  // Demo accounts keep their seeded synthetic avatars: no new likeness, no photo or voice change.
  r.post('/avatars', forbidDemo, forbidNanny, async (c) => {
    const userId = c.var.userId;
    const b = AvatarCreateBody.parse(await readJson(c));
    if (b.photoKey !== undefined) assertPhotoKey(b.photoKey, userId); // required by the schema except for `video`
    if (b.kind === 'video') await assertFinishedUpload(c.env, b.videoKey, 'avatar-video', userId, 'videoKey');
    if (b.kind === 'photo_voice') await assertFinishedUpload(c.env, b.voiceKey, 'avatar-voice', userId, 'voiceKey');
    await assertPlanIfRequired(c.env, userId);

    const napster = client(c.env);
    const id = newId();
    const firstName = firstNameOf(c.var.me.name);
    // Only creations Napster accepts count toward the monthly limit.
    await reserveCreation(c.env, userId);
    let companionId: string;
    let voiceId: string;
    try {
      if (b.kind === 'photo_stock') {
        companionId = await newCompanion(napster, c.env, b.photoKey, firstName, b.parentTitle);
        voiceId = b.voiceId;
      } else {
        const twin = {
          firstName,
          lastName: lastNameOf(c.var.me.name) || lastNameOf(b.consentName) || firstName,
          description: companionDescription(firstName, b.parentTitle),
          gender: b.gender,
          ethnicity: b.ethnicity,
          externalClientId: await twinClientId(id),
          tags: { avatarId: id },
        };
        try {
          ({ id: companionId } = await napster.createDigitalTwin(
            b.kind === 'video'
              ? { ...twin, version: 'v2', videoUrl: await twinSourceUrl(c.env, b.videoKey) }
              : { ...twin, version: 'v1', pictureUrl: await twinSourceUrl(c.env, b.photoKey), voiceUrl: await twinSourceUrl(c.env, b.voiceKey) },
          ));
        } catch (e) {
          throw createError(e, `createDigitalTwin (${b.kind})`);
        }
        // The twin speaks with its own cloned voice: the agent gets no stock voiceId (the `custom:` case).
        voiceId = customVoice(companionId);
      }
    } catch (e) {
      await releaseCreation(c.env, userId);
      throw e;
    }
    const now = Date.now();
    await c.env.DB
      .prepare(
        `INSERT INTO avatar (id, user_id, napster_companion_id, voice_id, photo_key, status, consent_name, consent_at, parent_title, created_at,
           kind, source_video_key, source_voice_key, gender, ethnicity)
         VALUES (?, ?, ?, ?, ?, 'creating', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      )
      .run();
    return c.json(await view(c.env, (await loadAvatar(c.env, id))!));
  });

  r.get('/avatars/mine', async (c) => {
    const { results } = await c.env.DB
      .prepare(`SELECT * FROM avatar WHERE user_id = ? AND status != 'retired' ORDER BY created_at DESC, id`)
      .bind(c.var.userId)
      .all<AvatarRow>();
    return c.json(await Promise.all(results.map((a) => view(c.env, a))));
  });

  r.get('/avatars/:id', async (c) => {
    const a = await ownedAvatar(c.env, c.req.param('id'), c.var.userId);
    return c.json(await view(c.env, await advanceAvatar(c.env, client(c.env), a, Date.now(), requestNotifier(c, opts.push))));
  });

  r.patch('/avatars/:id', forbidDemo, async (c) => {
    const userId = c.var.userId;
    const napster = client(c.env);
    let a = await ownedAvatar(c.env, c.req.param('id'), userId);
    const b = AvatarPatchBody.parse(await readJson(c));
    if (b.photoKey !== undefined) assertPhotoKey(b.photoKey, userId);

    if (b.voiceId !== undefined) {
      // A twin speaks with the parent's own cloned voice: a stock voice would overwrite it for good.
      if (a.kind !== 'photo_stock') throw apiError('INVALID', 'To change this avatar, make a new one');
      if (a.napster_agent_id && (a.status === 'ready' || a.status === 'approved')) {
        try {
          await napster.patchAgent(a.napster_agent_id, { voiceId: b.voiceId });
        } catch (e) {
          console.error('patchAgent failed', e);
          throw apiError('INTERNAL', 'Could not change the voice right now');
        }
        await c.env.DB.prepare(`UPDATE avatar SET voice_id = ?, status = 'ready', approved_at = NULL WHERE id = ?`).bind(b.voiceId, a.id).run();
      } else {
        await c.env.DB.prepare('UPDATE avatar SET voice_id = ? WHERE id = ?').bind(b.voiceId, a.id).run();
      }
      a = (await loadAvatar(c.env, a.id))!;
    }

    if (b.photoKey !== undefined) {
      const oldKey = a.photo_key;
      const oldAgent = a.napster_agent_id;
      const oldCompanion = a.napster_companion_id;
      // A twin's likeness comes from its own recording: changing it means making a new avatar.
      if (a.kind !== 'photo_stock') throw apiError('INVALID', 'To change this avatar, make a new one');
      // A new likeness is a new Napster creation: it counts toward the monthly limit.
      await reserveCreation(c.env, userId);
      let companionId: string;
      try {
        companionId = await newCompanion(napster, c.env, b.photoKey, firstNameOf(c.var.me.name), a.parent_title);
      } catch (e) {
        await releaseCreation(c.env, userId);
        throw e;
      }
      await c.env.DB
        .prepare(
          `UPDATE avatar SET photo_key = ?, napster_companion_id = ?, napster_agent_id = NULL, status = 'creating',
             approved_at = NULL, raw_delete_after = NULL, created_at = ?, consent_name = ?, consent_at = ? WHERE id = ?`,
        )
        .bind(b.photoKey, companionId, Date.now(), b.consentName!, Date.now(), a.id)
        .run();
      // Best-effort cleanup of the replaced agent and companion; never fails the request.
      if (oldAgent) await napster.deleteAgent(oldAgent).catch((e) => console.error('deleteAgent failed', oldAgent, e));
      if (oldCompanion) await napster.deleteCompanion(oldCompanion).catch((e) => console.error('deleteCompanion failed', oldCompanion, e));
      // Skipped if another avatar of theirs still shows the same photo.
      if (oldKey && oldKey !== b.photoKey) await deleteRawFiles(c.env, [oldKey]);
    }
    return c.json(await view(c.env, (await loadAvatar(c.env, a.id))!));
  });

  r.post('/avatars/:id/approve', async (c) => {
    const a = await ownedAvatar(c.env, c.req.param('id'), c.var.userId);
    if (!(await approveAvatar(c.env, client(c.env), a))) throw apiError('INVALID', 'Only a ready avatar can be approved');
    return c.json(await view(c.env, (await loadAvatar(c.env, a.id))!));
  });

  r.post('/avatars/:id/test-session', async (c) => {
    const userId = c.var.userId;
    const a = await ownedAvatar(c.env, c.req.param('id'), userId);
    if ((a.status !== 'ready' && a.status !== 'approved') || !a.napster_agent_id) throw apiError('INVALID', 'Avatar is not ready yet');
    await assertCallAllowed(c.env, { childId: null, avatarId: a.id, orgId: null, familyCall: true, kind: 'test', now: Date.now() });
    await creditGuard.check(c.env, userId, { kind: 'test' }); // spend cap only; test calls don't count toward 20/day
    const sessionId = newId();
    // With billing on, test calls are free but capped: 3 per build of the avatar (a failed start deletes its row, so
    // it doesn't count), 2 minutes each. A build is a new avatar row or a new photo (PATCH resets created_at, and it
    // counts toward the monthly creation limit); a stock-voice change is the same build. The count and the insert are
    // one statement, so parallel taps can't make a 4th.
    const billing = billingEnabled(c.env);
    const ins = await c.env.DB
      .prepare(
        `INSERT INTO comfort_session (id, avatar_id, caregiver_user_id, child_id, started_at, kind, max_call_ms)
         SELECT ?, ?, ?, NULL, ?, 'test', ?
         WHERE ? = 0 OR (SELECT COUNT(*) FROM comfort_session WHERE avatar_id = ? AND kind = 'test' AND started_at >= ?) < ?`,
      )
      .bind(sessionId, a.id, userId, Date.now(), billing ? TEST_CALL_MAX_MS : null, billing ? 1 : 0, a.id, a.created_at, TEST_CALLS_PER_AVATAR)
      .run();
    if (!ins.meta.changes) {
      throw apiError('TEST_CALLS_USED', `You've used your ${TEST_CALLS_PER_AVATAR} test calls for this avatar. You can approve it now.`);
    }
    try {
      const conn = await client(c.env).createConnection(a.napster_agent_id, {
        channelType: 'webrtc',
        externalClientId: await testClientId(a.id),
        // Task 32: the agent's instructions expect an upset child; a test call is with the grown-up who made it.
        initialSpeech: TEST_CALL_OPENING,
        tags: { kind: 'test', avatarId: a.id },
      });
      await c.env.DB.prepare('UPDATE comfort_session SET napster_session_id = ? WHERE id = ?').bind(conn.connectionId, sessionId).run();
      // The app says goodbye a minute before the cap; without it the call would be cut off mid-sentence.
      return c.json(billing ? { sessionId, token: conn.token, maxCallMs: TEST_CALL_MAX_MS } : { sessionId, token: conn.token });
    } catch (e) {
      await c.env.DB.prepare('DELETE FROM comfort_session WHERE id = ?').bind(sessionId).run();
      if (e instanceof NapsterError && e.code === 'BUSY') throw apiError('AVATARS_BUSY', 'All avatars are busy, try again in a moment');
      console.error('test session failed', e);
      throw apiError('INTERNAL', 'Could not start the test call');
    }
  });

  return r;
}
