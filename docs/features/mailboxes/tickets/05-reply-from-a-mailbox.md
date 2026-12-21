# 05: Reply from a Mailbox

**What to build:** a roster member with Read and reply answers a specific inbound email in plain text, sees every recipient before sending, and the reply goes out from the Mailbox's address in the same thread.

**Blocked by:** 04. Ticket 01's owner check found the reply goes to the original `Reply-To`, else `From`, with no explicit recipients; only `cc`, `bcc` and reply-all exist.

**Status:** ready-for-agent

**Migration:** no. **Outside settings:** none.

## Done means

- [ ] The thread read returns, per inbound email, the effective recipients the reply would go to, one target parsed from the raw MIME headers: exactly one `Reply-To` header with one address, else exactly one `From` address. Repeated `Reply-To` headers, address lists, groups, a multi-address `From` fallback or an unparseable address mean no target, and the reply is refused. No reply-all, `cc` or `bcc` in v1. The UI shows the parsed full address as "Replies go to", apart from the verified `From`, and warns when they differ; the comparison with `expectedRecipients` uses the same parsed address.
- [ ] `POST /mailboxes/{id}/threads/{threadId}/reply` with `{ inReplyToEmailId, expectedRecipients, text, draftId }`: level `reply`; the email is inbound, in that thread of that Mailbox, and not loop-guard mail; recipients recomputed and equal to `expectedRecipients`, else 409 with the new list; several `Reply-To` addresses, an unparseable address or a `cmo.xyz` recipient refuse.
- [ ] Replies serialized per Mailbox and person (Redis lock); the roster is rechecked just before the Resend call.
- [ ] Resend inbox reply in a text-only form, inbox id from the Mailbox row, `Auto-Submitted` and `X-Auto-Response-Suppress` as Cuso sets them. Resend key `mailbox-reply:{mailboxId}:{userId}:{draftId}`; Redis keeps a hash of target and text for 24 hours, and a different target or text under the same key answers 409.
- [ ] Outbound `MailboxEmail` row with `sentByUserId`; caches invalidated.
- [ ] Caps per person and per Mailbox per hour, failing closed. Window full or Resend 429: 429 with `Retry-After`.
- [ ] Logs per spec T16: no reply text, no recipients.
- [ ] Web: reply opened from an email, "To:" lists every recipient with the `Reply-To` warning, one `draftId` per draft, 409 shows the new list and asks again, "Sent by <name>" on replies.

## Test plan

- Route tests: `read` level refused; foreign thread or email 404; outbound or loop-guard target refused; a newer email arriving does not change the target; changed recipients 409; deceptive display name (name shows the `From` address, `Reply-To` differs) shows the warning and compares on the parsed address; repeated `Reply-To` headers refused; `Reply-To` with two addresses refused; no `Reply-To` and a multi-address `From` refused; same `draftId` twice sends once; same `draftId` with other text 409; caps; window full.
- `*.postgres.test.ts`: removal committed before the recheck refuses; parallel sends by one person run one at a time.
- Credential kinds as in 02 on the reply route.
- One `verify-sokosumi` journey with Resend mocked: reply, see it in the thread.
