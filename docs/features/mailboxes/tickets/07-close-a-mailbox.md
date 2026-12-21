# 07: Close a Mailbox and delete Sokosumi's copies of its mail

**What to build:** a manager closes a Mailbox. Access and routing end at once, then Resend's inbox and Sokosumi's copies (email rows and caches) are deleted, while Resend keeps received mail for an unspecified period, and the address stays taken. Mailboxes of a deleted Workspace go the same way.

**Blocked by:** 06, and the owner's answer to Q4. Ticket 01's owner check found that deleting an inbox does not delete its received mail (still readable by id) and Resend documents no retention.

**Status:** ready-for-agent

**Migration:** no (02 lands `workspaceId` as `ON DELETE SET NULL`). **Outside settings:** none.

## Done means

- [ ] `DELETE /mailboxes/{id}`: conditional `ACTIVE → CLOSING`, `closedAt`, roster deleted and routing cache purged in one transaction.
- [ ] `/sync/mailboxes` drains `CLOSING` rows and live-looking rows whose `workspaceId` is null: deletes the Resend inbox (Mailbox window, idempotent; a 404 is not proof the mail is gone), then the `MailboxEmail` rows and Redis caches, then `CLOSING → CLOSED`. The row stays as a tombstone.
- [ ] Web: close action with a confirm, and privacy text, saying the mail is removed from the app and that Resend keeps its copies of received mail.

## Test plan

- `*.postgres.test.ts`: close during a webhook delivery (no row written, 200 `closed`); close then register or create the same address (refused); Workspace deletion drained.
- Sync tests: Resend 404 on the inbox counts as the inbox gone, never as the mail gone; 429 leaves `CLOSING` for the next run; `shouldContinue` stops between Mailboxes.
