// A family's data export (privacy request): everything we hold about the family as one JSON document. Never
// includes password hashes or Napster keys; photos and recordings are signed links, not embedded files.
import type { Env } from '../env';
import { apiError } from '../http';
import { signMediaUrl } from '../routes/media';

export const EXPORT_LINK_MS = 7 * 86_400_000;

type Row = Record<string, unknown>;

export type FamilyExport = {
  exportedAt: number;
  family: { id: string; createdAt: number; kind: string };
  users: { id: string; name: string; email: string; createdAt: number; parentConsentAt: number | null }[];
  nannies: { userId: string; username: string; createdAt: number }[];
  children: (Row & { id: string; rules: Row | null; profile: Row | null; memories: Row[]; stories: Row[]; plans: Row[] })[];
  avatars: Row[];
  calls: (Row & { transcript: unknown })[];
  flags: Row[];
  alerts: Row[];
  subscription: Row | null;
  usage: Row[];
  packs: Row[];
  grants: Row[];
  billingEvents: Row[];
  consent: { parents: { userId: string; consentAt: number | null }[]; avatars: { avatarId: string; consentName: string | null; consentAt: number | null }[] };
  /** Signed links to photos and recordings, valid for 7 days from `exportedAt`. */
  media: { key: string; kind: string; url: string; expiresInDays: number }[];
};

const parseJson = (s: unknown): unknown => {
  if (typeof s !== 'string') return null;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

export async function buildFamilyExport(env: Env, familyId: string, now: number): Promise<FamilyExport> {
  const all = async <T = Row>(sql: string, ...b: unknown[]): Promise<T[]> => (await env.DB.prepare(sql).bind(...b).all<T>()).results;
  const fam = await env.DB.prepare('SELECT id, created_at, kind FROM family WHERE id = ?').bind(familyId).first<{ id: string; created_at: number; kind: string }>();
  if (!fam) throw apiError('NOT_FOUND', 'Not found');
  if (fam.kind === 'daycare_demo') throw apiError('INVALID', "A daycare's demo family has no data to export.");

  const people = `SELECT user_id FROM family_member WHERE family_id = ?1 UNION SELECT user_id FROM nanny_login WHERE family_id = ?1`;
  const kids = `SELECT id FROM child WHERE family_id = ?1`;
  const avatarsOf = `SELECT id FROM avatar WHERE user_id IN (SELECT user_id FROM family_member WHERE family_id = ?1)`;
  const sessions = `SELECT id FROM comfort_session WHERE child_id IN (${kids}) OR (child_id IS NULL AND avatar_id IN (${avatarsOf}))`;

  const [users, nannies, children, rules, profiles, memories, stories, plans, avatars, calls, flags, alerts, subscription, usage, packs, grants, billingEvents] =
    await Promise.all([
      all<{ id: string; name: string; email: string; created_at: number; parent_consent_at: number | null }>(
        `SELECT u.id, u.name, u.email, u.created_at, u.parent_consent_at FROM family_member fm JOIN user u ON u.id = fm.user_id
         WHERE fm.family_id = ?1 ORDER BY u.created_at, u.id`,
        familyId,
      ),
      all<{ user_id: string; username: string; created_at: number }>(
        'SELECT user_id, username, created_at FROM nanny_login WHERE family_id = ? ORDER BY created_at, user_id',
        familyId,
      ),
      all<{ id: string; name: string; birthday: string | null; timezone: string; photo_key: string | null }>(
        'SELECT id, name, birthday, timezone, photo_key FROM child WHERE family_id = ? ORDER BY name, id',
        familyId,
      ),
      all<{ child_id: string }>(`SELECT * FROM child_rules WHERE child_id IN (${kids})`, familyId),
      all<{ child_id: string }>(`SELECT * FROM child_profile WHERE child_id IN (${kids})`, familyId),
      all<{ child_id: string }>(`SELECT * FROM child_memory WHERE child_id IN (${kids}) ORDER BY created_at, id`, familyId),
      all<{ child_id: string }>(`SELECT * FROM child_story WHERE child_id IN (${kids}) ORDER BY created_at, id`, familyId),
      all<{ child_id: string }>(`SELECT * FROM comfort_plan WHERE child_id IN (${kids})`, familyId),
      all<{
        id: string; user_id: string; status: string; kind: string; parent_title: string; consent_name: string | null; consent_at: number | null;
        approved_at: number | null; created_at: number; napster_agent_id: string | null; napster_companion_id: string | null; voice_id: string | null;
        photo_key: string | null; source_video_key: string | null; source_voice_key: string | null;
      }>(
        `SELECT id, user_id, status, kind, parent_title, consent_name, consent_at, approved_at, created_at, napster_agent_id,
           napster_companion_id, voice_id, photo_key, source_video_key, source_voice_key
         FROM avatar WHERE id IN (${avatarsOf}) ORDER BY created_at, id`,
        familyId,
      ),
      all<{
        id: string; child_id: string | null; avatar_id: string; caregiver_user_id: string; kind: string; status: string; started_at: number;
        ended_at: number | null; duration_s: number | null; summary: string | null; mood_signal: string | null; mood_after: string | null;
        caregiver_note: string | null; reason: string | null; ended_reason: string | null; transcript_json: string | null;
      }>(
        `SELECT id, child_id, avatar_id, caregiver_user_id, kind, status, started_at, ended_at, duration_s, summary, mood_signal, mood_after,
           caregiver_note, reason, ended_reason, transcript_json
         FROM comfort_session WHERE id IN (${sessions}) ORDER BY started_at, id`,
        familyId,
      ),
      all(
        `SELECT id, session_id, source, category, quote, severity, created_at, acknowledged_by, acknowledged_at FROM session_flag
         WHERE session_id IN (${sessions}) ORDER BY created_at, id`,
        familyId,
      ),
      // Only this family's alerts: a parent in two families also has alerts about the other family's children. An
      // alert points at a call (flag, summary) or at the family itself ('<familyId>:<window>' for usage, minutes, plan).
      all(
        `SELECT id, user_id, kind, ref_id, title, body, read_at, created_at FROM alert
         WHERE user_id IN (${people})
           AND (ref_id IN (${sessions}) OR ref_id IN (SELECT id FROM session_flag WHERE session_id IN (${sessions}))
                OR substr(ref_id, 1, length(?1) + 1) = ?1 || ':')
         ORDER BY created_at, id`,
        familyId,
      ),
      env.DB.prepare('SELECT * FROM family_subscription WHERE family_id = ?').bind(familyId).first<Row>(),
      all('SELECT * FROM usage_entry WHERE family_id = ? ORDER BY window_start, session_id', familyId),
      all('SELECT id, minutes, purchased_at FROM minute_pack WHERE family_id = ? ORDER BY purchased_at, id', familyId),
      all('SELECT id, starts_at, ends_at, reason, created_at, revoked_at FROM plan_grant WHERE family_id = ? ORDER BY starts_at, id', familyId),
      all(
        `SELECT event_id, COALESCE(event_at, received_at) AS at, type, product_id, period_type, price_usd, cancel_reason, outcome
         FROM revenuecat_event WHERE family_id = ? ORDER BY at, event_id`,
        familyId,
      ),
    ]);

  const by = <T extends { child_id: string }>(rows: T[], id: string) => rows.filter((r) => r.child_id === id);
  const camel = (r: Row): Row => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), v]));

  const media: FamilyExport['media'] = [];
  const addMedia = async (key: string | null, kind: string) => {
    if (key) media.push({ key, kind, url: await signMediaUrl(env, key, EXPORT_LINK_MS, now), expiresInDays: 7 });
  };
  for (const c of children) await addMedia(c.photo_key, 'child photo');
  for (const a of avatars) {
    await addMedia(a.photo_key, 'avatar photo');
    await addMedia(a.source_video_key, 'avatar video');
    await addMedia(a.source_voice_key, 'avatar voice');
  }

  return {
    exportedAt: now,
    family: { id: fam.id, createdAt: fam.created_at, kind: fam.kind },
    users: users.map((u) => ({ id: u.id, name: u.name, email: u.email, createdAt: u.created_at, parentConsentAt: u.parent_consent_at })),
    nannies: nannies.map((n) => ({ userId: n.user_id, username: n.username, createdAt: n.created_at })),
    children: children.map((c) => {
      const rule = by(rules, c.id)[0];
      const prof = by(profiles, c.id)[0];
      return {
        id: c.id,
        name: c.name,
        birthday: c.birthday,
        timezone: c.timezone,
        rules: rule ? camel(rule) : null,
        profile: prof ? camel(prof) : null,
        memories: by(memories, c.id).map(camel),
        stories: by(stories, c.id).map(camel),
        plans: by(plans, c.id).map(camel),
      };
    }),
    avatars: avatars.map((a) => ({
      id: a.id,
      userId: a.user_id,
      status: a.status,
      kind: a.kind,
      parentTitle: a.parent_title,
      consentName: a.consent_name,
      consentAt: a.consent_at,
      approvedAt: a.approved_at,
      createdAt: a.created_at,
      napsterAgentId: a.napster_agent_id,
      napsterCompanionId: a.napster_companion_id,
      voiceId: a.voice_id,
    })),
    calls: calls.map((s) => ({
      id: s.id,
      childId: s.child_id,
      avatarId: s.avatar_id,
      caregiverUserId: s.caregiver_user_id,
      kind: s.kind,
      status: s.status,
      startedAt: s.started_at,
      endedAt: s.ended_at,
      durationS: s.duration_s,
      summary: s.summary,
      moodSignal: s.mood_signal,
      moodAfter: s.mood_after,
      caregiverNote: s.caregiver_note,
      reason: s.reason,
      endedReason: s.ended_reason,
      transcript: parseJson(s.transcript_json),
    })),
    flags: flags.map(camel),
    alerts: alerts.map(camel),
    subscription: subscription ? camel(subscription) : null,
    usage: usage.map(camel),
    packs: packs.map(camel),
    grants: grants.map(camel),
    billingEvents: billingEvents.map(camel),
    consent: {
      parents: users.map((u) => ({ userId: u.id, consentAt: u.parent_consent_at })),
      avatars: avatars.map((a) => ({ avatarId: a.id, consentName: a.consent_name, consentAt: a.consent_at })),
    },
    media,
  };
}
