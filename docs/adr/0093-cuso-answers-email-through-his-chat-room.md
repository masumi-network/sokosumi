# Cuso answers email through his chat room

- Status: Accepted
- Date: 2026-12-09 (address changed 2026-12-10)

A member of a business can email Cuso and get his answer as a reply in the same Email thread. His address is `cuso@sokosumi.com` for now and moves to `cmo.xyz` later (SOKD-719). Email is not a second pipeline. Core turns each email into an ordinary member message in Cuso's shared room, and Cuso answers through the mention dispatch that chat already uses. One more delivery row sends the answer back by email. Email is weaker proof than a signed-in chat. So an email runs a turn only for a verified member whose mail passes aligned DKIM, and it never counts as approval.

## Decisions (confirmed by Francis, 2026-12-09)

1. **Mail setup** (changed 2026-12-10). Cuso's address is `cuso@sokosumi.com` for now. Google Workspace stays the MX for `sokosumi.com`. Resend receives on `reply.sokosumi.com`, with `reply-preview.sokosumi.com` for previews, and a Workspace rule forwards `cuso@sokosumi.com` to `cuso@reply.sokosumi.com`. The address moves to `cmo.xyz` later by an env switch, with no code change (SOKD-719). The first version of this decision used `cmo.xyz` and `reply.cmo.xyz`; that DNS is not ours to change yet, while `sokosumi.com` already sends through Resend and its DNS is on Vercel DNS.
2. **What an email may do.** Anything a member's chat message can do, except count as approval. Strategy changes wait in the app; nothing publishes or spends from email alone.
3. **Visibility.** Email threads live in the business's shared Cuso room, visible to its members, marked "by email", with replies folded under the first message.
4. **Several Cusos.** Ask "Which business is this about?" once per new thread, unless the person has only one Cuso. Never guess. Never remember a choice from an earlier thread.
5. **Unknown or unverified senders.** One short fixed reply pointing to app.cmo.xyz, at most once per address per day, and only when DKIM passed. Otherwise silent.
6. **Cuso starting emails himself.** Not in v1. Opt-in later (SOKD-706). Built as a per-member Settings switch, off by default: Core emails a strategy Cuso said is ready (owners and admins) and posts waiting for an OK, each ask once, at most three a member a day. Each starts an Email thread routed to that Cuso, so a reply runs through the inbound path above.
7. **Known member, failed aligned DKIM.** One fixed "I couldn't verify this message, please use the app" reply. No turn runs.

Francis confirmed these later, while this ADR was in review:

8. **Decision 7's reply is capped like decision 5's** (2026-12-09). At most once per address per day. Without the cap, mail that spoofs a member's address would make Cuso send that member repeated refusals.
9. **An email never stands in as the owner's earlier message** in the apply-changes context check (2026-12-09).
10. **A temporary exception to the CMO rule "Nothing opens or names Sokosumi"** (2026-12-10). The sender and Reply-To addresses contain `sokosumi.com` until the move to `cmo.xyz`. Email bodies, subjects and links still never name or link Sokosumi.
11. **Every inbound email is stored on receipt** (2026-12-10). See "Inbound storage" below.

## How it works

- **Inbound.** Mail to `cuso@sokosumi.com` lands at Google, which forwards it to `cuso@reply.sokosumi.com`. Resend's MX on `reply.sokosumi.com` takes it and sends the signed `email.received` webhook. Core handles that webhook in its own route, separate from `webhooks/resend/newsletter.ts`. Replies skip Google: they go straight to the Reply-To address on the reply domain. The addresses come from env: `CUSO_EMAIL_FROM` and `CUSO_EMAIL_REPLY_DOMAIN`.
- **Inbound storage.** The webhook stores a `CusoEmailMessage` row for every inbound email, keyed by a unique `providerEmailId`, and answers 200. `threadId` is nullable, because an email from an unknown sender, or one waiting for the business choice, belongs to no thread yet. Processing runs in the background. A cron retries unfinished rows for 24 hours. Every outcome is recorded on the row with a reason, unknown senders and dropped mail included. A duplicate webhook finds the same row and creates no second message and no second reply. The schema is SOKD-700.
- **Reading the email.** Processing reads the email with `emails.receiving.get` and downloads the raw MIME. Nothing else happens until the sender is verified. If there is no raw MIME, the cron retries; if there is still none after 24 hours, the email is unverified and decision 7 applies.
- **Aligned DKIM is the proof.** Core runs `mailauth` on the raw MIME. A message passes when at least one DKIM signature verifies and its `d=` domain aligns, in the relaxed sense, with the `From` domain: both share the same organizational domain. SPF is not used, because Google's forward breaks its alignment. Resend's DMARC verdict is not used either: it can pass on SPF alone, and it does not pass for a sender domain with no DMARC record. The repo has no DKIM verifier today, and Resend's verdict cannot express alignment (see Spike result). That is why `mailauth` is added. Core logs Resend's `authentication` verdicts beside its own.
- **Who is writing.** The `From` address must belong to a `User` with a verified email. Their organizations give their live Cusos (`listCusosForUser`). Core runs these checks on every inbound email, replies included. One Cuso: the email goes to him. Several: decision 4 applies, and the sender's answer in the same thread picks one. No turn runs until it does. None: decision 5 applies.
- **One member message, one turn.** The email becomes a member message in Cuso's shared room, written by the verified user, with `metadata.source = "email"`. Its mention runs through `dispatchChatRoomMention` as a `source: "CHAT"` turn. It is posted by `postCusoMemberMessage` in `apps/core/src/services/cuso-room-message.service.ts`, which does the same for `mcp` and `cmo_cli`. The first email of an Email thread is a top-level message. Later emails, and Cuso's answers, are replies under it. A paused or out-of-credits Cuso answers with the words chat shows.
- **Authority.** The sender is the verified person, not an agent acting for them. So an email turn runs with direct member authority (`askedByBot: false`, as `cmo_cli` does), not the delegated authority of `mcp` (ADR 0077, ADR 0088). Approval is still withheld. Core reads `metadata.source` in three places today, and each one treats `email` as follows:
  - `ownerChatApproves`, via `isNeverOwnerChat`: an email turn never approves.
  - The previous-owner-message check in `cmo-apply-changes.service.ts`: an email never stands in as the owner's earlier message (decision 9).
  - The `delegatedByMcp` check in `chat-room-coworker-dispatch.service.ts`: `email` is not delegated.

  When a change needs approval, Cuso prepares it, and his reply says it is waiting on the Strategy page.
- **One thread row per Email thread.** The row links the thread to:
  - its Cuso (empty until the business is chosen);
  - its user;
  - the first room message;
  - the `Message-ID` chain that outbound threading needs.
- **Signed plus-address Reply-To.** Each outbound email sets `Reply-To: cuso+<threadId>.<hmac>@<reply domain>`. The HMAC is computed with a Core secret. The token only routes a reply to its thread; it proves nothing about the sender. Each email must still pass the `From`, aligned DKIM and membership checks, and its sender must be the thread's user. Mail with no token or a bad one starts a new thread. A forged token gains nothing, because identity is checked anyway. If plus-addresses turn out not to arrive, Core routes by matching `In-Reply-To` and `References` against the thread's stored `Message-ID` chain instead.
- **Outbound is a second `SokoBotDelivery` row.** When the turn's `CHAT_ROOM` delivery publishes, the same transaction adds a row with `destinationKind: "EMAIL"` and the thread id as `destinationId`. `deliverSokoBotDelivery` gains a switch on `destinationKind`. Today it handles chat-room rows only, and it suppresses a row with no room as `DESTINATION_REVOKED`. The email row reads the published room message and sends it from `Cuso <cuso@sokosumi.com>`. It sets `In-Reply-To`, `References`, the signed Reply-To and `Auto-Submitted: auto-replied`, and uses the delivery id as Resend's idempotency key. `sokosumi.com` already sends through Resend (`resend._domainkey` and `send.sokosumi.com` are verified), so outbound mail passes DMARC through Resend's aligned DKIM signature. Apart from the addresses (decision 10), no outbound email names or links Sokosumi.
- **Loop and abuse guards.** Core drops some mail without a reply:
  - mail carrying `Auto-Submitted` other than `no`, `Precedence: bulk|list|junk`, or `List-Id`;
  - mail from a mailer-daemon, a no-reply address, or Cuso's own address.

  Only the sender gets an answer, never CC. Replies are rate-limited per sender address.

## Moving to cmo.xyz (SOKD-719)

The move needs no code change:

- set `CUSO_EMAIL_FROM` and `CUSO_EMAIL_REPLY_DOMAIN` to the `cmo.xyz` values;
- set up `cmo.xyz` DNS and the Workspace forward the way decision 1 does for `sokosumi.com`.

`reply.sokosumi.com` keeps receiving after the switch, so replies to older threads still arrive. Their Reply-To tokens still route, because a token names a thread, not a domain. Once the move is done, decision 10's exception ends.

## Spike result (2026-12-09)

No live inbound email was received. No domain on the available Resend account has receiving turned on, and the account's managed `<id>.resend.app` address can be found only in the dashboard. The answers below come from the `resend@6.40.1` type definitions and Resend's receiving docs (retrieve-received-email, receiving introduction, custom domains). Two things are checked live in SOKD-699: that plus-addresses arrive, and that DKIM survives Google's forward.

- **Verdicts exist, as one value per check.** `GET /emails/receiving/{id}` returns an `authentication` object, `{ spf, dkim, dmarc }`. Each check is one of `pass | fail | gray | processing_failed | unknown`, computed by Resend's receiving server. It does not say which domain signed. So it cannot tell the sender's own signature from a forwarder's or a mail service's, and it cannot express aligned DKIM. The docs mention no `Authentication-Results` header. The SDK 6.40.1 types do not include `authentication` yet: read it as `unknown` and narrow it with zod, or bump the SDK.
- **`headers` is a flat string map.** It is typed `Record<string, string> | null`, so repeated headers such as `Received` and `DKIM-Signature` collapse into one. Never verify from it.
- **Raw MIME is offered, not guaranteed.** `raw` is typed optional and nullable. When present, `raw.download_url` is a signed URL to the original message, attachments included, with an `expires_at` (one hour in the docs' example). The webhook payload carries metadata only. So processing downloads the raw MIME right away, and a retry calls `emails.receiving.get` again for a fresh URL.
- **Any local part should arrive.** The docs say mail to any address at a receiving domain arrives. They do not name plus-addresses. `received_for` reports the envelope recipient.
- **Resend does not filter on authentication.** The docs describe no rejection of mail that fails SPF, DKIM or DMARC. Core is the only gate.
- **Receiving uses a subdomain with Resend's MX.** The docs advise a subdomain when the root domain already has MX records, which matches decision 1.

Outcome: verify aligned DKIM from the raw MIME with `mailauth`. Do not trust Resend's verdict.

## Considered options

- **Wait for `cmo.xyz` DNS before shipping.** Rejected for now: its DNS is not ours to change yet, while `sokosumi.com` already sends through Resend. The env switch keeps the move cheap (SOKD-719).
- **Move the root domain's MX to Resend.** Rejected: Google Workspace serves the team's mailboxes on the root domain.
- **Trust Resend's `dkim`/`dmarc` verdict.** Rejected for the reasons in the spike result. It stays in the logs as a cross-check.
- **Store an inbound email only once it matches a thread.** Rejected: unknown senders and emails waiting for the business choice would leave no record, and a crash between the webhook and the match would lose the email. Storing every email on receipt (decision 11) makes the webhook idempotent and gives the cron something to retry.
- **A separate email pipeline, or a hidden room per sender.** Rejected. Members should see Email threads where they work (decision 3), and a second pipeline would need its own copy of the turn, approval and credit rules.
- **Send the email as a post-publish step under the chat delivery's lease.** Rejected. A Resend outage would then either fail a chat delivery that had already succeeded, or drop the email with no retry. A separate row has its own attempts, backoff and dead letter. Its unique key (`turnId, destinationKind, destinationId, purpose`) prevents a second send.
- **Trust the Reply-To token as identity.** Rejected: forwarded or leaked mail would let anyone act in the thread.

## Consequences

- `_dmarc.sokosumi.com` has two TXT records (`v=DMARC1;p=none;`, and one with a Brevo `rua`). Two DMARC records make the policy invalid, so receivers may ignore DMARC for `sokosumi.com`. SOKD-699 keeps one.
- `sokosumi.com` is verified for sending on the Resend account behind the local Core key, but receiving is off there. SOKD-699 turns on receiving for `reply.sokosumi.com` and `reply-preview.sokosumi.com`.
