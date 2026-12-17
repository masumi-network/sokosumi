# CMO recovery emails (abandoned hiring)

Status: spec agreed 2026-12-15, written against `origin/main`. Patrick's welcome, the first email of the sequence, added 2026-12-17 (see [Patrick's welcome](#patricks-welcome)).

## Goal

Bring back a founder who stopped partway through hiring Cuso, or who stopped using CMO after it. Cuso writes each email about their business, names the one step that waits and links straight to it. Replies go to Cuso, and he answers. The emails stop the moment the step is done.

Measure success by steps completed after an email, not by opens.

## What `main` already has

Recovery emails are new asks in an existing system, not a new system.

- **Cuso's inbox.** `cuso@cmo.xyz` is a Resend Inbox. A member's email lands in Cuso's chat as their message, and his answer goes back in the same thread (ADR 0093, ADR 0094, `apps/cmo/user-flows/email-cuso.md`). It is live in production: `CUSO_EMAIL_FROM`, `CUSO_EMAIL_INBOX_ID` and `RESEND_INBOUND_WEBHOOK_SECRET` are set on `sokosumi-core-mainnet`.
- **No-reply.** CMO's other emails come from `CMO.XYZ <noreply@cmo.xyz>` (`cmoEmailFrom` in `apps/core/src/lib/cuso-email/config.ts`, #9586).
- **Asks by email** (`apps/core/src/services/cuso-email-asks.service.ts`, SOKD-706). Every ten minutes, Core emails each open ask ("Your strategy for Acme is ready", "3 posts wait for your OK"). Each ask starts a thread in Cuso's inbox, so a reply reaches him. One `cusoEmailThread` row per `(userId, askKey)` sends each ask once. `claimAskEmail` caps asks at three a day per member. Opt-in today (`cusoEmailAskOptIn`, Settings → Email, `PUT /v1/cmo/projects/{projectId}/email-asks`, MCP tool `cuso_email_asks`).
- **Cuso answering by email.** Turns triggered from email (`trigger.channel: "email"`) preload the skill `cmo-email-replies`. The live default version is `cmo-v37`; the newest is `cmo-v39`.

## Decisions (2026-12-15)

| #   | Decision                                                                                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | B to F come from Cuso (`cuso@cmo.xyz`), each starting a thread in his inbox, and replies go to him. A comes from `noreply@cmo.xyz`, as there is no Cuso yet. No team inbox.                                                                       |
| 2   | Cuso writes B to F. A is one fixed text.                                                                                                                                                                                                          |
| 3   | Each email is a `cusoEmailThread` row (one per ask), not a Notification: it already sends each ask once and routes a reply to Cuso.                                                                                                               |
| 4   | Only the person who signed up for CMO and hired the Cuso gets them. Other members of the organization don't.                                                                                                                                      |
| 5   | The timing in the table below stands.                                                                                                                                                                                                             |
| 6   | A recovery turn for a Cuso at checkout (D) runs past the pause and counts as free hiring.                                                                                                                                                         |
| 7   | Recovery emails are on by default for the hirer. The email's link and the mail app's one-click unsubscribe turn them off. Asks stay opt-in.                                                                                                       |
| 8   | No recovery email after a subscription ended (churned, or a failed payment): D is only for a Project that never had a `polarSubscription` row, and the free checkout exception never covers such a Cuso. Polar's emails handle those.             |
| 9   | Cuso answers a reply to email D for free while he is still at checkout, in that email's thread only (`askKey` starting `recovery:d:`), and for its first 3 replies only. A 4th reply, and any other turn of a paused Cuso, stays `cmo_paused`.    |
| 10  | Only steps that start after launch: a step that started before `CMO_RECOVERY_LAUNCH_AT` (`apps/core/src/lib/cuso-email/recovery.ts`, the release date) is never due, so nobody stuck before launch is emailed. Phases 2 and 3 share the constant. |
| -   | No trial drip: CMO has no trial. Hiring is free until the strategy is approved, then the owner pays (ADR 0068).                                                                                                                                   |

## Where people stop

Core decides where each Cuso stands (`cmoOnboardingStep` in `apps/core/src/services/cmo-overview.service.ts`): `brandBrain`, `strategy`, `checkout`, `accounts`, `done`. Two more stops sit outside it: signed up with no Cuso, and stopped opening CMO.

| #   | Stuck at                               | Read from                                           | Emails, after the step started |
| --- | -------------------------------------- | --------------------------------------------------- | ------------------------------ |
| A   | Signed up, never hired                 | Sign-up origin `cmo`, `mayHire`, never hired a Cuso | 2 hours, 3 days                |
| B   | Brand Brain read, not confirmed        | step `brandBrain`, essentials saved                 | 24 hours, 3 days               |
| C   | Strategy written, not approved         | step `strategy`, a version waiting for approval     | 1 hour, 2 days                 |
| D   | Strategy approved, not paid (the cart) | step `checkout`                                     | 2 hours, 24 hours, 3 days      |
| E   | Paid, no social network connected      | step `accounts` (also after "Skip for now")         | 24 hours, 3 days, 7 days       |
| F   | Hired and running, has not opened CMO  | step `done`, subscribed, no CMO sign-in for 14 days | day 14, day 28, then stop      |

"After the step started" is when Core moved into that step: the sign-up, the research's end (the last save of the Brand Brain's essentials, `BrandBrain.updatedAt`), the strategy version's creation, the approval, the payment. For F it is the last activity.

**C overlaps an existing ask.** "Your strategy is ready" already goes to members who opted in. Recovery C replaces it for the hirer, so nobody gets both.

## Rules for every email

- **Stop when the step moves.** Core reads the step again before Cuso writes and again before it sends. A step done cancels every email still due for it.
- **One recovery email per person per day,** across all their Cusos; the earliest step wins. It counts toward the three asks a day (`claimAskEmail`).
- **Send in daytime** in the Cuso's time zone (`ingestTimezone`), 09:00 to 18:00. An email due at night waits for 09:00.
- **Never** for a test copy, an archived Cuso (Start over), a Cuso paused for a failed payment (Polar sends those), an unverified email (a reply from it would be refused), or a person who turned recovery emails off.
- **Who gets it:** the person who hired the Cuso. For A, the person who signed up through CMO.
- **One button, added by Core,** to that Cuso's step in CMO (`/?project=<id>`), tagged `utm_source=email&utm_campaign=cmo-recovery&utm_content=<stage>-<n>`. Cuso writes the subject and words only.
- **CMO's words.** Never names Sokosumi or its features. Plain words for a founder who is not a marketer (`apps/cmo/DESIGN.md`). Under 150 words, no em dashes, in the owner's language.
- **Turning it off.** A link in the email opens a page whose one button turns them off; `List-Unsubscribe` / `List-Unsubscribe-Post` headers give mail apps one-click unsubscribe. A switch sits beside "Email me when Cuso needs me" in Settings → Email.

## What each email says

Cuso gets a brief per email: the stage, the number (1st, 2nd, 3rd), what the button does, and the facts below. He writes the subject and body from them. A later email takes another angle and never repeats an earlier one (the brief carries the earlier subjects). The examples show the intent, not text to copy.

| Stage | Facts Core gives him                                                                                               | Must say                                                                                                                             | Example subject                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| B     | business (the site's host), Brand Brain promise, buyer, competitor count, open questions                           | what he found: the promise, who buys and how many competitors; at most one open question; the strategy comes next once they check it | I read {business}. Is this you?                 |
| C     | strategy sentence, posts a month per network, the funnel's goals                                                   | the strategy in one sentence; nothing goes out until they approve                                                                    | Your marketing strategy for {business} is ready |
| D     | approved month (posts, pictures, videos, networks), smallest plan that makes all of it, first three pieces' titles | choosing a plan starts the month; the last one asks what stopped them                                                                | Your first month is ready to make               |
| E     | network with the most waiting posts, its count, the first due day                                                  | posts are written and wait for one sign-in                                                                                           | 12 posts are waiting for LinkedIn               |
| F     | posts out in 14 days, the best post and its number, the first `needsYou` row                                       | what went out and what worked; what needs them, if anything                                                                          | What I did for {business} in the last two weeks |

F is only sent while posts are going out.

**A has no Cuso yet,** so it is fixed text from `noreply@cmo.xyz`, in the locale files:

1. **Subject:** Tell me your website and I'll get to work. You signed up for CMO.XYZ but haven't given me your website yet. Give me the address and I'll read it, find your buyers and competitors, and write a month of marketing for your business. You pay nothing until you approve the strategy. **Button:** Give Cuso your website
2. **Subject:** Still want a marketing strategy? One address is all I need to start. **Button:** Start with your website

## How it works

### Deciding what is due

- **Decider (pure function).** `cmoRecoveryEmailDue(state, sent, now)` in `apps/core/src/lib/cuso-email/recovery.ts` returns the email due now, or none. `state` holds the step, when it started, the time zone, the flags above and the last activity. `sent` is the recovery rows already written. Every timing rule lives here. This is the main test target.
- **Runner.** A recovery pass in `cuso-email-asks.service.ts`, on the same Cuso email sync. Recovery asks go to the hirer, not to the opt-in list. Ask keys are `recovery:<stage>:<n>:<stepStartId>`, so a Cuso that goes back a step and stops again can be asked again.

### Cuso writes B to F

- **A turn per email.** Core starts one Cuso turn with the brief and facts and `trigger.channel: "email"`, as for an email he answers, so `cmo-email-replies` applies. His answer goes out through `startInboxThread` as a new thread in his inbox, on that ask's `cusoEmailThread` row. A reply then reaches him through the inbound path as usual.
- **The check before it leaves:** under 150 words; no Sokosumi or its features; no em dash; no link (Core adds the button); every number is one of the facts given. A refusal goes back to Cuso with the reason. A second refusal drops that email and logs it. There is no template fallback.
- **A new Cuso version.** `cmo-v40` with the skill `cmo-recovery-emails`, and the CMO evals before it merges (`docs/agents/evals.md`): one case per stage, checking the facts are used, numbers are not invented, there is one ask, the owner's language is used, and a 2nd email does not repeat the 1st.
- **Who pays for the turn.**
  - B and C: free hiring, as today.
  - D: Cuso is paused from approval until the plan is paid, and the gate refuses his turns (`requireSokoBotTurnFunding`, `cmo_paused`). The recovery turn runs past that gate and counts as free hiring (decision 6).
  - E and F: the Project's credits, like any rhythm.

### A from no-reply

A renderer in `packages/email` for A's two texts (`renderCmoSignupRecoveryEmail`), sent through `sendEmail` from `cmoEmailFrom` by a pass beside Cuso's on the same sync. It reads CMO sign-ups of the last seven days, none from before `CMO_RECOVERY_LAUNCH_AT`. It has no thread and no reply path, so its `cusoEmailThread` row has the state `NO_REPLY` and no inbox. Someone who writes to `cuso@cmo.xyz` anyway already gets the existing `no_cuso` fixed reply.

### Patrick's welcome

The sequence starts with a personal welcome from Patrick, sent as soon as someone signs up through CMO; A follows two hours later if they have not hired. It is a plain email, not a CMO one: no template, no button, one link to his calendar, and his photo under "Patrick, Sumico, Inc." (`renderCmoWelcomeEmail`). It comes from `patrick@` on Cuso's verified domain (`cmoFounderEmailFrom`), a real inbox, so a reply reaches him, not Cuso.

`sendCmoWelcomeEmails` runs first on the same sync, at any hour. It reads verified CMO sign-ups of the last six hours, so a sign-up whose origin is corrected to `cmo` later gets no welcome days on, and skips anyone A already emailed, so the welcome never comes after A. (A sign-up corrected by the migration can get A first from the Core that was live while it ran; that person gets no welcome.) One `cusoEmailThread` row per person (`askKey` `welcome`, state `NO_REPLY`) sends it once; a failed send frees the row for the next sweep. It does not count toward the three emails a day and has no off switch: it is sent once.

The photo is `apps/cmo-website/public/assets/patrick-tobler.jpg`, a JPG copy of the site's WebP, which Outlook on Windows does not show.

### Signals to confirm

- **Activity (F).** CMO has no background jobs and its access tokens last two hours (`accessTokenExpiresIn` in `apps/core/src/lib/auth.ts`). So the newest `OauthAccessToken` for `CMO_OAUTH_CLIENT_ID` and that user marks the last time they opened CMO, within two hours. Confirm CMO's server never refreshes a token without a visit.
- **CMO signups (A).** CMO's web client skips consent, so it has no `OauthConsent` row (`middleware/auth-oauth-grant.ts`, ADR 0046), and a CMO token only shows a sign-in. A person counts when their `SignUpContext.origin` is `cmo` (ADR 0052), they may hire, they never created a Cuso (archived ones included) and they open no live Cuso. Each environment's CMO `oauthClient` row needs `signUpOrigin = 'cmo'`: the migration `20261217105732_cmo_web_client_sign_up_origin` sets it on production CMO's client (the one with `https://app.cmo.xyz/api/auth/callback/sokosumi`) and moves that client's earlier `unknown` sign-ups to `cmo`. A CMO sign-up through a third-party MCP client (Claude, Codex, Cursor) records `unknown` and gets no A. Core keeps no time zone before a hire, so A uses UTC.

### CMO app and agent surface

- Settings → Email (`email-asks.tsx`): a "Reminders about unfinished steps" switch beside the asks switch.
- The setting goes on the existing `PUT /v1/cmo/projects/{projectId}/email-asks` route and the `cuso_email_asks` MCP tool, so the agent-surface mapping already exists.
- An unsubscribe landing page on app.cmo.xyz ("You won't get these emails again", with an undo).
- Flows: `apps/cmo/user-flows/email-cuso.md` gets the recovery asks and drops "networks to connect stay in Today" from Missing today. `apps/cmo/agent-flows/` gets what Cuso writes on his own. Update both READMEs' state columns.

### Measuring

- Log `cuso_email_recovery` (stage, number, projectId, sent or dropped and why) with evlog.
- Conversion: the step moved within 72 hours of an email, per stage and per email number, read from the ask rows and the step.
- Replies: replies per stage, read from the threads. A reply counts even when the step does not move.

## Tests (written first)

Decider, as a table:

- Each stage is due for email 1, then 2 (and 3), at its times and not before.
- A step that moved is due nothing; a step that moves between two emails cancels the rest.
- At most one recovery email a person a day; the earliest step wins when two Cusos are due.
- Night: due at 02:00 local is due at 09:00.
- Test copy, archived, paused for payment, unverified, turned off: nothing.
- F: not before 14 days idle; not when no posts went out; stops after day 28.
- An ask with its row already written is not due again.

Also:

- **Email check:** refuses over 150 words, Sokosumi or its features, an em dash, a link, a number not in the facts.
- **Funding:** a recovery turn runs for a Cuso paused at `checkout`; any other turn of his is still refused.
- **Runner (Postgres test):** one stuck Cuso per stage gets exactly one email across two sweeps; the hirer does not also get the opt-in "strategy ready" ask; a reply to a recovery email lands in that Cuso's chat.
- **Renderer (A):** no Sokosumi and no em dash in any locale; every locale has the same keys.
- **Evals:** the `cmo-recovery-emails` cases above.

## Delivery

1. **D, C and E.** Decider, the recovery pass, `cmo-v40` with the skill and the check, the funding exception for D, and the Settings switch with unsubscribe.
2. **A and B,** after confirming how Core spots a CMO signup.
3. **F,** after confirming the activity signal.

Each phase updates the flow files.

## Before building

- **A:** confirmed (see Signals to confirm).
- **F:** confirm CMO's access tokens are only minted on a visit.
