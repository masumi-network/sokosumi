# 05: Reply from a Mailbox

**What to build:** a roster member with Read and reply answers in a thread in plain text. The reply goes out from the Mailbox's address in the same thread and shows who sent it.

**Blocked by:** 04.

**Status:** ready-for-agent

**Migration:** no (`mailbox_email.direction` and `sentByUserId` land in 02). **Outside settings:** none.

## Done means

- [ ] `POST /mailboxes/{id}/threads/{threadId}/reply` with `{ text }` and an `Idempotency-Key`: access `reply`, thread inside the Mailbox's inbox, inbox id from the Mailbox row, Resend inbox reply API to the latest inbound email, `Auto-Submitted` and `X-Auto-Response-Suppress` as Cuso sets them. No recipient, `From`, header or HTML input.
- [ ] Outbound `MailboxEmail` row with `sentByUserId`, upserted by `resendEmailId`; thread caches invalidated.
- [ ] Caps per user and per Mailbox per hour in Redis, failing closed. Mailbox budget full or Resend 429 gives 429 with `Retry-After`; the client retries with the same key.
- [ ] Web: reply box for `reply` only, sending state, one idempotency key per draft, "Sent by <name>" on replies.

## Test plan

- Route tests: `read` level refused; foreign thread 404; Cuso's inbox never reachable; same key twice sends once; caps; budget full.
- `*.postgres.test.ts`: roster removal committed before the send is refused; the one-request window is recorded with `sentByUserId`.
- One `verify-sokosumi` journey with Resend mocked: reply, see it in the thread.
