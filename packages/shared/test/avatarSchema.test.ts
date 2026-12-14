import { describe, it, expect } from 'vitest';
import { AvatarCreateBody } from '../src/schemas';

const consent = { consentName: 'Pat Doe', consentAccepted: true, parentTitle: 'Mommy' };

describe('AvatarCreateBody (three kinds)', () => {
  it('a body without kind (app 1.2) is a photo_stock body', () => {
    expect(AvatarCreateBody.parse({ photoKey: 'avatar/u/x.jpg', voiceId: 'coral', ...consent })).toMatchObject({ kind: 'photo_stock', voiceId: 'coral' });
  });

  it('accepts each kind with its own fields and refuses mixed or missing ones', () => {
    expect(AvatarCreateBody.parse({ kind: 'video', videoKey: 'v', gender: 'nonBinary', ethnicity: 'white', ...consent }).kind).toBe('video');
    expect(AvatarCreateBody.parse({ kind: 'photo_voice', photoKey: 'p', voiceKey: 'v', gender: 'male', ethnicity: 'asian', ...consent }).kind).toBe('photo_voice');
    for (const b of [
      { kind: 'video', gender: 'male', ethnicity: 'asian', ...consent },
      { kind: 'photo_voice', photoKey: 'p', gender: 'male', ethnicity: 'asian', ...consent },
      { kind: 'photo_stock', photoKey: 'p', ...consent },
      { kind: 'video', videoKey: 'v', gender: 'other', ethnicity: 'asian', ...consent },
      { kind: 'video', videoKey: 'v', gender: 'male', ethnicity: 'asian', ...consent, consentAccepted: false },
      { kind: 'gif', videoKey: 'v', ...consent },
    ]) {
      expect(AvatarCreateBody.safeParse(b).success, JSON.stringify(b)).toBe(false);
    }
  });
});
