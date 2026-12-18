/** The first type this phone's MediaRecorder can make, or null if none. */
export function pickMime(types: readonly string[]): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return null;
  return types.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

/** MP4 (H.264 + AAC) is what the avatar maker takes; the codec-specific type is tried first. */
export const VIDEO_MIMES = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4'] as const;
export const VOICE_MIMES = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'] as const;

/** 2.5 Mbit/s keeps a 100 s portrait recording near 30-40 MB. */
export const VIDEO_BITS_PER_SECOND = 2_500_000;

export const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
