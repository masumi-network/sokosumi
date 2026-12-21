# 07: Close a Mailbox and delete its mail

**What to build:** an admin closes a Mailbox. Access ends at once, mail stops routing, Resend's inbox and Core's email rows are deleted, and the address stays taken. Deleting the Workspace closes its Mailboxes the same way.

**Blocked by:** 06.

**Status:** ready-for-agent

**Migration:** no (02 lands `workspaceId` as `ON DELETE SET NULL`). **Outside settings:** none, but the owner's answer to spec Q4 decides whether closing deletes threads one by one.

## Done means

- [ ] `DELETE /mailboxes/{id}`: `CLOSING`, `closedAt`, roster deleted and routing cache invalidated in one transaction.
- [ ] A sync job deletes the Resend inbox (Mailbox budget, idempotent, `shouldContinue` respected), then the `MailboxEmail` rows, then sets `CLOSED`. The row stays as a tombstone.
- [ ] A Workspace deletion that nulls `workspaceId` is picked up by the same job.
- [ ] Web: close action with a confirm that says the mail is deleted.

## Test plan

- `*.postgres.test.ts`: close during a webhook delivery (the event answers 200 `closed`); close then re-create the same address (refused); Workspace deletion closes.
- Sync job tests: Resend 404 on delete counts as done; 429 leaves `CLOSING` for the next run.
