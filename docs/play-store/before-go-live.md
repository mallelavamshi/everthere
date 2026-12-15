# Before public launch: known follow-ups

These came out of the 2.0 build reviews. None of them blocks Internal testing. Fix the "Before public launch" items before the production rollout.

## Before public launch

- **Raw recordings with no avatar.** Now a console action, not a code task: the owner console's Privacy page lists recordings that no avatar uses, and you review them and press Delete (nothing is deleted automatically). Make it a habit to check that list before launch and once a month after.
- **Late renewal after a cancellation.** If a NORMAL RENEWAL webhook arrives after a newer CANCELLATION, `is_trial` stays 1. Fix: on any NORMAL RENEWAL with a later purchase time, convert the trial while `is_trial = 1` (`apps/api/src/services/billing.ts`).
- **Daycare-path family call context.** `apps/api/src/routes/sessions.ts:215` builds the call context from the stored daycare `org_id`. So when a parent who runs their child's daycare calls through that path, the avatar is told it's talking with "their teacher" and not the parent. Use the same home setting that I8 already uses for the opening speech.
- **"Make a new avatar" starts on "Mom".** `apps/mobile/src/features/avatar/AvatarSetup.tsx:64` pre-selects "Mom" as the title. On a remake, start from the current avatar's title instead.
- **Failed video avatar says "Retake photo".** `apps/mobile/src/features/avatar/MyAvatar.tsx:77`: use "Record again" or "Start again" for video and own-voice avatars, as `CreateAvatarCard` does.
- **Notification sheet after the avatar is ready.** If the avatar becomes ready while the "We'll let you know" sheet is open, the sheet stays on top of the test screen. Close it when the Creating screen goes away.

## Check on Internal testing

- **Free trial button.** Test with a license-tester account twice: once that has never had the trial (the button should say "Start 7-day free trial") and once that has (the button should show the price straight away).
- **Credit guard.** Choose the production cap with `PUT /api/admin/credit-guard` (see `launch-checklist.md`).
- **First real `cost_usd`.** Compare it with the $39 / 200-minute price to confirm the margin.

## Known limits, by design for now

- **Parents can't start a call themselves.** Only a nanny, a daycare login or a shared tablet can start one.
- **A nanny's children can't be changed after they're added.** To change them, remove the nanny and add them again.
- **Daycare calls.** A daycare has no minutes of its own: its calls use the family's plan and minutes. Daycare approval, invites and rewards come with the owner console.
- **Upgrading from 1.2 to 2.0.** The 1.2 Play install updates to 2.0 and moves to the new production stack, so 1.2 accounts don't carry over.

## Cleanup to ask about

These test resources from the Napster spike are still there. Delete them only once the owner says so:
- Napster video twin `744cf241-ed49-491d-96b4-119716cea2e8` and probe agent `210fc607-2e9c-46a2-bec4-493618cb9beb`
- R2 objects `spike/probe-photo.jpg`, `spike/probe-voice.wav` and `spike/probe-video.mp4`
