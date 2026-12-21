# Mailboxes: spec

Status: draft for owner review, revised after two design reviews (see [Review resolutions](#review-resolutions)). No feature code yet. Tickets: [tickets/](./tickets/). Proposed ADR: [ADR 0098](../../adr/0098-mailboxes-are-resend-inboxes-with-a-core-roster.md).

A **Mailbox** is a shared team email address on `cmo.xyz` that belongs to an Organization workspace. A **Mailbox roster** of people reads it, and some of them reply from it. Resend keeps the mail, as it does for Cuso ([ADR 0094](../../adr/0094-cuso-email-threads-live-in-resend-inboxes.md)). Core keeps the address-to-inbox mapping, the roster and slim per-email rows. Cuso's own inbox and his **Email threads** stay as they are.

## Owner decisions this spec builds on

1. Shared team Mailboxes first. Personal ones come later. Gmail and Outlook through Soko Bot stay separate.
2. Domain `cmo.xyz`, the same Resend team and API key as `cuso@cmo.xyz`. Only people given access use the feature, and after a deploy nobody has access: the gate is closed by default and only the owner (or Sumi on the owner's word) opens it.
3. The first slice works with an inbox that already exists in Resend, made in the Resend dashboard and registered to a Workspace by an operator. Admins creating inboxes through the Resend Inbox API comes later, once receiving and the roster are proven. Resend stays the message store, and Core stores only slim rows.
4. Access per Mailbox is a roster with the level **read** or **read and reply**, copied from chat room membership (`ChatRoomUserMember`). Removing a person revokes at once.
5. The v1 UI is a simple mail view in the app (thread list, thread, reply), not chat messages.
6. No Soko Bot access in v1. Later it is opt-in and read-only. A shared bot never sends from a Mailbox. The guest-turn privacy rules apply: a missing role is a guest.
7. Cuso's single-inbox channel stays untouched. The inbound webhook routes by Resend inbox id: Cuso's id keeps its handler, another known Mailbox id goes to the Mailbox handler, and unknown ids are dropped as today.
8. v1 limits: a fixed number of Mailboxes per Workspace, Cuso's attachment rules (5 files, 10 MiB each), Cuso's sender checks (aligned DKIM, loop guards). Mailbox traffic gets its own share of Resend's 10 requests a second.
9. The name is "Mailbox". "Email thread" stays Cuso's.

## 1. Threats and the access design

Each threat lists what goes wrong and what stops it. The ticket that carries the guard is in brackets.

| #   | Threat                                                                                                                                                                                                     | Guard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | **Who reads which mail.** A Workspace member who is not on a Mailbox's roster reads its mail, or an admin reads a registered inbox's old mail before anyone granted it.                                    | One access predicate in Core for every Mailbox read and write: person session (T12), the gate, the active Workspace is the Mailbox's, a live Organization `Member` row, and a roster row. The roster table, the predicate and organization-exit cleanup ship in ticket 02, before any mail is served. Admins have no implicit read; the operator grants the first roster member explicitly at registration. [02]                                                                                                                                                                                                                                                                                                                                                                                   |
| T2  | **Cross-workspace and cross-mailbox leaks.** A request names a Mailbox, thread, email or attachment of another Workspace or another Mailbox of the same Workspace, or a cache key mixes two.               | Core looks a Mailbox up by `id` **and** the caller's active Workspace, and takes its Resend inbox id from its own row, never from the request. Every read proves the chain positively: inbox-scoped thread read (`/inboxes/{inbox}/threads/{thread}`), the email is in that thread, the attachment is on that email. Anything else is a uniform 404. Responses carry no Resend URLs or inbox ids. Read caches are keyed by Mailbox id and read only after the predicate passes. [02, 03]                                                                                                                                                                                                                                                                                                           |
| T3  | **Spoofed senders.** Mail claims to come from a colleague, a customer or the Mailbox itself, or a display name or `Reply-To` misleads.                                                                     | Cuso's aligned DKIM check on the raw MIME (`verifyAlignedDkim`). The "verified" badge shows only when the DKIM result's single raw `From` address equals the address the view displays. The view always shows the full address, never only a display name, and shows `Reply-To` when it differs. Unverified, not checked and mismatched are each marked, in the list preview too. v1 never acts on mail by itself. [02]                                                                                                                                                                                                                                                                                                                                                                            |
| T4  | **Mail bombs.** A flood of mail burns the Resend budget, fills Redis and Postgres, or fills the view.                                                                                                      | Limits run in this order: (1) a global Mailbox and a per-Mailbox hourly count, keyed by event, before any Resend call; (2) after reading the email, per-sender and per-domain counts on its `From`. Over (1), Core writes no row at all; over (2), it writes the row as `unchecked` and skips the raw download. Rows and Redis keys are bounded per Mailbox per hour. Loop-guard mail is recorded with its reason and folded in the list. Resend caps one email at 40 MB. [02]                                                                                                                                                                                                                                                                                                                     |
| T5  | **Address enumeration and look-alikes.** Outsiders probe which addresses exist; a Workspace takes `support@`, `billing@` or `cuso@` and phishes as CMO.XYZ.                                                | Resend's MX accepts every address on `cmo.xyz`, and a Mailbox never sends an automatic reply or bounce, so SMTP reveals nothing. A reserved list applies from the first registration (`cuso`, `noreply`, `patrick`, `postmaster`, `abuse`, `admin`, `support`, `billing`, `security`, `hostmaster`, `webmaster`, `dmarc`, `mailer-daemon`, `info`, `hello`, `team`, `cmo`, `sokosumi`). In-app creation rate-limits failed attempts before checking availability, and reserved, taken and provider conflicts all answer the same "address unavailable". Q1 decides the Organization-slug prefix before self-service widens. [02, 06]                                                                                                                                                               |
| T6  | **Address reuse.** A closed Mailbox's address is created again by another Workspace, which then receives mail meant for the first.                                                                         | A closed Mailbox keeps its row as a tombstone, so its address stays taken. v1 never reuses an address. [02 schema, 07]                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| T6a | **Operator registration.** Someone attaches an inbox to the wrong Workspace, attaches Cuso's inbox, attaches one inbox twice, or exposes an inbox's earlier mail to a new team.                            | Only an operator registers, with a Core script run with production database access; no route exists. The script refuses to run unless `MAILBOX_DOMAIN`, `CUSO_EMAIL_INBOX_ID` and `CUSO_EMAIL_FROM` are all set. It reads the inbox from Resend and takes the address from Resend's answer, and refuses: an address outside `MAILBOX_DOMAIN`, a reserved address, Cuso's inbox id or address, an inbox or address already mapped, a personal workspace, a Workspace at the cap, and an inbox that already holds a thread unless `--history-authorized "<reason>"` is given. It requires the first roster member, who must be a verified Organization member. It prints the Organization and address for confirmation, and its audit log holds ids and the reason, not the address. [02]            |
| T7  | **Removal and exit races.** A person removed from the roster or the Organization keeps reading, replies again, or gets an old grant back on rejoining.                                                     | No grant is cached: every request reads the roster and `Member` rows. A grant locks the `Member` row and the active Mailbox row in its transaction, so it cannot commit after an exit. Exit removes roster rows twice over: in `applyOrganizationExitChatRevocation`'s transaction and in a trigger on `Member` delete, like `chat_room_hard_leave_on_organization_member_delete`, so direct deletes are covered and rejoining restores nothing. Replies are serialized per Mailbox and person and recheck the roster just before the Resend call; a reply already handed to Resend when the removal commits still goes out, at most one, recorded with `sentByUserId`. Responses are `Cache-Control: private, no-store`; Web drops Mailbox state on a Workspace switch or a 403/404. [02, 04, 05] |
| T8  | **Webhook replay and duplicate ids.** A captured event is posted again, Resend retries one, or one message sent to two inboxes shares an id.                                                               | The signature check (`svix-signature` with `svix-timestamp` tolerance) stays, and the `svix-id` claim dedups retries. `MailboxEmail` is unique on `(mailboxId, resendEmailId)`, never on the email id alone; a row is never moved to another Mailbox, and a late `unchecked` replay never downgrades a checked verdict. Ticket 01's owner check confirms how Resend ids a message sent to two inboxes. [01, 02]                                                                                                                                                                                                                                                                                                                                                                                    |
| T9  | **Attachments.** Executables, active content, path tricks in names, memory blow-up, or a stored copy that outlives access.                                                                                 | Cuso's rules: 5 files per email, 10 MiB each, types on the user-upload list, active types served as `text/plain`. Inline images are listed as downloads (not rendered by `cid:`), under the same rules. The route names the thread and proves inbox → thread → email → attachment. Core streams the provider body with a 10 MiB byte cap (not the buffering `downloadReceivedEmailFile`), with `Content-Disposition: attachment` and a sanitized RFC 5987 filename (no path separators or control characters, `.txt` for active types) and `nosniff`. No stored copy. Malware scanning is Q6. [03]                                                                                                                                                                                                 |
| T10 | **HTML rendering, XSS and remote content.** Mail HTML runs script, steals the session, or tracks readers with remote images or CSS.                                                                        | Default view is plain text; the HTML-to-text fallback is a pure string conversion that loads nothing. "Show formatted" uses DOMPurify, which does not sanitize CSS, so Core-side rules also drop `<style>`, `<link>`, `<meta>`, `<base>`, `<form>`, SVG and media elements, `srcset`, and every style declaration with `url(`, `image-set(`, `@import` or `expression(`. Links keep only `http(s)` and `mailto` targets. The result goes into an `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` (no `allow-scripts`, no `allow-same-origin`) through `srcdoc`, whose wrapper starts with a CSP `default-src 'none'; style-src 'unsafe-inline'; img-src data:` before any content. A real-browser test proves zero network requests. [03]                                         |
| T11 | **Reply to the wrong person or from the wrong address.** A reply goes out from another Mailbox or Cuso's inbox, to a newer email than the one read, to a spoofed `Reply-To`, or to more people than shown. | The draft names the inbound email it answers, taken from the thread on screen. Core proves it is an inbound email in that thread of that Mailbox and not loop-guard mail, then computes the effective recipients from the email itself; the view showed the same full list, and the request carries it as `expectedRecipients`. Any difference answers 409 and the user confirms again. Several `Reply-To` addresses, an unparseable address, a `cmo.xyz` recipient or loop-guard mail refuse. Inbox id from the Mailbox row; plain text; no recipient, `From` or header input. Ticket 01's owner check states what Resend's reply API does with `Reply-To`, `CC` and reply-all, and the effective-recipient rule follows it. [01, 05]                                                             |
| T12 | **Access gate bypass.** Someone calls Core with an API key, an OAuth or MCP token, a Coworker or delegated Coworker credential, a bot turn token, or an impersonated session.                              | Every Mailbox route, `availability` included, requires `isPersonSession` and no `impersonatedBy`, then the live verified allowlist, active Workspace and `Member` checks. Tests cover each credential kind on reads and writes. The group is off the agent surface. No Soko Bot turn, owner turns of a personal bot included, gets Mailbox content, tools or context: an import-boundary test keeps the Mailbox module out of Soko Bot code. Resend's built-in inbox agent and forwarding stay off on every registered inbox (ADR 0094). The webhook is not gated. [02]                                                                                                                                                                                                                            |
| T13 | **Retention and deletion.** Mail survives a closed Mailbox, a deleted Workspace or a deleted user; a late webhook or provisioning call revives one.                                                        | A Mailbox counts as live only when `state = ACTIVE` and `workspaceId` is not null, checked at write time inside the transaction, never only through the routing cache. All state changes are conditional (`UPDATE … WHERE state = …`). From ticket 02, a deleted Workspace closes its Mailboxes for routing and access at once. Ticket 07 deletes the Resend inbox, `MailboxEmail` rows and Redis caches, keeps the tombstone, and is blocked by the owner's answer to Q4: a 404 on the inbox does not prove its mail is gone. Deleting a user removes their roster rows and nulls `sentByUserId`. [02, 07]                                                                                                                                                                                        |
| T14 | **Domain reputation.** A compromised account sends spam from `cmo.xyz`.                                                                                                                                    | v1 replies only in threads that started with inbound mail, to recipients computed from that mail. Replies have caps per person and per Mailbox per hour. Every reply records who sent it. [05]                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| T15 | **Cuso regression.** The routing change breaks Cuso, or a Mailbox flood gets the shared webhook disabled.                                                                                                  | Cuso's configured inbox id is reserved: a match goes to Cuso's path and never falls through to Mailbox lookup, even while Cuso email is off. The Mailbox handler never answers 5xx for a budget, a Resend failure or a Redis failure: it records `unchecked` (or nothing) and answers 200. Only a Postgres failure answers 503, which fails Cuso the same way today. [01, 02]                                                                                                                                                                                                                                                                                                                                                                                                                      |
| T16 | **Leaks through logs and error reports.** A provider error, breadcrumb, request body or session replay carries an address, subject, reply text or signed URL.                                              | Mailbox logs use a field allowlist: ids, outcome, budget name, HTTP status, error class. No address, subject, body, filename or URL, and no raw `error.message` from Resend or `mailauth`. Expected provider errors (429, 5xx, 404) log `warn` with `reportToSentry: false`. Sentry drops request bodies for `/v1/mailboxes`, and Web session replay masks Mailbox pages. Failure-path tests assert canary strings are absent. [02, 05]                                                                                                                                                                                                                                                                                                                                                            |

### The access gate

The repository gates features two ways: a fixed beta Organization slug (social queue, newsletters) and an email allowlist in Core's env (`CMO_HIRE_ALLOWLIST`, read with `isOnEmailAllowlist`). Mailboxes use the **email allowlist**, because the owner gives access to people:

- `MAILBOX_ALLOWLIST`: emails or `@domains`, same schema as `CMO_HIRE_ALLOWLIST`, verified emails only (`requireVerifiedEmail`).
- Closed by default: unset or empty means off for everyone. Only the owner (or Sumi on the owner's word) edits it. Workspace admins cannot grant the gate, only the roster behind it.
- `MAILBOX_DOMAIN` must also be set; it stays unset on preview and preprod, which share the Resend team, so they serve and register nothing.
- Core checks the gate on every Mailbox route; Web asks `GET /v1/mailboxes/availability` and hides the feature when the answer is no or the read fails.
- Removing a person ends their access on their next request after the redeploy.

A person **reads** a Mailbox only when all hold: person session, the gate, the Mailbox is live and in their active Workspace, a `Member` row in its Organization, and a roster row. A person **manages** a Mailbox (roster, later create and close) with the same checks except the roster row, plus Organization owner or admin (`isOrganizationOwnerOrAdmin`). Managing does not grant reading. Personal workspaces have no Mailboxes.

## 2. Spec

### Problem Statement

A team that works in Sokosumi has no shared address of its own. Mail to "sales@" or "press@" lands in someone's personal inbox, the rest of the team does not see it, and answers go out from personal accounts. Cuso has an inbox on `cmo.xyz`, but it turns mail into chat for him, which is not a team inbox.

### Solution

A Workspace gets a Mailbox such as `acme-sales@cmo.xyz`. Its admins name who may read it and who may also reply. Mail to the address appears in a simple mail view: threads, a thread, and a reply box for those allowed to reply. Replies go out from the Mailbox's address in the same thread, to the people the screen showed. Removing a person ends their access immediately. The feature is visible only to people the owner gave access to.

### Goals

- Shared addresses per Workspace on `cmo.xyz`, first registered by an operator, later created by admins.
- Per-Mailbox roster with two levels, revoked at once.
- Read threads and reply in them in the app.
- No change to Cuso's email channel; Mailbox traffic cannot get the shared webhook disabled.

### Non-goals (v1)

- Personal Mailboxes, and connecting Gmail or Outlook (Soko Bot keeps those).
- Starting new threads, editing recipients, CC/BCC, forwarding, HTML or rich-text replies, attachments on replies, saved drafts, signatures.
- Any Soko Bot or Cuso access to Mailboxes: no tools, no context, no CLI or MCP.
- Custom domains, per-Workspace subdomains, address renames.
- Notifications, search, labels or folders, thread assignment.
- Loading remote images, rendering inline `cid:` images, malware scanning.
- A team-wide Resend limiter for non-Mailbox mail (Q5).

### User Stories

1. As an operator, I want to register an existing Resend inbox to a Workspace with its first roster member, so that a staff team can start using it.
2. As an operator, I want registration to refuse Cuso's inbox, reserved or taken addresses, and inboxes with earlier mail unless I state why that history may be shown, so that no mail lands with the wrong team.
3. As a Workspace admin, I want to add a member of my Workspace to a Mailbox with read or read-and-reply access, so that the right people see the mail.
4. As a Workspace admin, I want to change a person's level or remove them and know it takes effect at once, so that a leaver or a mistake does not leak mail.
5. As a Workspace admin, I want to create a Mailbox with an address and display name, and to be told only that an address is unavailable, so that I can pick another.
6. As a Workspace admin, I want to see how many Mailboxes my Workspace may still have, so that I am not surprised by the cap.
7. As a Workspace admin, I want to close a Mailbox, so that its address stops receiving mail into the app and its mail is deleted.
8. As a Workspace admin, I want to see who replied from a Mailbox, so that I can answer for what went out.
9. As a roster member, I want the thread list sorted by the latest email, with full sender address, subject and preview, so that I can triage.
10. As a roster member, I want to read every email in a thread, oldest first, including our replies, so that I have the whole conversation.
11. As a roster member, I want a clear mark when a sender is not verified, not checked, or differs from the signed address, so that I do not trust a spoof.
12. As a roster member, I want auto-replies and bulk mail folded away, so that real mail stands out.
13. As a roster member, I want plain text by default and a safe formatted view on request, so that I can read newsletters without risk.
14. As a roster member, I want to download allowed attachments, including pasted screenshots, and see the names of those not allowed, so that I know what was sent.
15. As a roster member with read-and-reply, I want to answer a specific email and see exactly who will receive my reply, so that it never goes to someone I did not see.
16. As a roster member with read-and-reply, I want a reply I send twice by accident to go out once, so that the customer gets no duplicate.
17. As a roster member with read access only, I want no reply box, so that I cannot send by mistake.
18. As a roster member, I want the view to refresh when I return to the tab, so that I see new mail without reloading.
19. As a person without access, I want no Mailbox entry anywhere, so that the beta does not confuse me.
20. As a person who left the Organization and rejoined, I want no old Mailbox access back, so that the roster stays deliberate.
21. As the owner, I want to give and take access by editing one list, closed by default, so that I control the beta.
22. As the owner, I want Cuso's email to keep working exactly as before, even during a Mailbox flood, so that the beta cannot break him.
23. As ops, I want each inbound email's outcome in structured logs without any mail content or address, so that I can debug without reading mail.
24. As ops, I want to see when Mailbox traffic hits its limits, so that I can raise them or find the flood.
25. As a sender outside Sokosumi, I want my mail accepted without bounces or auto-replies, so that the address behaves normally.

### Data model

Three shared-schema tables (not Network models; listed under `shared` in `network-tables.json`), all in ticket 02's one migration. Core keeps no subject, body, outside address or file.

**`Mailbox`** (`mailbox`): one row per address, kept as a tombstone after closing.

| Column                  | What it holds                                                            |
| ----------------------- | ------------------------------------------------------------------------ |
| `id`                    | Core's id.                                                               |
| `workspaceId`           | The Organization workspace. `ON DELETE SET NULL`; null counts as closed. |
| `address`               | Lower-case full address, unique. Stays taken after closing.              |
| `displayName`           | The inbox's `from_name`.                                                 |
| `resendInboxId`         | Unique. Null only while provisioning (ticket 06).                        |
| `state`                 | `PROVISIONING`, `ACTIVE`, `CLOSING`, `CLOSED` (SQL CHECK).               |
| `createdByUserId`       | Operator or admin who made it. `ON DELETE SET NULL`.                     |
| `createdAt`, `closedAt` | Times.                                                                   |

Indexes: unique `address`, unique `resendInboxId`, `(workspaceId, state)`.

**`MailboxMember`** (`mailbox_member`): the roster, shaped like `ChatRoomUserMember`: `id`, `mailboxId` (cascade), `userId` (cascade), `access` (`read` or `reply`, SQL CHECK), `addedByUserId` (set null), `createdAt`. Unique `(mailboxId, userId)`, index `userId`. A trigger on `member` delete removes the person's rows for Mailboxes of that Organization.

**`MailboxEmail`** (`mailbox_email`): one slim row per email Core checked or sent: `id`, `mailboxId` (cascade), `resendEmailId`, `resendThreadId`, `direction` (`inbound`/`outbound`), `senderCheck` (`verified`, `unverified`, `mismatch`, `unchecked`), `guard` (loop-guard reason or null), `sentByUserId` (set null), `receivedAt`. Unique `(mailboxId, resendEmailId)`, index `(mailboxId, resendThreadId)`.

Cuso's `cuso_email_thread` is not touched.

### API

All under `/v1/mailboxes`, person sessions only, behind the gate, scoped to the active Workspace, `Cache-Control: private, no-store`. Shapes go in Core's OpenAPI and the generated client; Web calls them through services and actions.

| Operation                                                                            | Who            | Ticket | Notes                                                                                                                                    |
| ------------------------------------------------------------------------------------ | -------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /mailboxes/availability`                                                        | person session | 02     | `{ enabled, canManage }`.                                                                                                                |
| `GET /mailboxes`                                                                     | gate + member  | 02     | Mailboxes the caller is on, with level. Managers also see the others (no read), the cap and the count.                                   |
| `GET /mailboxes/{id}/threads?cursor=`                                                | roster         | 02     | One Resend list call per page, stale-while-revalidate cache, joined with `MailboxEmail` verdicts.                                        |
| `GET /mailboxes/{id}/threads/{threadId}`                                             | roster         | 02     | Emails oldest first, verdicts, full `From`, `Reply-To`, text; attachments from 03; effective reply recipients per inbound email from 05. |
| `GET /mailboxes/{id}/threads/{threadId}/emails/{emailId}/attachments/{attachmentId}` | roster         | 03     | Proof chain, streamed (T9).                                                                                                              |
| `GET`, `PUT`, `DELETE /mailboxes/{id}/members[/{userId}]`                            | manager        | 04     | `PUT { access }`, organization members only, idempotent.                                                                                 |
| `POST /mailboxes/{id}/threads/{threadId}/reply`                                      | roster `reply` | 05     | `{ inReplyToEmailId, expectedRecipients, text, draftId }`.                                                                               |
| `POST /mailboxes`                                                                    | manager        | 06     | `{ localPart, displayName }`.                                                                                                            |
| `DELETE /mailboxes/{id}`                                                             | manager        | 07     | Close.                                                                                                                                   |

Agent surface: a `mailboxes` manifest with `excluded: "Owner decision: no agent access to Mailboxes in v1 (no Soko Bot, CLI or MCP)."`.

Latency: availability, Mailboxes and members are database-only (warm p95 under 300 ms). Thread reads follow `docs/agents/polled-reads.md`: answer from the cache when present, refresh in the background, back off when the budget is full; a cold page waits on Resend once. The PR for 02 measures it.

### Webhook routing

The route stays `/v1/webhooks/resend/inbound`, same secret, `inbox.email.received` only.

1. No secret: answer 200 `received: false` and warn, as today.
2. Verify the signature (401 on failure). Ignore other event types and outbound emails (200).
3. Route by `inbox_id`, first match wins and is terminal:
   - equal to the configured `CUSO_EMAIL_INBOX_ID`: Cuso's path. With Cuso email off (`CUSO_EMAIL_FROM` unset) it answers 200 `received: false` with today's warning. No Mailbox lookup ever runs for this id;
   - a live Mailbox (`ACTIVE`, `workspaceId` not null): the Mailbox handler;
   - a Mailbox that is not live: 200, logged `closed`;
   - anything else: 200, dropped as today.
     The inbox-id lookup may be cached for a minute; the handler re-reads the row before writing.
4. Dedup on `svix-id` with Cuso's claim, finish and release. If Redis does not answer, the Mailbox path goes on unclaimed, since its writes are idempotent.

**The Mailbox handler** never answers 5xx except when Postgres fails:

1. Count the event against the global Mailbox and per-Mailbox hourly limits (Redis). Over either, or Redis down: log, write nothing, 200. The thread still shows from Resend, its email marked not checked.
2. Take one request from the Mailbox Resend window without waiting. Full, or Resend answers 429, 5xx or times out: write the row as `unchecked`, 200.
3. `getReceivedEmail`. Count per-sender and per-domain limits on its `From`; over: `unchecked`, 200.
4. Take one more request and download the raw MIME (at most two raw downloads at once per instance). Run loop guards and aligned DKIM; set `verified`, `unverified` or `mismatch` (T3).
5. In one transaction: re-read the Mailbox and require it live; insert or upgrade the row on `(mailboxId, resendEmailId)`; a checked verdict is never replaced by `unchecked`.
6. Invalidate the Mailbox's thread caches. 200.

The last attempt (event older than 24 hours) behaves the same, since nothing here retries.

### Provisioning (ticket 06)

1. In one transaction under a lock on the Workspace: rate-limit failed attempts, check reserved list, address free and cap (Mailboxes not `CLOSED`, provisioning and closing included); insert `PROVISIONING`; add the creator with `reply`.
2. Create the Resend inbox with `from_name`, agent and forwarding off, idempotency key from the row id.
3. `UPDATE … SET state = ACTIVE, resendInboxId = … WHERE id = … AND state = PROVISIONING`. If that changes nothing (the row went `CLOSING`), queue the new inbox for deletion.

A Resend refusal deletes the row; every refusal answers "address unavailable". `/sync/mailboxes` (every 5 minutes in `apps/core/vercel.json`, production only, honouring `shouldContinue`) finishes `PROVISIONING` rows older than five minutes with the same key, and from ticket 07 drains closing ones.

The cap is `MAILBOXES_PER_WORKSPACE = 3` (Q3), applied to operator registration from ticket 02.

### Resend budget

Resend allows 10 requests a second for the whole team. Mailbox calls take from a Redis window of **3 requests a second** across all Core instances: every SDK call, every page of a paged call and every retry. The window is a ceiling for Mailboxes, not a reservation for anyone else: it keeps a Mailbox flood from using more than 3, but nothing in v1 stops other Sokosumi mail from using all 10 (Q5).

When the window is full: the webhook records `unchecked` and answers 200; reads serve the cache or answer 429 with `Retry-After`; replies answer 429 and the client retries with the same `draftId`. Thread lists are cached 60 seconds and thread contents 10 minutes per Mailbox, with at most 20 cached pages per Mailbox; the webhook and replies invalidate them.

### UI (Web)

- Sidebar item "Mailboxes" (plain envelope icon) when availability says enabled and the caller is on a roster or can manage.
- **Mailbox list**: the caller's Mailboxes with address and level.
- **Thread list**: full sender address, subject, preview, time, count, sender mark (T3), folded "Automated mail". Paged. Refreshes on window focus.
- **Thread**: emails oldest first. Full `From`, `Reply-To` when different. Plain text; "Show formatted" opens the sandboxed render. Attachments with download, left-out files named. App replies show "Sent by <name>".
- **Reply** (level `reply` only): opened from a specific inbound email; shows "To:" with every recipient; plain text; one `draftId` per draft; a 409 shows the new recipients and asks again.
- **Settings (managers)**: roster (04), create with the cap shown (06), close with a confirm that says mail is deleted (07).
- State is dropped on a Workspace switch, a 403 or a 404.

### Rollout

1. Deploy with `MAILBOX_ALLOWLIST` and `MAILBOX_DOMAIN` unset: nobody has access, nothing registers.
2. Preview and preprod keep `MAILBOX_DOMAIN` unset (Q7).
3. The owner creates an inbox on `cmo.xyz` in the Resend dashboard, agent and forwarding off, and sets the two env vars on production.
4. An operator registers it to a staff Workspace with the first roster member (ticket 02's script).
5. Widen the allowlist person by person. Admin creation (06) comes after 02 and 04 are proven.

Rollback: clear `MAILBOX_ALLOWLIST`. Routing stays on, so Mailbox mail never reaches Cuso's handler.

### Observability

evlog operations `mailbox_inbound`, `mailbox_reply`, `mailbox_register`, `mailbox_provision`, `mailbox_close`, `mailbox_roster`, with the field allowlist of T16. `warn` for limits and provider failures (with the limit name), errors only for bugs. Replies are audited by `sentByUserId`; roster and Mailbox changes log the acting person's id.

### Failure modes

| Failure                            | Behaviour                                                                                                                     |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Resend down or 429                 | Webhook records `unchecked`, 200. Reads serve cache or 429. Replies 429; retry with the same `draftId` is safe.               |
| Redis down                         | Webhook writes nothing, 200 (limits fail closed). Reads skip the cache and answer 429 (the window fails closed). Replies 503. |
| Postgres down                      | 5xx everywhere; the webhook is retried by Resend, as for Cuso.                                                                |
| Flood on one Mailbox               | Over its hourly limit: no rows, 200. Cuso unaffected.                                                                         |
| Mail never checked                 | Still in Resend and shown, marked not checked.                                                                                |
| Crash mid-provisioning / mid-close | `/sync/mailboxes` finishes it with the same idempotency key.                                                                  |
| Reply sent but 200 lost            | Same `draftId` gives the same Resend key and the same email; row upserted.                                                    |
| Workspace deleted                  | Its Mailboxes stop routing and serving at once; ticket 07 deletes their mail.                                                 |

### Implementation Decisions

- A Mailbox module in Core beside `cuso-email`, reusing as they are: the Redis delivery claim and `countOnce`, loop guards, `verifyAlignedDkim`, attachment picking and failure classification. New Resend client functions: get inbox, create inbox, delete inbox, list threads, get thread, and a streaming attachment download. `replyInInboxThread` gains a text-only form. Payloads come from the SDK types and ticket 01's owner check; agents never call the live API.
- One access predicate and one person-session guard used by every route, tested once per threat at that seam.
- The webhook gains a dispatcher by inbox id; Cuso's service is not edited.
- The gate reuses `emailAllowlistSchema` and `isOnEmailAllowlist`.

### Testing Decisions

- Route-boundary tests with the Resend client mocked at its module, as the Cuso inbound tests do, using the signed-event helper.
- Races (grant against exit, exit and rejoin without chat rooms, removal during a reply, provisioning twice, cap under concurrent creates, close against a webhook) are `*.postgres.test.ts`, following `chat-room-organization-exit.test.ts`.
- Credential kinds (session, impersonated session, API key, OAuth/MCP token, Coworker, delegated Coworker, bot turn token) on every read and write route.
- HTML rendering: a component test with hostile fixtures and a `*.browser.test.*` asserting zero network requests.
- Canary strings in failure-path tests prove logs and errors carry no mail content (T16).
- One `verify-sokosumi` journey per UI ticket against a local stack with Resend mocked. No production logins.

### Out of Scope

Everything under Non-goals, plus changes to Cuso's handler, labels or tables, and the Apple app.

### Further Notes

- Resend's thread grouping is undocumented (ADR 0094); Mailboxes depend on it the same way.
- `inbox.email.received` has no guaranteed order; the conditional upsert and the list from Resend make order irrelevant.

### Open questions for the owner

| Q   | Question                                                                                         | Recommendation                                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Address shape: free local parts, or must they start with the Organization slug (`acme-sales@`)?  | Free plus the reserved list while only operators register; require the slug prefix before ticket 06 opens creation beyond staff.                                           |
| Q2  | Gate storage: env or database?                                                                   | Env (`MAILBOX_ALLOWLIST`, verified emails, closed by default). Move to the database only when edits become frequent.                                                       |
| Q3  | Cap per Workspace?                                                                               | 3, counting provisioning and closing Mailboxes.                                                                                                                            |
| Q4  | **Owner only.** Does deleting a Resend inbox delete its mail, and how long is Mailbox mail kept? | Answer from ticket 01's owner check before the first real mail. Proposed rule: kept until the Mailbox closes, no auto-expiry in v1, Redis caches expire within 10 minutes. |
| Q5  | Resend budget share.                                                                             | 3 of 10 as a ceiling for Mailboxes now; a team-wide admission limiter with priority for Cuso before Mailboxes leave the staff beta.                                        |
| Q6  | Malware scanning.                                                                                | None for the staff pilot, with forced downloads, inert active types and safe filenames; scan before any non-staff rollout.                                                 |
| Q7  | **Owner only.** Domain for preview and preprod.                                                  | `MAILBOX_DOMAIN` unset there, Resend mocked; owner checks on an isolated test team or domain.                                                                              |
| Q8  | Do owners and admins read without a roster row?                                                  | No. Roster only, self-grants audited.                                                                                                                                      |
| Q9  | UI label.                                                                                        | "Mailboxes" in navigation, "Mailbox" singular.                                                                                                                             |

## Review resolutions

Reviews on this PR at `5b14a0a711`: Gemini Helium (H1–H11) and Codex Astra (A1–A10). Every finding is fixed in the text above or the tickets unless the resolution says otherwise.

| Finding                  | Resolution                                                                                                                                                                                                                                                                                                                                                                                  | Ticket     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| H1, A8 (webhook)         | The Mailbox handler never answers 5xx for budgets, Resend or Redis; it records `unchecked` or nothing and answers 200. Only Postgres failure answers 503 (T15, Webhook routing).                                                                                                                                                                                                            | 02         |
| H2, A8 (limits)          | Global and per-Mailbox limits run before any Resend call; sender and domain limits after `getReceivedEmail`. The owner check records whether the event carries `from`; if it does, a later change may move the sender limit forward.                                                                                                                                                        | 01, 02     |
| A8 (budget)              | Partly accepted. The 3 req/s window now counts every page and retry, bounds raw downloads and cache size, and is described as a ceiling, not protection for Cuso's API calls. A team-wide limiter is a new feature, left to Q5.                                                                                                                                                             | 02, Q5     |
| H3, A1                   | Ticket 01 splits the `it.each` in `inbound.test.ts`: the missing-secret case stays as is; partial Cuso config with a secret is verified and terminal for Cuso's id. The configured Cuso id is reserved even with `CUSO_EMAIL_FROM` unset. Fixtures: Cuso id, Mailbox id, unknown, outbound, dual-recipient, Cuso plus Mailbox, with zero opposite-handler calls. Route description updated. | 01         |
| A1 (swapped config)      | The owner check confirms Cuso's id matches `cuso@cmo.xyz` in Resend; the operator script refuses Cuso's id and address and requires both Cuso env vars set. A runtime cross-check of env against Resend is not added: the env is set once by the owner, and routing by sender, To or thread is never used.                                                                                  | 01, 02     |
| H4, A9 (HTML)            | `allow-popups allow-popups-to-escape-sandbox`, wrapper CSP first in `srcdoc`, `<style>` and CSS URLs stripped outside DOMPurify, link scheme allowlist, real-browser zero-request test.                                                                                                                                                                                                     | 03         |
| A9 (badge)               | Badge bound to the DKIM result's single raw `From`; full address and `Reply-To` shown; `mismatch` state added; text fallback loads nothing.                                                                                                                                                                                                                                                 | 02         |
| H5, A4                   | Reply bound to the displayed inbound email, recipients recomputed and compared with `expectedRecipients` (409 on change), ambiguous recipients refused, loop-guard mail refused, Resend key `mailbox-reply:{mailboxId}:{userId}:{draftId}` with target and text bound, owner check on `Reply-To`, `CC` and reply-all, text-only reply form.                                                 | 01, 05     |
| H6, A5 (attachments)     | Thread in the route, positive proof chain, streamed with a byte cap, inline images listed as downloads, sanitized filenames, no provider URLs in responses, two-Mailbox tests.                                                                                                                                                                                                              | 03         |
| A5 (dual ids)            | Uniqueness on `(mailboxId, resendEmailId)`, no reparenting, no downgrade of a checked verdict; dual-recipient case in the owner check.                                                                                                                                                                                                                                                      | 01, 02     |
| H7, A7                   | Live means `ACTIVE` and non-null `workspaceId`, checked at write time; conditional transitions; late provisioning success on a closing row queues deletion. Deleting the Resend data needs Q4 and stays in 07, but a deleted Workspace stops routing and access from 02.                                                                                                                    | 02, 06, 07 |
| H8                       | The operator script refuses to run unless `CUSO_EMAIL_INBOX_ID`, `CUSO_EMAIL_FROM` and `MAILBOX_DOMAIN` are set.                                                                                                                                                                                                                                                                            | 02         |
| H9                       | `/sync/mailboxes`, every 5 minutes, production only; 07 is also blocked by the Q4 answer.                                                                                                                                                                                                                                                                                                   | 06, 07     |
| H10, A3                  | `isPersonSession` without `impersonatedBy` on every route; tests per credential kind; no bot turn gets Mailbox content, tools or context, enforced by an import-boundary test; Resend inbox agent and forwarding off.                                                                                                                                                                       | 02         |
| A2                       | Roster table, predicate, explicit first grant, exit cleanup and trigger move to 02; management UI stays in 04. Registration refuses an inbox with threads unless the history is authorized with a recorded reason. Reserved addresses apply from 02.                                                                                                                                        | 02, 04     |
| A6, H10 (trigger)        | Grant locks `Member` and Mailbox rows; `member`-delete trigger; rejoin restores nothing; replies serialized per Mailbox and person with a recheck before dispatch, and the promise reworded to "at most one already handed to Resend"; `no-store` and Web state reset.                                                                                                                      | 02, 04, 05 |
| H11, A10                 | Field allowlist, no raw provider or `mailauth` messages, `reportToSentry: false` for expected provider errors, Sentry body and replay scrubbing, canary tests, ids only in the operator audit, uniform "address unavailable" with failed-attempt limits.                                                                                                                                    | 02, 05, 06 |
| Q7 notes in both reviews | `MAILBOX_DOMAIN` unset on preview and preprod; the script and routes refuse without it.                                                                                                                                                                                                                                                                                                     | 02         |
| A2 (03 before 04)        | No longer possible: the roster predicate ships in 02, so 03 cannot expose mail to admins. 03's removal test runs against the 02 roster.                                                                                                                                                                                                                                                     | 03         |

Not accepted: the A1 runtime cross-check of env against Resend, and the A8 team-wide limiter (reasons above). Both stay visible as Q5 and the owner check.
