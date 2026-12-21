# 02: One shared Mailbox receives mail and its roster reads it

**What to build:** the first tracer bullet. The owner makes an inbox on `cmo.xyz` in the Resend dashboard. An operator registers it to a staff Workspace with its first roster member. Mail to it is limited, checked (loop guards, aligned DKIM) and recorded, and roster members read the threads as plain text in the app. Nobody else, admins included, can read it. No roster management UI, no reply.

**Blocked by:** 01.

**Status:** ready-for-agent

**Migration:** yes, owner's word needed. One migration adds `mailbox` (with `registrationReason`), `mailbox_email` and `mailbox_member` (shared schema), the `member`-delete trigger for `mailbox_member`, and the `network-tables.json` entries.

**Real-mail prerequisite (owner only):** the owner answers Q4 (retention; Resend keeps received mail after an inbox is deleted). Until then no real inbox is created, registered or pointed at traffic; development and tests use mocks only.

**Outside settings (owner only):** the dashboard inbox (agent and forwarding off); confirm the inbound endpoint receives `inbox.email.received` for every inbox; set `MAILBOX_ALLOWLIST` and `MAILBOX_DOMAIN` on production only, leave both unset on preview and preprod.

## Done means

- [ ] Env: `MAILBOX_ALLOWLIST` (verified emails) and `MAILBOX_DOMAIN`, documented in `docs/agents/core-environment.md`. Either unset means every Mailbox route answers as if the feature did not exist and Web shows nothing.
- [ ] Operator script `apps/core/scripts/mailbox-register.mts` (spec T6a), also used later for `--reconcile`: refuses unless `MAILBOX_DOMAIN`, `CUSO_EMAIL_INBOX_ID` and `CUSO_EMAIL_FROM` are set; address read from Resend; reserved list, Cuso's id and address, mapped inbox or address, personal workspace and cap refused; an inbox with threads refused unless `--history-authorized "<reason>"`; an inbox whose `receiving_address` is not `null` (a string or absent) or with a non-empty agent setting refused; first roster member required and checked; confirmation prompt; reason stored in `registrationReason`; logs carry ids only.
- [ ] Access predicate and person-session guard (spec T1, T12) on every route, `availability` included. Mailbox looked up by id and active Workspace, live only.
- [ ] Organization exit removes roster rows inside `applyOrganizationExitChatRevocation`'s transaction, also for people with no chat rooms; the trigger covers direct `member` deletes.
- [ ] Webhook Mailbox handler as in the spec's "Webhook routing": global and per-Mailbox caps (authoritative) and best-effort sender limits keyed on the parsed address and normalized domain with an `invalid-sender` bucket (spec T4), all before any Resend call when the event carries `from`, after the read otherwise, `unchecked` instead of 5xx, at most two raw downloads per instance, conditional upsert on `(mailboxId, resendEmailId)` under a live-Mailbox re-read, no verdict downgrade.
- [ ] Mailbox Resend window (3 req/s, every page and retry). Polled-read caches as the spec says.
- [ ] `GET /mailboxes/availability`, `GET /mailboxes`, thread list and thread routes with `no-store`. Thread list with a thread-wide caution only, no sender mark and no folding; verified mark per email in the thread view, bound to email id and Mailbox row (spec T3). Overlapping deliveries answer 200; a running claim lapses after a 5-minute lease. Generated client regenerated. `mailboxes` agent-surface manifest with `excluded`.
- [ ] Import-boundary test: no Soko Bot module imports the Mailbox module.
- [ ] Logging per spec T16, including Sentry body scrubbing for `/v1/mailboxes` and replay masking on Mailbox pages.
- [ ] Web: sidebar item, Mailbox list, thread list, thread as plain text (text fallback loads nothing), refresh on focus, state reset on Workspace switch or 403/404.

## Test plan

- Credential kinds on every route: session passes; impersonated session, API key, OAuth/MCP token, Coworker, delegated Coworker and bot turn token are refused.
- Predicate: admin without a roster row, member without a row, other Workspace's Mailbox, other Mailbox in the same Workspace, foreign thread id, Workspace deleted (`workspaceId` null), gate off, unverified email on the list. All 404 or the feature-off answer.
- `*.postgres.test.ts`: exit and rejoin without chat rooms restores nothing; direct `member` delete; concurrent duplicate deliveries; Workspace deleted mid-delivery writes nothing.
- Same thread id in two Mailboxes (one mail to both inboxes, two email ids): warm both caches, then each Mailbox's detail read returns only its own email id, and an attachment of the other inbox's email answers 404. A Bcc delivery (inbox absent from `To`/`Cc`) still shows; a header naming the inbox without delivery does not.
- Sender limit Resend call counts: over the limit with `from` in the event, 0 calls; malformed or multi-address `from`, counted in `invalid-sender` and never `verified`; `from` missing from the event, 1 call before the limit decides. Display-name variants of one address share a bucket.
- Webhook: global and per-Mailbox limit (no row, no Resend call), window full and Resend 429 (`unchecked`, 200), Redis down (200), Postgres down (503), DKIM verified, failed, mismatched `From`, each loop guard, late `unchecked` replay after a checked row.
- Operator script: each refusal, history flag, missing Cuso env.
- Canary strings absent from logs on failure paths.
- One `verify-sokosumi` journey with Resend mocked: roster member opens the Mailbox and a thread; an admin without a row sees no threads.
