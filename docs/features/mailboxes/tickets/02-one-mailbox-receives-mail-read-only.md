# 02: One shared Mailbox receives mail and its roster reads it

**What to build:** the first tracer bullet. The owner makes an inbox on `cmo.xyz` in the Resend dashboard. An operator registers it to a staff Workspace with its first roster member. Mail to it is limited, checked (loop guards, aligned DKIM) and recorded, and roster members read the threads as plain text in the app. Nobody else, admins included, can read it. No roster management UI, no reply.

**Blocked by:** 01.

**Status:** ready-for-agent

**Migration:** yes, owner's word needed. One migration adds `mailbox`, `mailbox_email` and `mailbox_member` (shared schema), the `member`-delete trigger for `mailbox_member`, and the `network-tables.json` entries.

**Outside settings (owner only):** the dashboard inbox (agent and forwarding off); confirm the inbound endpoint receives `inbox.email.received` for every inbox; set `MAILBOX_ALLOWLIST` and `MAILBOX_DOMAIN` on production only, leave both unset on preview and preprod.

## Done means

- [ ] Env: `MAILBOX_ALLOWLIST` (verified emails) and `MAILBOX_DOMAIN`, documented in `docs/agents/core-environment.md`. Either unset means every Mailbox route answers as if the feature did not exist and Web shows nothing.
- [ ] Operator script (spec T6a): refuses unless `MAILBOX_DOMAIN`, `CUSO_EMAIL_INBOX_ID` and `CUSO_EMAIL_FROM` are set; address read from Resend; reserved list, Cuso's id and address, mapped inbox or address, personal workspace and cap refused; an inbox with threads refused unless `--history-authorized "<reason>"`; forwarding on or a non-empty inbox agent setting refused; first roster member required and checked; confirmation prompt; audit log with ids and reason only.
- [ ] Access predicate and person-session guard (spec T1, T12) on every route, `availability` included. Mailbox looked up by id and active Workspace, live only.
- [ ] Organization exit removes roster rows inside `applyOrganizationExitChatRevocation`'s transaction, also for people with no chat rooms; the trigger covers direct `member` deletes.
- [ ] Webhook Mailbox handler as in the spec's "Webhook routing": global, per-Mailbox, sender and domain limits before any Resend call (sender from `data.email.from`, after the read only when the event lacks it), `unchecked` instead of 5xx, at most two raw downloads per instance, conditional upsert on `(mailboxId, resendEmailId)` under a live-Mailbox re-read, no verdict downgrade.
- [ ] Mailbox Resend window (3 req/s, every page and retry). Polled-read caches as the spec says.
- [ ] `GET /mailboxes/availability`, `GET /mailboxes`, thread list and thread routes with `no-store`. Sender mark bound to the DKIM `From` (spec T3). Generated client regenerated. `mailboxes` agent-surface manifest with `excluded`.
- [ ] Import-boundary test: no Soko Bot module imports the Mailbox module.
- [ ] Logging per spec T16, including Sentry body scrubbing for `/v1/mailboxes` and replay masking on Mailbox pages.
- [ ] Web: sidebar item, Mailbox list, thread list, thread as plain text (text fallback loads nothing), refresh on focus, state reset on Workspace switch or 403/404.

## Test plan

- Credential kinds on every route: session passes; impersonated session, API key, OAuth/MCP token, Coworker, delegated Coworker and bot turn token are refused.
- Predicate: admin without a roster row, member without a row, other Workspace's Mailbox, other Mailbox in the same Workspace, foreign thread id, Workspace deleted (`workspaceId` null), gate off, unverified email on the list. All 404 or the feature-off answer.
- `*.postgres.test.ts`: exit and rejoin without chat rooms restores nothing; direct `member` delete; concurrent duplicate deliveries; Workspace deleted mid-delivery writes nothing.
- Same thread id in two Mailboxes (one mail to both inboxes): each Mailbox lists and opens only its own email; rows and caches stay apart.
- Webhook: global and per-Mailbox limit (no row, no Resend call), window full and Resend 429 (`unchecked`, 200), Redis down (200), Postgres down (503), DKIM verified, failed, mismatched `From`, each loop guard, late `unchecked` replay after a checked row.
- Operator script: each refusal, history flag, missing Cuso env.
- Canary strings absent from logs on failure paths.
- One `verify-sokosumi` journey with Resend mocked: roster member opens the Mailbox and a thread; an admin without a row sees no threads.
