# EverThere on Google Play: listing and Play Console answers

Everything to paste into Play Console. Graphics are in this folder (rebuild with
`python scripts/marketing/play/build_assets.py`).

| Item | Value |
|---|---|
| Package name | `app.everthere` |
| Version | 1.2 (versionCode 3) |
| App bundle | `V:\everthere-release\EverThere-1.2.aab` (after you sign it; see "Sign the bundle") |
| App name | EverThere |
| Category | Parenting |
| Contact email | mallela247365@gmail.com |
| Website | https://everthere-web.m-vamshikrishna22.workers.dev |
| Privacy policy | https://everthere-web.m-vamshikrishna22.workers.dev/privacy |
| Account deletion URL | https://everthere-web.m-vamshikrishna22.workers.dev/delete-account |
| App icon | `icon-512.png` (512 x 512) |
| Feature graphic | `feature-graphic.png` (1024 x 500) |
| Phone screenshots | `screenshots/01-welcome.png` ... `06-avatar.png` (1080 x 1920, in this order) |

## Short description (80 characters max)

```
A live AI avatar of you comforts your child when you can't be there.
```
(68 characters)

## Full description

```
Be there, even when you can't.

When your little one is upset at daycare or at home with a nanny, EverThere lets their teacher start a short video call with YOUR avatar: your face, a voice you choose, and the words you approved. Your avatar calms them the way you would, with their nickname, their favourite things and your own comforting phrases, and can even sing their song.

FOR PARENTS
• Create your avatar from one photo, choose a voice, and approve it before anyone can use it.
• Write a comfort plan for each child: nicknames, favourite things, phrases you say, a song, and topics to avoid.
• Leave a note for today ("Grandma visited this morning") so your avatar knows.
• Read every session afterwards: what happened, how your child felt before and after, and the full conversation.
• Get an alert straight away if your child says something worrying, like being hurt.
• Share a child with a co-parent, and invite a nanny or your daycare.

FOR DAYCARES AND CAREGIVERS
• See your classroom and which children have a parent avatar ready.
• Start a call in two taps: pick the child, say what's going on (missing Mommy, upset at nap, new and nervous, a boo-boo), and call.
• Shared classroom tablets with a staff PIN.
• Add a check-in note after the call so the parent knows how it went.

SAFE BY DESIGN
• Accounts are for adults only. A child only ever talks to their own parent's avatar, on a device their caregiver controls.
• The child's camera is never turned on.
• Each parent decides which caregivers can start calls and who can read transcripts.
• Delete a child, or your whole account, at any time in the app.

TRY IT FIRST
Tap "Try the demo" to explore a ready-made daycare and family, no sign-up needed.

Live avatars by Napster on Microsoft Azure.
```

## Release notes (version 1.2)

```
First Play Store release.
• Delete your account and all its data from your profile.
• Privacy policy link in your profile.
```

## App access (Policy > App content > App access)

Choose **All or some functionality is restricted**, then add these instructions (no password needed):

```
No login needed. On the first screen tap "Try the demo", then choose:
• "Peek as a Teacher": the classroom of a demo daycare. Tap Mia, pick "Missing Daddy", tap "Call Daddy", and allow the microphone to talk to the parent's live avatar.
• "Peek as a Parent": the parent's view, with session summaries, alerts and the parent's avatar.
The demo data resets every night. Creating your own account (email sign-up) works too.
```

## Ads

**No**, the app contains no ads.

## Target audience and content

- Target age groups: **18 and over** only.
- "Could your app unintentionally appeal to children?" Answer honestly. The app is for parents and caregivers; children
  only see their own parent's avatar on an adult's device. The store art is soft and cartoon-like, so Google may still
  ask questions here (see "Risks" below).

## Content rating (IARC questionnaire)

- Category: **All other app types** (it is not a game).
- Violence, sexuality, language, drugs, gambling: **No** to all.
- Does the app let users interact or exchange content? **Yes**: invited adults (parents, caregivers, daycare staff)
  share children's information, session summaries and notes. There is no public chat or contact with strangers.
- Shares the user's location? **No**. Digital purchases? **No**.
- Expected rating: Everyone / PEGI 3 or similar.

## Data safety form

Overview answers:
- Does your app collect or share any of the required user data types? **Yes**
- Is all user data encrypted in transit? **Yes**
- Do you provide a way for users to request that their data is deleted? **Yes** (in the app and at the deletion URL)

Data **collected** (none of it is **shared**: Cloudflare, Clerk, Napster and Meta are service providers acting for
EverThere, which Google does not count as sharing). For every type below: purpose **App functionality** (plus
**Account management** for name and email); not optional unless noted; not processed ephemerally.

| Data type (Play's names) | What it is in EverThere |
|---|---|
| Personal info > Name | Account name; children's names |
| Personal info > Email address | Account email (sign-in) |
| Personal info > Other info | Child's birthday, a daycare's name and address |
| Photos and videos > Photos | Parent's avatar photo; optional child photo; daycare logo |
| Audio > Voice or sound recordings | The child's speech, streamed to the avatar during a call |
| App activity > Other user-generated content | Comfort plans, today notes, caregiver notes, session transcripts and summaries |
| Device or other IDs | ID of a registered shared classroom tablet |

Not collected: location, contacts, financial info, health info, messages (SMS/email), web history, files, calendar,
app performance/crash data, advertising IDs.

## Sign the bundle (you, with your keystore password)

The bundle is built but unsigned. Sign it with the same keystore as the GitHub APK; Play will use it as your
**upload key** (choose "Let Google manage and protect your app signing key" when asked).

```powershell
& "$env:JAVA_HOME\bin\jarsigner.exe" -keystore V:\everthere-keys\everthere-release.jks -signedjar V:\everthere-release\EverThere-1.2.aab V:\everthere-release\EverThere-1.2-unsigned.aab everthere
```

It asks for the keystore password. Then check it:

```powershell
& "$env:JAVA_HOME\bin\jarsigner.exe" -verify V:\everthere-release\EverThere-1.2.aab
```

It should print `jar verified.`

## Play Console steps

1. **Create app**: name EverThere, default language English (US), App (not game), Free. Accept the declarations.
2. **Set up your app** (Dashboard checklist): privacy policy URL, App access, Ads, Content rating, Target audience,
   Data safety, Government apps (No), Financial features (None), Health (None), Category and contact details
   (all answers above).
3. **Main store listing**: name, short and full description, icon, feature graphic, phone screenshots.
4. **Testing > Internal testing** (first): create a release, upload `EverThere-1.2.aab`, add release notes, add your
   own Google account as a tester, and roll out. Install from the opt-in link and check sign-up, the demo and Delete account.
5. **Production**: if your developer account is a personal account created after November 2023, Google first
   requires a **closed test with at least 12 testers for 14 days** before you can apply for production access.
   Otherwise create a production release with the same bundle and send it for review (usually a few days).

## Before a public launch (risks to decide on)

- **Sign-in runs on a Clerk development instance** (`pk_test_` key). Development instances are meant for testing:
  they have user limits and weaker production protections. For a public launch, create a Clerk production
  instance (it needs a domain you own), then update the keys in `.env`, the Worker secret and
  `CLERK_AUTHORIZED_PARTIES`, and rebuild the app. Existing test users do not carry over.
- **Napster cost**: every new avatar and every call uses Napster credits. The credit guard stops calls at its cap
  (`credit_guard.cap_usd`, default $120). Check your balance before opening sign-ups to the public.
- **Families policy**: the app is for adults, but children use it on an adult's device. If Google decides it
  appeals to children, it may ask you to follow the Families policy (stricter rules for data and SDKs).
