# 05: Reply from a Mailbox

**What to build:** a roster member with Read and reply answers a specific inbound email in plain text, sees every recipient before sending, and the reply goes out from the Mailbox's address in the same thread.

**Blocked by:** 04. Ticket 01's owner check found the reply goes to the original `Reply-To`, else `From`, with no explicit recipients; only `cc`, `bcc` and reply-all exist.

**Status:** ready-for-agent

**Migration:** no. **Outside settings:** none.

## Done means

- [ ] The thread read returns, per inbound email, the effective recipients the reply would go to, the email's `Reply-To`, else its `From`. No reply-all, `cc` or `bcc` in v1. The view warns when `Reply-To` differs from `From`.
- [ ] `POST /mailboxes/{id}/threads/{threadId}/reply` with `{ inReplyToEmailId, expectedRecipients, text, draftId }`: level `reply`; the email is inbound, in that thread of that Mailbox, and not loop-guard mail; recipients recomputed and equal to `expectedRecipients`, else 409 with the new list; several `Reply-To` addresses, an unparseable address or a `cmo.xyz` recipient refuse.
- [ ] Replies serialized per Mailbox and person (Redis lock); the roster is rechecked just before the Resend call.
- [ ] Resend inbox reply in a text-only form, inbox id from the Mailbox row, `Auto-Submitted` and `X-Auto-Response-Suppress` as Cuso sets them. Resend key `mailbox-reply:{mailboxId}:{userId}:{draftId}`; Redis keeps a hash of target and text for 24 hours, and a different target or text under the same key answers 409.
- [ ] Outbound `MailboxEmail` row with `sentByUserId`; caches invalidated.
- [ ] Caps per person and per Mailbox per hour, failing closed. Window full or Resend 429: 429 with `Retry-After`.
- [ ] Logs per spec T16: no reply text, no recipients.
- [ ] Web: reply opened from an email, "To:" lists every recipient with the `Reply-To` warning, one `draftId` per draft, 409 shows the new list and asks again, "Sent by <name>" on replies.

## Test plan

- Route tests: `read` level refused; foreign thread or email 404; outbound or loop-guard target refused; a newer email arriving does not change the target; changed recipients 409; ambiguous recipients refused; same `draftId` twice sends once; same `draftId` with other text 409; caps; window full.
- `*.postgres.test.ts`: removal committed before the recheck refuses; parallel sends by one person run one at a time.
- Credential kinds as in 02 on the reply route.
- One `verify-sokosumi` journey with Resend mocked: reply, see it in the thread.
