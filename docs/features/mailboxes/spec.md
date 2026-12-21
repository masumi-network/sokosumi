# Mailboxes: spec

Status: draft for owner review. No feature code yet. Tickets: [tickets/](./tickets/). Proposed ADR: [ADR 0098](../../adr/0098-mailboxes-are-resend-inboxes-with-a-core-roster.md).

A **Mailbox** is a shared team email address on `cmo.xyz` that a Workspace's admins create in the app. A roster of people reads it, and some of them reply from it. Resend keeps the mail, as it does for Cuso ([ADR 0094](../../adr/0094-cuso-email-threads-live-in-resend-inboxes.md)). Core keeps the address-to-mailbox mapping, the roster and slim per-email rows. Cuso's own inbox and his **Email threads** stay as they are.

## Owner decisions this spec builds on

1. Shared team Mailboxes first. Personal ones come later. Gmail and Outlook through Soko Bot stay separate.
2. Domain `cmo.xyz`, the same Resend team and API key as `cuso@cmo.xyz`. Only people given access use the feature.
3. Workspace admins create addresses in the app. Core calls the Resend Inbox API and stores the mapping in new tables. Resend stays the message store, and Core stores only slim rows.
4. Access per Mailbox is a roster with the level **read** or **read and reply**, copied from chat room membership (`ChatRoomUserMember`). Removing a person revokes at once.
5. The v1 UI is a simple mail view in the app (thread list, thread, reply), not chat messages.
6. No Soko Bot access in v1. Later it is opt-in and read-only. A shared bot never sends from a Mailbox. The guest-turn privacy rules apply: a missing role is a guest.
7. Cuso's single-inbox channel stays untouched. The inbound webhook routes by Resend inbox id: Cuso's id keeps its handler, another known Mailbox id goes to the Mailbox handler, and unknown ids are dropped as today.
8. v1 limits: a fixed number of Mailboxes per Workspace, Cuso's attachment rules (5 files, 10 MiB each), Cuso's sender checks (aligned DKIM, loop guards). Mailbox traffic gets its own share of Resend's 10 requests a second.
9. The name is "Mailbox". "Email thread" stays Cuso's.

## 1. Threats and the allowlist design

Each threat lists what goes wrong and what stops it. The ticket that carries the guard is in brackets.

| #   | Threat                                                                                                                                                                             | Guard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | **Who reads which mail.** A Workspace member who is not on a Mailbox's roster reads its mail.                                                                                      | Every Mailbox read and write runs one access check in Core: the feature gate, a live Organization membership in the Mailbox's Workspace, and a roster row. There is no "admins see everything": an admin who wants to read adds themselves, and the roster shows it. [02 for admins, 04 for the roster]                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| T2  | **Cross-workspace leaks.** A request names a Mailbox, thread, email or attachment of another Workspace, or a cache key mixes two Mailboxes.                                        | Core resolves the Mailbox first and takes its Resend inbox id from its own row, never from the request. Every Resend read is inbox-scoped (`/inboxes/{inbox}/threads/{thread}`), so a thread id from another inbox does not resolve; the owner check in ticket 01 confirms Resend answers 404 for it, and Core answers 404 the same as for a missing thread. An attachment is served only when its email is in that thread. Read caches are keyed by Mailbox id and are read only after the access check passes. [02]                                                                                                                                                                                                                                                |
| T3  | **Spoofed senders.** Mail claims to come from a colleague, a customer or the Mailbox itself.                                                                                       | Each inbound email gets Cuso's aligned DKIM check on the raw MIME (`mailauth`). Mail that fails shows "Sender not verified" on the email and in the thread list. Mail claiming the Mailbox's own address or another `cmo.xyz` address that fails DKIM shows a stronger warning. v1 never acts on mail by itself, so a spoof can only mislead a reader. [02]                                                                                                                                                                                                                                                                                                                                                                                                          |
| T4  | **Mail bombs.** A flood of mail burns the shared Resend budget or fills the view.                                                                                                  | Per-hour inbound budgets per sender, per sender domain and per Mailbox, counted once per email in Redis, as Cuso's are. Over budget, Core records the email without the DKIM read (no Resend calls) and shows it as "not checked". Loop-guard mail (auto-replies, bulk, mailer-daemons, own address) is recorded with its reason and folded away in the list. Resend caps one email at 40 MB. [02]                                                                                                                                                                                                                                                                                                                                                                   |
| T5  | **Address enumeration and look-alike addresses.** Outsiders probe which addresses exist; a Workspace takes `support@`, `billing@` or `cuso@` and phishes as CMO.XYZ.               | Resend's MX accepts every address on `cmo.xyz`, and a Mailbox never sends an automatic reply or bounce, so SMTP reveals nothing. In the app only gated admins create addresses, creation is rate-limited per user, and a reserved list blocks role and brand names (`cuso`, `noreply`, `patrick`, `postmaster`, `abuse`, `admin`, `support`, `billing`, `security`, `hostmaster`, `webmaster`, `dmarc`, `mailer-daemon`, `info`, `hello`, `team`, `cmo`, `sokosumi`). Whether addresses must carry the Organization slug before the gate opens wider is open question Q1. [06]                                                                                                                                                                                       |
| T6  | **Address reuse.** A closed Mailbox's address is created again by another Workspace, which then receives mail meant for the first.                                                 | A closed Mailbox keeps its row as a tombstone, so its address stays taken. v1 never reuses an address. [07]                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| T6a | **Operator registration.** Someone attaches an inbox id to the wrong Workspace, attaches Cuso's inbox, or attaches one inbox to two Workspaces, so mail lands with the wrong team. | Until admin creation (ticket 06), only an operator registers a Mailbox, with a Core script run with production database access; there is no route for it. The script takes a Workspace id and a Resend inbox id, reads the inbox from Resend and takes the address from Resend's answer (never typed), and refuses: an address outside `MAILBOX_DOMAIN`, Cuso's inbox id or address, an inbox id or address already mapped (unique columns), a personal workspace, a Workspace at the cap. It prints the Organization's name and the address and asks for confirmation, and logs the registration. From ticket 04 it also takes the first roster member. Workspace admins cannot attach an inbox id at all, in v1 or later: admin creation makes its own inbox. [02] |
| T7  | **Admin removal races.** A person removed from the roster, or from the Organization, keeps reading or replies once more.                                                           | No grant is cached: every request reads the roster row and the Organization `Member` row. Organization exit deletes the person's Mailbox roster rows in the same transaction as the chat revocation. The one window left is a reply whose access check passed before the removal committed; it is at most one request and is recorded with `sentByUserId`. Attachments go through Core, so no download link outlives access. [04, 05]                                                                                                                                                                                                                                                                                                                                |
| T8  | **Resend webhook replay.** A captured event is posted again, or Resend retries one.                                                                                                | The signature check (`svix-signature` with `svix-timestamp`, whose tolerance rejects old captures) stays. The `svix-id` claim in Redis dedups retries, as for Cuso. `MailboxEmail.resendEmailId` is unique, so a replay that gets past both writes nothing new. A replay can only make Core re-read mail Resend already holds. [02]                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| T9  | **Attachment handling.** Executables, active content, or a stored copy that outlives access.                                                                                       | Cuso's rules: at most 5 files per email, 10 MiB each, types on the user-upload list, active types served as plain text. Files beyond that are named as "not available in the app". Downloads go through a Core route that checks access, then streams from Resend's signed URL with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`. Core stores no copy. Malware scanning is open question Q6. [03]                                                                                                                                                                                                                                                                                                                                         |
| T10 | **HTML mail rendering, XSS and remote images.** Mail HTML runs script in the app, steals the session, or tracks readers with remote images.                                        | The default view is the email's plain text (or text derived from its HTML). "Show formatted" renders HTML sanitized with DOMPurify inside an `<iframe sandbox>` without `allow-scripts` or `allow-same-origin`, through `srcdoc`, under a CSP that allows only inline styles and `data:` images. Remote images, CSS URLs, forms and `<base>` are stripped. Links open in a new tab with `noopener noreferrer`. Loading remote images is not in v1. [03]                                                                                                                                                                                                                                                                                                              |
| T11 | **Reply from the wrong address.** A reply goes out from another Mailbox, Cuso's inbox, or to a recipient the user chose.                                                           | The reply route takes a Mailbox id and thread id. Core checks the thread belongs to that Mailbox (T2), takes the inbox id from the Mailbox row and calls Resend's inbox reply API, which sends from that inbox's address to the thread. v1 has no new threads, no recipient fields, no `From` and no custom headers. The body is plain text. Cuso's inbox id is never in the `Mailbox` table: creating a Mailbox with Cuso's address or inbox id is refused. [05]                                                                                                                                                                                                                                                                                                    |
| T12 | **Access gate bypass.** Someone calls Core directly, through the CLI, MCP, a Coworker key or a bot turn.                                                                           | Core is the gate. Every Mailbox route checks it; Web only hides the entry point. The routes accept only a signed-in human, and refuse Coworker keys, bot tool tokens and other non-human actors. The route group is off the agent surface (no CLI command, no MCP tool) and no Soko Bot tool reads Mailboxes. The webhook is not gated: mail keeps arriving in Resend whatever the gate says. [02]                                                                                                                                                                                                                                                                                                                                                                   |
| T13 | **Retention and deletion.** Mail survives a closed Mailbox, a deleted Workspace or a deleted user.                                                                                 | Closing a Mailbox deletes its roster at once, stops routing, and queues deletion of the Resend inbox. A sync job deletes the inbox in Resend, then the Mailbox's `MailboxEmail` rows, and keeps the tombstone. Deleting a Workspace sets `workspaceId` to null, which closes its Mailboxes the same way. Deleting a user removes their roster rows and sets `sentByUserId` to null. Whether deleting a Resend inbox also deletes its stored mail is open question Q4. [07]                                                                                                                                                                                                                                                                                           |
| T14 | **Domain reputation.** A compromised account sends spam from `cmo.xyz`, which hurts Cuso's and every CMO.XYZ email's delivery.                                                     | v1 only replies inside threads that started with inbound mail, so it cannot write to arbitrary addresses. Replies have caps per user and per Mailbox per hour. Every reply records who sent it. [05]                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| T15 | **Cuso regression.** The new routing breaks or slows Cuso's channel.                                                                                                               | Cuso's inbox id is checked first and goes to his handler unchanged. Mailbox routing is added beside it and has its own Resend budget (below), so a Mailbox flood cannot starve Cuso's calls through Core's own limiter. [01]                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### The access gate

The repository gates features in two ways: a fixed beta Organization slug (the social queue, newsletters) and an email allowlist in Core's env (`CMO_HIRE_ALLOWLIST`, read with `isOnEmailAllowlist`). Mailboxes use the **email allowlist**, because the owner gives access to people, not to an Organization:

- `MAILBOX_ALLOWLIST`: emails or `@domains`, parsed by the same schema as `CMO_HIRE_ALLOWLIST`. Only a **verified** email counts (`requireVerifiedEmail`), since anyone can register an unverified address at a listed domain.
- Closed by default: unset or empty means the feature is off for everyone, so nobody has access after a deploy. Only the owner (or Sumi on the owner's word) edits the list; Workspace admins cannot grant the gate, only the roster behind it.
- Core checks it on every Mailbox route. Web asks Core (`GET /v1/mailboxes/availability`) and hides the sidebar item and pages when the answer is no. A failed availability read hides the feature, as `isNewsletterEnabled` does.
- Taking a person off the list ends their access on their next request. Changing the list is an env change and a redeploy. That is fine for a small staff beta; a database-backed list is open question Q2.

A person reads a Mailbox only when **all three** hold: they pass the gate, they are a `Member` of the Mailbox Workspace's Organization, and they have a roster row. A person manages a Mailbox (create, roster, close) when they pass the gate and are an owner or admin of that Organization (`isOrganizationOwnerOrAdmin`). Personal workspaces have no Mailboxes.

## 2. Spec

### Problem Statement

A team that works in Sokosumi has no shared address of its own. Mail to "sales@" or "press@" lands in someone's personal inbox, the rest of the team does not see it, and answers go out from personal accounts. Cuso has an inbox on `cmo.xyz`, but it belongs to Cuso and turns mail into chat for him, which is not a team inbox.

### Solution

A Workspace admin creates a Mailbox such as `acme-sales@cmo.xyz` in the app and names the people who may read it, and which of them may reply. Mail to the address appears in a simple mail view: a list of threads, a thread, and a reply box for those allowed to reply. Replies go out from the Mailbox's address in the same thread. Removing a person ends their access immediately. The feature is visible only to people the owner gave access to.

### Goals

- One or more shared addresses per Workspace on `cmo.xyz`, managed by its admins.
- Per-Mailbox roster with two levels, revoked at once.
- Read threads and reply in them in the app.
- No change to Cuso's email channel.
- Mailbox traffic cannot starve the rest of Sokosumi's Resend use.

### Non-goals (v1)

- Personal Mailboxes, and connecting Gmail or Outlook (Soko Bot keeps those).
- Starting new threads, editing recipients, CC/BCC, forwarding, HTML or rich-text replies, attachments on replies, drafts, signatures.
- Any Soko Bot or Cuso access to Mailboxes: no tools, no context, no CLI or MCP.
- Custom domains, per-Workspace subdomains, address renames.
- Notifications (push, email digests, unread badges beyond the list), search, labels or folders in the UI, assignment of threads to people.
- Loading remote images, malware scanning.
- Moving mail from or to another provider.

### User Stories

1. As a Workspace admin with access, I want to create a Mailbox with an address and a display name, so that my team has a shared address.
2. As a Workspace admin, I want the app to tell me when an address is taken or reserved, so that I can pick another.
3. As a Workspace admin, I want to see how many Mailboxes my Workspace may still create, so that I am not surprised by the cap.
4. As a Workspace admin, I want to add a member of my Workspace to a Mailbox with read or read-and-reply access, so that the right people see the mail.
5. As a Workspace admin, I want to change a person's level, so that I can let them reply or stop them replying.
6. As a Workspace admin, I want to remove a person from a Mailbox and know they lose access at once, so that a leaver or a mistake does not leak mail.
7. As a Workspace admin, I want to close a Mailbox, so that its address stops receiving mail into the app and its mail is deleted.
8. As a Workspace admin, I want to see who replied from a Mailbox, so that I can answer for what went out.
9. As a roster member, I want a list of my Workspace's Mailboxes I may read, so that I can open one.
10. As a roster member, I want the thread list sorted by the latest email, with sender, subject and a short preview, so that I can triage.
11. As a roster member, I want to open a thread and read every email in it, oldest first, including our replies, so that I have the whole conversation.
12. As a roster member, I want a clear mark on mail whose sender is not verified, so that I do not trust a spoofed colleague.
13. As a roster member, I want auto-replies and bulk mail folded away, so that real mail stands out.
14. As a roster member, I want to read mail as plain text by default and open a formatted view on request, so that I can read newsletters and signatures without risk.
15. As a roster member, I want to download attachments the app allows, and see the names of those it does not, so that I know what was sent.
16. As a roster member with read-and-reply, I want to reply in a thread in plain text, so that the sender gets an answer from the team address.
17. As a roster member with read-and-reply, I want a reply I send twice by accident to go out once, so that the customer does not get duplicates.
18. As a roster member with read access only, I want no reply box, so that I cannot send by mistake.
19. As a roster member, I want the view to refresh when I come back to the tab, so that I see new mail without reloading.
20. As a person without access, I want no Mailbox entry anywhere, so that the beta does not confuse me.
21. As a person who left the Organization, I want my access to end with my membership, so that the Workspace stays safe.
22. As the owner, I want to give and take access by editing one list, so that I control the beta.
23. As the owner, I want Cuso's email to keep working exactly as before, so that the beta cannot break him.
24. As ops, I want each inbound email's outcome in structured logs without its content, so that I can debug without reading mail.
25. As ops, I want to see when Mailbox traffic hits its Resend budget, so that I can raise it or find the flood.
26. As a sender outside Sokosumi, I want my mail to a Mailbox address accepted without bounces or auto-replies, so that writing to it behaves like a normal address.

### Data model

Three tables in the shared schema (not Network models; added under `shared` in `network-tables.json`). Core keeps no subject, body, address of an outside sender or file.

**`Mailbox`** (`mailbox`): one row per address, kept as a tombstone after closing.

| Column                  | What it holds                                                         |
| ----------------------- | --------------------------------------------------------------------- |
| `id`                    | Core's id.                                                            |
| `workspaceId`           | The Organization workspace. `ON DELETE SET NULL`; null means closed.  |
| `address`               | Lower-case full address, unique. Stays taken after closing.           |
| `displayName`           | Shown as the sender name, set once on the Resend inbox (`from_name`). |
| `resendInboxId`         | Unique. Null while provisioning.                                      |
| `state`                 | `PROVISIONING`, `ACTIVE`, `CLOSING`, `CLOSED` (SQL CHECK).            |
| `createdByUserId`       | The admin who created it. `ON DELETE SET NULL`.                       |
| `createdAt`, `closedAt` | Times. `closedAt` set when closing starts.                            |

Indexes: unique `address`, unique `resendInboxId`, `(workspaceId, state)`.

**`MailboxMember`** (`mailbox_member`): the roster, shaped like `ChatRoomUserMember`.

| Column          | What it holds                                                    |
| --------------- | ---------------------------------------------------------------- |
| `id`            | Core's id.                                                       |
| `mailboxId`     | `ON DELETE CASCADE`.                                             |
| `userId`        | `ON DELETE CASCADE`.                                             |
| `access`        | `read` or `reply` (SQL CHECK, like `ChatRoomUserMember.access`). |
| `addedByUserId` | `ON DELETE SET NULL`.                                            |
| `createdAt`     | Time.                                                            |

Unique `(mailboxId, userId)`, index `userId`.

**`MailboxEmail`** (`mailbox_email`): one slim row per email Core has seen in a Mailbox, inbound or sent from the app. It holds the per-email verdicts Resend cannot and records who replied.

| Column           | What it holds                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------- |
| `id`             | Core's id.                                                                                            |
| `mailboxId`      | `ON DELETE CASCADE`.                                                                                  |
| `resendEmailId`  | Unique.                                                                                               |
| `resendThreadId` | Indexed with `mailboxId`.                                                                             |
| `direction`      | `inbound` or `outbound`.                                                                              |
| `senderCheck`    | Inbound: `verified`, `unverified` (DKIM failed or missing) or `unchecked` (over budget, raw missing). |
| `guard`          | Inbound loop-guard reason, or null: `auto_reply`, `bulk`, `automated_sender`, `own_address`.          |
| `sentByUserId`   | Outbound: who replied. `ON DELETE SET NULL`.                                                          |
| `receivedAt`     | Time of the email.                                                                                    |

Cuso's `cuso_email_thread` is not touched.

### API

All routes under `/v1/mailboxes`, scoped to the active Workspace like other Workspace routes, human actors only, behind the gate. Request and response shapes go in Core's OpenAPI and the generated client; Web calls them through services and actions.

| Operation                                                         | Who                   | Notes                                                                                                                                                                  |
| ----------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /mailboxes/availability`                                     | anyone signed in      | `{ enabled, canManage }`. No other data.                                                                                                                               |
| `GET /mailboxes`                                                  | gate + member         | Mailboxes the caller is on, with their level. Admins also get the rest of the Workspace's, without read access, plus the cap and the count used.                       |
| `POST /mailboxes`                                                 | gate + admin          | `{ localPart, displayName }`. Checks the reserved list, the cap and the creation rate. Provisions the Resend inbox (below). The creator joins the roster with `reply`. |
| `DELETE /mailboxes/{id}`                                          | gate + admin          | Closes it (T13).                                                                                                                                                       |
| `GET /mailboxes/{id}/members`                                     | gate + admin          | The roster.                                                                                                                                                            |
| `PUT /mailboxes/{id}/members/{userId}`                            | gate + admin          | `{ access }`. The user must be a `Member` of the Organization. Idempotent.                                                                                             |
| `DELETE /mailboxes/{id}/members/{userId}`                         | gate + admin          | Immediate.                                                                                                                                                             |
| `GET /mailboxes/{id}/threads?cursor=`                             | gate + roster         | One Resend thread-list call per page, cached (below), joined with `MailboxEmail` verdicts. Loop-guard-only threads are flagged for folding.                            |
| `GET /mailboxes/{id}/threads/{threadId}`                          | gate + roster         | The thread's emails from Resend, oldest first, with verdicts, text, sanitized-HTML availability, attachments and, for replies, the sender's name.                      |
| `POST /mailboxes/{id}/threads/{threadId}/reply`                   | gate + roster `reply` | `{ text }` with an `Idempotency-Key` header. Plain text, length-capped. Replies to the latest inbound email of the thread.                                             |
| `GET /mailboxes/{id}/emails/{emailId}/attachments/{attachmentId}` | gate + roster         | Streams the file (T9).                                                                                                                                                 |

Agent surface: the `mailboxes` group goes in its own manifest with `excluded: "Owner decision: no agent access to Mailboxes in v1 (no Soko Bot, CLI or MCP)."` The webhook route keeps its row.

Latency: the warm p95 target of 300 ms holds for availability, Mailboxes and members (database only). Thread list and thread reads call Resend on a cache miss. Their warm path is a Redis hit (T2 keys); a miss is bounded by Resend's answer and the Mailbox budget, which the PR evidence must measure.

### Webhook routing

The route stays `/v1/webhooks/resend/inbound` with its signing secret and the `inbox.email.received` event. Today it answers `received: false` when any Cuso setting is unset; the secret check moves ahead of that, so Mailboxes work while Cuso email is off.

1. Verify the signature (401 on failure).
2. Ignore other event types and outbound emails (200).
3. Route by `inbox_id`:
   - equal to `CUSO_EMAIL_INBOX_ID` and Cuso email on: Cuso's handler, unchanged;
   - a `Mailbox` with that `resendInboxId` in state `ACTIVE`: the Mailbox handler;
   - a `Mailbox` in `CLOSING` or `CLOSED`: 200, logged as `closed`;
   - anything else: 200 and dropped, as today.
     The inbox-id lookup is cached in Redis for a minute and invalidated when a Mailbox is created or closed.
4. Dedup on `svix-id` with the same claim, finish and release as Cuso.

**The Mailbox handler** (one email, no queue, Resend's retries as in ADR 0094):

1. Count the email against the inbound budgets (T4). Over budget: write the `MailboxEmail` row as `unchecked`, done.
2. Read the received email and its raw MIME (2 Resend calls from the Mailbox budget). Run the loop guards and aligned DKIM.
3. Upsert the `MailboxEmail` row by `resendEmailId`.
4. Invalidate the Mailbox's thread-list cache and that thread's cache.
5. Answer 200.

No label, no reply, no chat post. Temporary failures (Resend 429 or 5xx, Redis, Postgres, Mailbox budget exhausted) answer 503 and log a `warn`; the last attempt (event older than 24 hours) records `unchecked` and answers 200. Everything else answers 200, as ADR 0094 sets out.

### Provisioning a Mailbox

1. In one transaction under a lock on the Workspace: check the cap (count of Mailboxes not `CLOSED`), the reserved list and that the address is free; insert the row as `PROVISIONING`; add the creator to the roster.
2. Call Resend to create the inbox with `from_name`, idempotency key derived from the row id.
3. Store `resendInboxId`, set `ACTIVE`, invalidate the routing cache.

A crash after step 1 leaves a `PROVISIONING` row. The admin's retry, or the sync job, repeats step 2 with the same key and finishes. A Resend refusal (address taken in the team, invalid) deletes the row and reports the reason.

The cap is a constant: `MAILBOXES_PER_WORKSPACE = 3` (Q3).

### Resend budget

Resend allows 10 requests a second for the whole team, shared with all Sokosumi mail. Mailbox traffic gets its own budget in Core:

- A Redis sliding window `resend-budget:mailbox` allows **3 requests a second** across all Core instances. Every Resend call made for Mailboxes takes from it: webhook reads, thread reads, attachment downloads, replies, inbox creation and deletion.
- Cuso, newsletters and transactional mail do not take from it and keep their current behaviour, so Mailboxes can never use more than 3 of the 10.
- When the window is full: the webhook answers 503 (Resend retries), a thread read serves the cached copy if any, else 429 with `Retry-After`, a reply answers 429 and the client retries with the same idempotency key.
- Caches cut the calls: thread lists are cached 60 seconds and thread contents 10 minutes per Mailbox, both invalidated by the webhook and by a reply.
- A 429 from Resend is treated as the window being full.

This protects Cuso from Mailboxes. It does not protect Mailboxes from a newsletter burst; a team-wide limiter is open question Q5.

### UI (Web)

- A sidebar item "Mailboxes" when availability says enabled and the caller is on at least one roster or can manage. Plain icon (envelope).
- **Mailbox list**: the caller's Mailboxes with address and level.
- **Thread list**: sender name and address, subject, preview, time, count, a "Sender not verified" mark, and a folded "Automated mail" group. Paged. Refreshes on window focus (polled read, no realtime in v1).
- **Thread**: emails oldest first. Plain text by default; "Show formatted" opens the sandboxed render (T10). Attachments listed with download, and named when left out. Replies sent from the app show "Sent by <name>".
- **Reply box** under the thread for `reply` level only: plain text, send, sending state, idempotency key per draft.
- **Settings (admins)**: create a Mailbox (local part, fixed `@cmo.xyz`, display name, cap shown), roster (add a Workspace member, level, remove), close with a confirm that says mail will be deleted.
- Empty and error states: no access, no Mailboxes yet, Resend busy (try again).

### Rollout

1. Deploy with `MAILBOX_ALLOWLIST` unset: nobody has access. The owner then sets it to staff only, and `MAILBOX_DOMAIN=cmo.xyz` on production.
2. Preview and preprod deployments use the same Resend team. They must not create inboxes on `cmo.xyz`: there `MAILBOX_DOMAIN` is unset or points at a test domain (Q7).
3. First Mailbox: the owner creates the inbox in the Resend dashboard on `cmo.xyz`, and an operator registers it to a staff Workspace with ticket 02's script. Admin creation through the Resend Inbox API comes only in ticket 06, after receiving (02) and the roster (04) are proven.
4. Widen the allowlist person by person.

Rollback: clear `MAILBOX_ALLOWLIST` (hides everything; mail keeps landing in Resend). Routing stays on, so no Mailbox mail reaches Cuso's handler.

### Observability

- evlog operations `mailbox_inbound`, `mailbox_reply`, `mailbox_provision`, `mailbox_close`. Fields: Mailbox id, Resend inbox, thread and email ids, outcome, sender domain. Never subject, body or full outside addresses.
- `warn` for temporary failures and budget exhaustion (with the budget name); errors only for bugs and give-ups, as ADR 0094.
- Audit: replies by `sentByUserId`; roster and Mailbox changes as structured logs with the acting admin.

### Failure modes

| Failure                               | Behaviour                                                                                                            |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Resend down or 429                    | Webhook 503 and retry; reads serve cache or 429; replies 429, retry safe.                                            |
| Redis down                            | Webhook 503 (cannot dedup or count); reads skip the cache but the budget fails closed, so they answer 429.           |
| Postgres down                         | 5xx everywhere; webhook retried.                                                                                     |
| Mail arrives for 28 hours of failures | Still in Resend. The view lists threads from Resend, so it still shows; an email without a row shows as not checked. |
| Crash mid-provisioning                | `PROVISIONING` row finished by retry or sync with the same idempotency key.                                          |
| Crash mid-close                       | `CLOSING` row finished by the sync job.                                                                              |
| Reply sent but the 200 lost           | Same idempotency key returns the same email; `MailboxEmail` upsert by `resendEmailId`.                               |
| Event for a closed Mailbox            | 200, logged `closed`.                                                                                                |
| Gate env missing                      | Feature off; webhook still routes and records.                                                                       |

### Implementation Decisions

- New Core module for Mailboxes beside `cuso-email`, reusing its pieces as they are: the Redis delivery claim and `countOnce`, loop guards, aligned DKIM, attachment picking, failure classification, and the Resend client functions. New Resend client functions: create inbox, delete inbox, list threads, get thread. Their payloads come from the SDK types and the owner check in ticket 01; agents do not call the live API.
- The webhook route gains a dispatcher by inbox id. Cuso's handler is not edited.
- The access check is one Core helper used by every route, so T1, T2, T7 and T12 are tested once at that seam.
- Organization exit deletes Mailbox roster rows next to the chat revocation.
- The gate reuses `emailAllowlistSchema` and `isOnEmailAllowlist`.
- Web renders mail HTML with DOMPurify (already a Web dependency) in a sandboxed iframe.

### Testing Decisions

- Test behaviour at Core's route boundary with the Resend client mocked at its module, as `cuso-email-inbound.service.test.ts` and the inbound route tests do. Use the existing signed-event helper for webhook tests.
- Races (removal during reply, provisioning twice, cap under concurrent creates, organization exit) are `*.postgres.test.ts`, following `chat-room-organization-exit.test.ts` and `chat-room-guest-membership`.
- The gate: prior art `newsletter-access.server.test.ts` (Web) and the allowlist tests in `env.test.ts`.
- The HTML renderer gets a component test with hostile fixtures (script, event handlers, `javascript:` links, remote images, CSS URLs, forms, `<base>`).
- One browser journey per UI ticket through `verify-sokosumi`, against a local stack with Resend mocked. No production logins.
- Cuso's inbound tests must pass unchanged in ticket 01.

### Open questions for the owner

- **Q1. Address shape.** Free local parts with a reserved list (this spec), or must they start with the Organization slug (`acme-sales@`) to stop look-alikes once the beta widens?
- **Q2. Gate storage.** Env allowlist (this spec, a redeploy per change) or a database list the owner edits in the admin UI?
- **Q3. Cap.** 3 Mailboxes per Workspace?
- **Q4. Deletion.** Does deleting a Resend inbox delete its stored mail? If not, closing must delete threads one by one. Also: how long does Resend keep inbox mail, and must Core delete older mail (retention period)?
- **Q5. Budget.** Is 3 of the 10 requests a second right? Should all Resend calls get one team-wide limiter later?
- **Q6. Malware.** Is no scanning acceptable for the staff beta?
- **Q7. Non-production.** Which domain, if any, do preview and preprod use, given they share the Resend team?
- **Q8. Admins and reading.** Admins manage but read only if on the roster (this spec). Or should owners always read?
- **Q9. Name.** "Mailbox" is used here as decided; confirm the UI label.

### Out of Scope

Everything under Non-goals, plus: changes to Cuso's handler, labels or tables; Apple app support; moving Cuso to a Mailbox.

### Further Notes

- Resend's thread grouping is undocumented (ADR 0094); Mailboxes depend on it the same way.
- `inbox.email.received` has no guaranteed order; the `MailboxEmail` upsert and the list from Resend make order irrelevant.
