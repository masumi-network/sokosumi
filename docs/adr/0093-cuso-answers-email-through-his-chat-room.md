# Cuso answers email through his chat room

- Status: Accepted
- Date: 2026-12-09

A member of a business can email `cuso@cmo.xyz` and get Cuso's answer as a reply in the same email thread. An email is not a second pipeline. Core turns it into an ordinary member message in Cuso's shared room, and Cuso answers it through the mention dispatch that chat already uses. One more delivery row sends the answer back by email. Email is weaker proof than a signed-in chat, so it runs only for a verified member whose mail passes aligned DKIM, and it never counts as approval.

## Decisions (confirmed by Francis, 2026-12-09)

1. **Mail setup.** Google Workspace stays the MX for `cmo.xyz`. Resend receives on `reply.cmo.xyz`, and a Workspace rule forwards `cuso@cmo.xyz` there.
2. **What an email may do.** Anything a member's chat message can do, except count as approval. Strategy changes wait in the app; nothing publishes or spends from email alone.
3. **Visibility.** Email conversations live in the business's shared Cuso room, visible to its members, marked "by email", with replies folded under the first message.
4. **Several Cusos.** Ask "Which business is this about?" once per new thread, unless the person has only one Cuso. Never guess. Never carry a choice over from an earlier thread.
5. **Unknown or unverified senders.** One short fixed reply pointing to app.cmo.xyz, at most once per address per day, and only when DKIM passed. Otherwise silent.
6. **Cuso starting emails himself.** Not in v1. It may come later as an opt-in (SOKD-706).
7. **Known member, failed aligned DKIM.** One fixed reply ("I couldn't verify this message, please use the app"). No turn runs.

## How it works

- **Inbound.** Mail to `cuso@cmo.xyz` reaches Google and is forwarded to `cuso@reply.cmo.xyz`. Resend's MX on `reply.cmo.xyz` takes it and sends the signed `email.received` webhook. Core handles that webhook in its own route, separate from `webhooks/resend/newsletter.ts`. The handler reads the email with `emails.receiving.get`, downloads the raw MIME, and verifies the sender before anything else happens. Replies skip Google: they go straight to the Reply-To address on `reply.cmo.xyz`.
- **Aligned DKIM is the proof.** Core runs `mailauth` on the raw MIME. A message passes when at least one DKIM signature verifies and its `d=` domain aligns (relaxed: same organizational domain) with the `From` domain. SPF is not used: the Google forward breaks its alignment. A Resend DMARC verdict is not used either: it can pass on SPF, and it does not pass for a sender domain that has no DMARC record. Core logs Resend's `authentication` verdicts next to its own.
- **Who is writing.** The `From` address must belong to a `User` with a verified email. That user's organizations give their live Cusos (`listCusosForUser`). Core checks all of this on every inbound email, replies included. With one Cuso, the email goes to him. With several, Core sends the "Which business is this about?" reply with a numbered list, and the sender's answer in the same thread picks one. No turn runs until then. With none, the sender is unknown and decision 5 applies.
- **One member message, one turn.** The email becomes a member message in the Cuso's shared room, written by the verified user, with `metadata.source = "email"`. Its mention runs through `dispatchChatRoomMention` as a `source: "CHAT"` turn. The precedent is `sendCmoMcpChatMessage` in `apps/core/src/lib/cmo-mcp/chat.ts`, which does the same for `mcp` and `cmo_cli`. The first email of a conversation is a top-level message. Later emails, and Cuso's answers, are replies in its Thread. A paused or out-of-credits Cuso answers with the same words chat shows.
- **One thread row per email conversation.** One row links an email conversation to its Cuso (empty until the business is chosen), its user, the first room message, and the `Message-ID` chain that outbound threading needs. A second table records each inbound email by Resend id and `Message-ID`. A duplicate webhook then finds its row and creates no second message or reply. The schema itself is SOKD-700.
- **Signed plus-address Reply-To.** Each outbound email sets `Reply-To: cuso+<threadId>.<hmac>@reply.cmo.xyz`, where the HMAC is computed with a Core secret. The token only routes a reply to its thread. It proves nothing about the sender: each email still has to pass the `From`, aligned DKIM and membership checks, and its sender must be the thread's user. Mail with no token, or with a bad one, starts a new thread.
- **Email never approves.** `ownerChatApproves` returns false for `source: "email"`, as it already does for `mcp`. When a change needs approval, Cuso prepares it, and his reply says it waits on the Strategy page.
- **Outbound is a second `SokoBotDelivery` row.** When the turn's `CHAT_ROOM` delivery publishes, the same transaction adds a row with `destinationKind: "EMAIL"` and the thread id as `destinationId`. `deliverSokoBotDelivery` switches on `destinationKind`. The email row reads the published room message and sends it from `Cuso <cuso@cmo.xyz>`, with `In-Reply-To`, `References`, the signed Reply-To, and `Auto-Submitted: auto-replied`. The delivery id is Resend's idempotency key. Nothing in any outbound email names or links Sokosumi.
- **Loop and abuse guards.** Core drops, without a reply, any mail carrying `Auto-Submitted` other than `no`, `Precedence: bulk|list|junk`, or `List-Id`, and any mail from a mailer-daemon, a no-reply address, or Cuso's own address. Only the sender gets a reply, never CC. Each address has a cap on replies.

## Spike result (2026-12-09)

Sources: `resend@6.40.1` type definitions and Resend's receiving docs (retrieve-received-email, receiving introduction, custom domains).

- **Verdicts exist, but only as one value per check.** `GET /emails/receiving/{id}` returns an `authentication` object, `{ spf, dkim, dmarc }`, each one of `pass | fail | gray | processing_failed | unknown`, computed by Resend's receiving server. It does not say which domain signed. So it cannot tell the sender's own signature from a forwarder's or a mail service's, and it cannot express "aligned DKIM". The docs mention no `Authentication-Results` header. The SDK 6.40.1 types do not have `authentication` yet: read it as `unknown` and narrow it with zod, or bump the SDK.
- **`headers` is a flat string map** (`Record<string, string>`), so repeated headers such as `Received` and `DKIM-Signature` collapse into one. Never verify from it; verify from the raw MIME.
- **Raw MIME is available.** `raw.download_url` is a signed URL to the original message, attachments included, with an `expires_at` (one hour in the docs' example). The webhook payload carries metadata only, so the handler must download the raw MIME promptly. A retry calls `emails.receiving.get` again for a fresh URL.
- **Any local part is accepted.** The docs say mail to any address at a receiving domain arrives. Plus-addresses are not named, but `cuso+…@reply.cmo.xyz` is such an address. `received_for` reports the envelope recipient. This, and DKIM surviving Google's forward, are checked live in SOKD-699.
- **Resend does not filter on authentication.** The docs describe no rejection of mail that fails SPF, DKIM or DMARC. Core is the only gate.
- **The receiving domain is a subdomain with Resend's MX.** The docs advise a subdomain when the root domain already has MX records, which matches decision 1.

Outcome: verify aligned DKIM from the raw MIME with `mailauth`, rather than trusting Resend's verdict.

## Considered options

- **Move `cmo.xyz`'s MX to Resend.** Rejected: Google Workspace serves the team's mailboxes on the root domain.
- **Trust Resend's `dkim`/`dmarc` verdict.** Rejected for the reasons in the spike result. It stays in the logs as a cross-check.
- **A separate email pipeline, or a hidden room per sender.** Rejected: members should see the conversation where they work (decision 3), and a second pipeline would need its own copy of the turn, approval and credit rules.
- **Send the email as a post-publish step under the chat delivery's lease.** Rejected: a Resend outage would then either fail a chat delivery that had already succeeded, or drop the email with no retry. A separate row has its own attempts, backoff and dead letter, and its unique key (`turnId, destinationKind, destinationId, purpose`) blocks a second send.
- **Trust the Reply-To token as identity.** Rejected: forwarded or leaked mail would let anyone act in the thread.

## Consequences

- The fixed reply in decision 7 is capped like decision 5 (once per address per day). Mail that spoofs a member's address would otherwise make Cuso send that member repeated refusals.
- The Resend account behind the local Core key lists no `cmo.xyz` domain, though `resend._domainkey.cmo.xyz` exists in DNS. SOKD-699 has to confirm which Resend account holds it, then verify `cmo.xyz` for sending and `reply.cmo.xyz` for receiving on the account production Core uses.
