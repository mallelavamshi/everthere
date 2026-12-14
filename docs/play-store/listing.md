# EverThere on Google Play: listing and Play Console answers

Everything to paste into Play Console. Graphics are in this folder (rebuild with
`python scripts/marketing/play/build_assets.py`).

| Item | Value |
|---|---|
| Package name | `app.everthere` |
| Version | 2.0 (versionCode 4) |
| App bundle | `V:\everthere-release\EverThere-2.0.aab` (after you sign it; see "Sign the bundle") |
| App name | EverThere |
| Category | Parenting |
| Contact email | [support email] |
| Countries | United States only (Play Console > Release > Countries/regions) |
| Audience | Adults 18 and over (parents and caregivers) |
| Website | https://[domain] |
| Privacy policy | https://[domain]/privacy |
| Account deletion URL | https://[domain]/delete-account |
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
• Create your avatar from a short video of yourself, or from a photo and a voice recording, and approve it before anyone can use it.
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

PLANS
EverThere Family: $24.99 a month or $199.99 a year, with 150 call minutes every month. Start with a 7-day free trial that includes 30 minutes. Need more? Buy a 60-minute pack for $7.99. Cancel any time in Google Play.

Available in the United States, for adults 18 and over.

Live avatars by Napster on Microsoft Azure.
```

## Release notes (version 2.0)

```
EverThere 2.0
• Record a short video of yourself and your avatar is made from it, or use a photo and a voice recording.
• 7-day free trial, then a monthly or yearly plan; extra minute packs when you need them.
• Notifications when your avatar is ready, a call starts, or a summary is ready.
• Add memories and stories your avatar can talk about.
• Parent or guardian consent before a child is added.
• Delete your account and its data from your profile.
```

## Subscription and in-app products (Play Console > Monetize)

| Product | Type | Price (US) | Notes |
|---|---|---|---|
| `everthere_family` base plan monthly | Subscription | $24.99 per month | 7-day free trial offer; 150 min/month |
| `everthere_family` base plan yearly | Subscription | $199.99 per year | 7-day free trial offer; 150 min/month |
| `minutes_60` | In-app product (consumable) | $7.99 | 60 call minutes |

Subscription description (Play shows it on the purchase sheet):

```
Live avatar calls with your child's parent avatar. 150 call minutes every month. Start with a 7-day free trial that includes 30 minutes. Renews automatically; cancel any time in Google Play.
```

Terms of use: https://[domain]/terms. Set the app's countries to United States only before the first release.

## App access (Policy > App content > App access)

Choose **All or some functionality is restricted** and give Google a test account. Production has no demo button, so
create a reviewer account (a username and password, plus a family already set up with an approved avatar and one
child, and an active plan so calls work) and enter it in Play Console under App access. Never write the password in
this repository. Instructions to paste (fill in the bracketed parts in Play Console):

```
Sign in with the username and password provided in this form. The account already has a child and an approved avatar and a plan with call minutes. To try a call: tap the child, pick a reason, tap Call, and allow the microphone. Calls are for the signed-in parent's own avatar. The service is available in the United States only.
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
- Shares the user's location? **No**. Digital purchases? **Yes** (subscription and minute packs through Google Play).
- Expected rating: Everyone / PEGI 3 or similar.

## Data safety form

Overview answers:
- Does your app collect or share any of the required user data types? **Yes**
- Is all user data encrypted in transit? **Yes**
- Do you provide a way for users to request that their data is deleted? **Yes** (in the app and at the deletion URL)

Data **collected** (none of it is **shared** in Google's sense: Cloudflare, Clerk, Napster, Meta, Google/Firebase and RevenueCat
are service providers acting for EverThere, which Google does not count as sharing. If you would rather be cautious,
list photos, videos and audio as shared with Napster, the service provider that builds the avatar). For every type below: purpose **App functionality** (plus
**Account management** for name and email); not optional unless noted; not processed ephemerally.

| Data type (Play's names) | What it is in EverThere |
|---|---|
| Personal info > Name | Account name; children's names |
| Personal info > Email address | Account email (sign-in) |
| Personal info > Other info | Child's birthday, a daycare's name and address |
| Photos and videos > Photos | Parent's avatar photo; optional child photo; daycare logo |
| Photos and videos > Videos | The parent's avatar video (original file deleted 7 days after approval) |
| Audio > Voice or sound recordings | The parent's voice recording for the avatar; the child's speech, streamed live to the avatar during a call (not recorded by us) |
| App activity > Other user-generated content | Comfort plans, today notes, memories and stories, caregiver notes, session transcripts and summaries |
| App activity > Other actions | Call minutes used (billing records) |
| Device or other IDs | ID of a registered shared classroom tablet; push notification token |
| Financial info > Purchase history | Which plan or minute pack the family has (payment itself is handled by Google Play; we never see card details) |

Not collected: location, contacts, payment card details, health info, messages (SMS/email), web history, files, calendar,
app performance/crash data, advertising IDs.

## Sign the bundle (you, with your keystore password)

The bundle is built but unsigned. Sign it with the same keystore as the GitHub APK; Play will use it as your
**upload key** (choose "Let Google manage and protect your app signing key" when asked).

```powershell
& "$env:JAVA_HOME\bin\jarsigner.exe" -keystore V:\everthere-keys\everthere-release.jks -signedjar V:\everthere-release\EverThere-2.0.aab V:\everthere-release\EverThere-2.0-unsigned.aab everthere
```

It asks for the keystore password. Then check it:

```powershell
& "$env:JAVA_HOME\bin\jarsigner.exe" -verify V:\everthere-release\EverThere-2.0.aab
```

It should print `jar verified.`

## Play Console steps

1. **Create app**: name EverThere, default language English (US), App (not game), Free. Accept the declarations.
2. **Set up your app** (Dashboard checklist): privacy policy URL, App access, Ads, Content rating, Target audience,
   Data safety, Government apps (No), Financial features (None), Health (None), Category and contact details
   (all answers above).
3. **Main store listing**: name, short and full description, icon, feature graphic, phone screenshots.
4. **Testing > Internal testing** (first): create a release, upload `EverThere-2.0.aab`, add release notes, add your
   own Google account as a tester, and roll out. Install from the opt-in link and check sign-up, the trial, a call and Delete account.
5. **Production**: if your developer account is a personal account created after November 2023, Google first
   requires a **closed test with at least 12 testers for 14 days** before you can apply for production access.
   Otherwise create a production release with the same bundle and send it for review (usually a few days).

## Before a public launch (risks to decide on)

- **Clerk production instance**: 2.0 must be built with a `pk_live_` key (see `launch-checklist.md`).
- **Napster cost**: every new avatar and every call uses Napster credits. The credit guard stops calls at its cap
  (`credit_guard.cap_usd`, default $120). Check your balance before opening sign-ups to the public.
- **Families policy**: the app is for adults, but children use it on an adult's device. If Google decides it
  appeals to children, it may ask you to follow the Families policy (stricter rules for data and SDKs).
