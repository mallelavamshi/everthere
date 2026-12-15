import type { AssetKey } from '../assets/manifest';
import { friendlyMessage } from '../lib/api';
import type { AppPlatform } from '../lib/platform';

export interface ErrorViewInput {
  mode: 'test' | 'child';
  childName?: string;
  parentTitle?: string;
  /** Where the app runs: permission help points at the browser, iOS Settings or Android app settings (the default). */
  platform?: AppPlatform;
  /** The server's own message for the failure, used where it names the child (quiet hours, daily limit) or the test-call cap. */
  message?: string;
  /** Who is looking: a parent can fix a plan problem, a nanny can only ask. Defaults to parent for test calls, else nanny. */
  audience?: 'parent' | 'nanny';
}

export interface ErrorView {
  asset: AssetKey;
  title: string;
  body: string;
  /** Offer "Try again" (a fresh begin()). */
  retry: boolean;
}

function micBlockedBody(listener: string, platform: AppPlatform | undefined): string {
  const why = `So ${listener} can hear, EverThere needs the microphone.`;
  if (platform === 'web') return `${why} Click the microphone or lock icon in the address bar, choose Allow, then tap Try again.`;
  if (platform === 'ios') return `${why} Open your iPhone's Settings → EverThere, turn on Microphone, then come back and tap Try again.`;
  return `${why} Open your phone's Settings → Apps → EverThere → Permissions → Microphone, choose "Allow while using the app", then come back and tap Try again.`;
}

/** Friendly full-screen copy for every way a live session can fail to start or be cut short. Never raw error text. */
export function errorView(code: string | undefined, who: ErrorViewInput): ErrorView {
  const child = who.childName?.trim() || 'This little one';
  switch (code) {
    case 'AVATARS_BUSY':
      return {
        asset: 'empty.avatarsBusy',
        title: 'All our avatars are busy hugging…',
        body: 'So many little ones need a cuddle right now. Give it a minute and try again 💛',
        retry: true,
      };
    case 'RESTING':
      return {
        asset: 'empty.resting',
        title: 'EverThere is taking a little rest',
        body: "Comfort calls are paused for now. Please try again a bit later. We'll be right here 💛",
        retry: true,
      };
    case 'SESSION_ACTIVE':
      return who.mode === 'test'
        ? { asset: 'empty.avatarsBusy', title: 'A test call is already going', body: 'Close the other call first, then try again.', retry: false }
        : {
            asset: 'empty.avatarsBusy',
            title: `${child} already has a comfort call going`,
            body: 'Only one comfort call can run at a time. Check the other tablet or phone, then try again.',
            retry: false,
          };
    case 'QUIET_HOURS':
      return {
        asset: 'empty.resting',
        title: 'Calls are resting for now',
        body: who.message?.trim() || `It's quiet hours for ${child === 'This little one' ? 'your little one' : child} right now.`,
        retry: false,
      };
    case 'DAILY_LIMIT':
      return {
        asset: 'empty.resting',
        title: 'That is all the calls for today',
        body: who.message?.trim() || `${child === 'This little one' ? 'Your little one' : child} has had all the calls set for today.`,
        retry: false,
      };
    // The owner's switches (calls paused, family or avatar off, daily cap, daycare not approved, demo minutes).
    case 'CALLS_PAUSED':
      return { asset: 'empty.resting', title: 'Calls are resting for now', body: friendlyMessage(code), retry: true };
    case 'FAMILY_CALLS_PAUSED':
      return { asset: 'empty.resting', title: 'Calls are paused', body: friendlyMessage(code), retry: false };
    case 'AVATAR_DISABLED':
      return { asset: 'empty.resting', title: 'This avatar is resting', body: friendlyMessage(code), retry: false };
    case 'FAMILY_DAILY_CAP':
      return { asset: 'empty.resting', title: "That's all the call time for today", body: friendlyMessage(code), retry: false };
    case 'DAYCARE_NOT_APPROVED':
      return { asset: 'empty.resting', title: "Calls can't start yet", body: friendlyMessage(code), retry: false };
    case 'DEMO_MINUTES_USED':
      return { asset: 'empty.resting', title: 'Demo minutes are used up', body: who.message?.trim() || friendlyMessage(code), retry: false };
    case 'ACCOUNT_SUSPENDED':
      return { asset: 'empty.resting', title: 'This account is paused', body: friendlyMessage(code), retry: false };
    case 'NETWORK':
      return {
        asset: 'empty.offline',
        title: "We can't reach EverThere",
        body: 'Check the Wi-Fi or mobile data, then try again 💛',
        retry: true,
      };
    case 'CONNECT_TIMEOUT':
      return {
        asset: 'empty.offline',
        title: "The call couldn't connect",
        body: 'The connection seems slow right now. Check the Wi-Fi, then try again 💛',
        retry: true,
      };
    case 'MIC_BLOCKED':
      return {
        asset: 'onboarding.avatarVoice',
        title: 'We need the microphone',
        body: micBlockedBody(who.parentTitle?.trim() || 'the avatar', who.platform),
        retry: true,
      };
    case 'INVALID':
      // The API refused the start (e.g. the avatar isn't ready, or something in the setup needs a look).
      return who.mode === 'test'
        ? {
            asset: 'empty.error',
            title: "This test call can't start just yet",
            body: 'Your avatar may still be getting ready. Give it a moment, then try again 💛',
            retry: true,
          }
        : {
            asset: 'empty.error',
            title: `${who.childName?.trim() ? `${who.childName.trim()}'s` : 'This'} call can't start just yet`,
            body: `Something in the setup for ${who.parentTitle?.trim() || 'the avatar'} needs a quick look. Try again in a moment, or ask a parent to check the app 💛`,
            retry: true,
          };
    case 'TEST_CALLS_USED':
      // The free test calls for this avatar are used: retrying can't help, approving can.
      return {
        asset: 'empty.resting',
        title: 'That was the last test call',
        body: who.message?.trim() || "You've used your 3 test calls for this avatar. You can approve it now.",
        retry: false,
      };
    case 'NO_SUBSCRIPTION':
    case 'OUT_OF_MINUTES': {
      const noPlan = code === 'NO_SUBSCRIPTION';
      const parent = (who.audience ?? (who.mode === 'test' ? 'parent' : 'nanny')) === 'parent';
      const owner = who.childName?.trim() ? `${who.childName.trim()}'s` : "the child's";
      if (!parent) {
        return {
          asset: 'empty.resting',
          title: noPlan ? `Ask ${owner} parent to start the plan` : `Ask ${owner} parent to add minutes`,
          body: noPlan ? 'Comfort calls need an EverThere plan. Once a parent starts it, calls can begin right away 💛' : "This month's call minutes are all used. A parent can add more in the app 💛",
          retry: false,
        };
      }
      return {
        asset: 'empty.resting',
        title: noPlan ? 'Start your plan to make calls' : 'Out of call minutes',
        body: noPlan ? 'EverThere Family keeps comfort calls going. See the plans to start one 💛' : 'Add 60 more minutes to keep comfort calls going 💛',
        retry: false,
      };
    }
    case 'NO_CREDITS':
      return {
        asset: 'empty.resting',
        title: 'Our call minutes are used up for now',
        body: "EverThere has used all of its comfort-call minutes for the moment. We'll be back soon. Thank you for your patience 💛",
        retry: false,
      };
    default:
      return {
        asset: 'empty.error',
        title: "Hmm, that call didn't connect",
        body: 'Something got tangled on our end. Give it another try.',
        retry: true,
      };
  }
}
