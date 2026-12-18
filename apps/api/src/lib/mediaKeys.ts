import { newId } from './ids';

export type MediaPurpose = 'child' | 'avatar' | 'logo' | 'avatar-video' | 'avatar-voice';
/** Image purposes accepted by the single-shot POST /api/media. */
export const MEDIA_PURPOSES: readonly MediaPurpose[] = ['child', 'avatar', 'logo'];
/** Purposes uploaded in parts (POST /api/uploads); each maps content types to a file extension. */
export const UPLOAD_PURPOSES = ['avatar-video', 'avatar-voice'] as const;
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];
export const UPLOAD_EXT = {
  'video/mp4': 'mp4',
  'audio/mp4': 'm4a',
  'audio/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
} as const;
export type UploadType = keyof typeof UPLOAD_EXT;
export const UPLOAD_TYPES_BY_PURPOSE: Record<UploadPurpose, readonly UploadType[]> = {
  'avatar-video': ['video/mp4'],
  'avatar-voice': ['audio/mp4', 'audio/webm', 'audio/mpeg', 'audio/wav'],
};
export const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;
export type ImageType = keyof typeof IMAGE_EXT;

/** Server-generated key: `<purpose>/<ownerId>/<nanoid21>.<ext>`. */
export function makeMediaKey(purpose: MediaPurpose, ownerId: string, contentType: ImageType): string {
  return `${purpose}/${ownerId}/${newId()}.${IMAGE_EXT[contentType]}`;
}

/** Server-generated key for a part-by-part upload: `<purpose>/<userId>/<nanoid21>.<ext>`. */
export function makeUploadKey(purpose: UploadPurpose, userId: string, contentType: UploadType): string {
  return `${purpose}/${userId}/${newId()}.${UPLOAD_EXT[contentType]}`;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True only for a key this server could have issued for exactly this purpose and owner. */
export function isOwnedKey(key: string, purpose: MediaPurpose, ownerId: string): boolean {
  const exts = (UPLOAD_PURPOSES as readonly string[]).includes(purpose)
    ? Object.values(UPLOAD_EXT).join('|')
    : Object.values(IMAGE_EXT).join('|');
  return new RegExp(`^${escapeRe(purpose)}/${escapeRe(ownerId)}/[A-Za-z0-9_-]{21}\\.(${exts})$`).test(key);
}
