# 02: One shared Mailbox receives mail and shows it read-only

**What to build:** the first tracer bullet. The owner creates an inbox in the Resend dashboard on `cmo.xyz`, and an operator registers it to a staff Workspace with a script. Mail to its address is checked (loop guards, aligned DKIM) and recorded, and gated owners and admins of that Workspace see its threads and read them as plain text in the app. No roster yet, no reply.

**Blocked by:** 01.

**Status:** ready-for-agent

**Migration:** yes, owner's word needed. Adds `mailbox` (full shape from the spec, including `state` and `closedAt`, so later slices need no second migration on it) and `mailbox_email`, both shared-schema.

**Outside settings (owner only):** create the first Resend inbox on `cmo.xyz` in the Resend dashboard (or run the ticket's script with the owner's key); confirm the existing inbound webhook endpoint sends `inbox.email.received` for every inbox, not only Cuso's; set `MAILBOX_ALLOWLIST` and `MAILBOX_DOMAIN` on production.

## Done means

- [ ] `MAILBOX_ALLOWLIST` (verified emails only) and `MAILBOX_DOMAIN` in Core's env and `docs/agents/core-environment.md`. Unset means off.
- [ ] Operator registration is a Core script, not a route (spec T6a): Workspace id and Resend inbox id in; address read from Resend; refuses an address outside `MAILBOX_DOMAIN`, Cuso's inbox, an already mapped inbox or address, a personal workspace, a Workspace at the cap; confirms the Organization name and address; logs. No Resend inbox is created by Core in this ticket.
- [ ] Gate closed by default: with `MAILBOX_ALLOWLIST` unset every Mailbox route answers as if the feature does not exist, and Web shows nothing.
- [ ] The webhook routes an active Mailbox's inbox id to the Mailbox handler: inbound budgets, read and raw download from the Mailbox budget, loop guards, aligned DKIM, `MailboxEmail` upsert, cache invalidation. Closed Mailboxes answer 200 `closed`. Temporary failures answer 503 as ADR 0094.
- [ ] The Mailbox Resend budget (3 requests a second, Redis window) wraps every Mailbox Resend call.
- [ ] `GET /mailboxes/availability`, `GET /mailboxes`, `GET /mailboxes/{id}/threads`, `GET /mailboxes/{id}/threads/{threadId}`: gate, human actor, Organization owner or admin (the roster replaces this in 04), inbox-scoped Resend reads, caches keyed by Mailbox. Generated client regenerated. `mailboxes` agent-surface manifest with `excluded`.
- [ ] Web: sidebar item, Mailbox list, thread list (sender-check mark, automated mail folded), thread as plain text, refresh on focus. Hidden when availability says no or fails.
- [ ] Logs carry no subject, body or full outside address.

## Test plan

- Route tests per spec threat: T1 (non-admin and non-member get 404), T2 (other Workspace's Mailbox id, foreign thread id), T8 (replayed `svix-id`, duplicate `resendEmailId`), T12 (gate off, Coworker key, unverified email on the list), T4 (over budget records `unchecked` with no Resend call).
- Webhook tests: DKIM pass, fail and missing raw; each loop guard; last attempt; Resend 429 gives 503.
- `*.postgres.test.ts`: the `MailboxEmail` upsert under two concurrent deliveries.
- Web: availability hidden on failure; one `verify-sokosumi` journey on a local stack with Resend mocked: open the Mailbox, open a thread.
