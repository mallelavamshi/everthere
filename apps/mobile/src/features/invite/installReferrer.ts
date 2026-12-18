import { Preferences } from '@capacitor/preferences';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { setPendingTokenIfAbsent, validToken, type InviteKind } from './pendingInvite';

/** Local Android plugin (android/.../InstallReferrerPlugin.java): what Google Play recorded when the app was installed. */
const InstallReferrer = registerPlugin<{ getReferrer(): Promise<{ referrer?: string | null }> }>('InstallReferrer');

const CHECKED = 'install_referrer_checked';

/** `invite=<token>` or `director=<token>` out of the referrer text (Play may add its own `utm_` pairs). */
function tokenIn(referrer: string, kind: InviteKind): string | null {
  try {
    const v = new URLSearchParams(referrer).get(kind);
    return validToken(v) ? v : null;
  } catch {
    return null;
  }
}

const isAndroid = () => {
  try {
    return Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
};

/**
 * First launch only (a flag in Preferences): reads the Play install referrer and, if it carries an invite, keeps the
 * token for after sign-in. A token already waiting (from an App Link) is newer, so it wins. Returns the family invite
 * token it found, or null. A director token is kept the same way. The referrer text is never logged.
 */
export async function readInstallReferrerToken(): Promise<string | null> {
  if (!isAndroid()) return null;
  try {
    const { value } = await Preferences.get({ key: CHECKED });
    if (value) return null;
    let referrer: string | null | undefined;
    try {
      referrer = (await InstallReferrer.getReferrer()).referrer;
    } catch {
      return null; // Play couldn't answer (the plugin rejected): the flag stays unset, so the next launch asks again
    }
    await Preferences.set({ key: CHECKED, value: '1' });
    if (!referrer) return null;
    const invite = tokenIn(referrer, 'invite');
    const director = tokenIn(referrer, 'director');
    if (invite) await setPendingTokenIfAbsent('invite', invite, { fromStore: true });
    if (director) await setPendingTokenIfAbsent('director', director, { fromStore: true });
    return invite;
  } catch {
    return null;
  }
}
