# Mailboxes: spec

Status: live. A **Mailbox** is a shared team email address on `cmo.xyz` that belongs to an Organization workspace. Its people read it, and some reply from it or write new emails. Resend keeps the mail, as for Cuso ([ADR 0094](../../adr/0094-cuso-email-threads-live-in-resend-inboxes.md)); Core keeps the address-to-inbox mapping, the roster, slim per-email rows, read state, who each thread is assigned to and whether it is done, the team's internal notes, and who writes which saved draft. Cuso's inbox and his **Email threads** are separate. Decisions: [ADR 0098](../../adr/0098-mailboxes-are-resend-inboxes-with-a-core-roster.md). Migration recovery: [migration.md](./migration.md).

## Owner decisions

1. Shared team Mailboxes first; personal ones later. Gmail and Outlook through Soko Bot stay separate.
2. Domain `cmo.xyz`, same Resend team and API key as `cuso@cmo.xyz`. There is no email allowlist: access is the roster or a Mailbox shared with everyone. Unset `MAILBOX_DOMAIN` turns the feature off.
3. Resend is the message store. Core stores no subject, body, outside address or file of an email. Internal notes are the one text Core keeps (decision 15).
4. Access is a per-Mailbox roster with **read** or **read and reply**, or sharing with every verified Organization member.
5. A simple mail view, not chat messages.
6. No Soko Bot access in v1. Later it is opt-in and read-only, a shared bot never sends from a Mailbox, and a turn without a role is a guest.
7. One inbound webhook, routed by inbox id. Cuso's channel is untouched.
8. Core never adopts an existing inbox by address.
9. No view marks a sender as verified; the thread list only carries a caution.
10. A disconnected inbox may be connected again, to any Workspace. A closed address is never reused.
11. The name is "Mailbox". "Email thread" stays Cuso's.

12. People who may reply may also write to anyone, without a consent step (2026-12-23).
13. A forward sends all original files, unscanned, and the form names each one. It is refused when a file is of a type the page does not offer for download (2026-12-24).
14. A thread can be assigned to one person who may reply, and marked done. The inbox hides done threads. Done clears the unread badge for everyone until new mail arrives. Replying changes neither (2026-12-24).
15. People who may reply can write internal notes on a thread. Everyone who may read the Mailbox reads them. An author deletes their own; nobody edits one (2026-12-24).
16. Search covers the emails of one Mailbox, sent ones too, but no internal notes. It runs on Enter, has no filters and does not lead to the matched email. The words may stand in the page address, but reach neither Sentry nor analytics. The host's request logs can hold them; that is accepted (2026-12-25).
17. People who may reply can move a thread to the archive, spam or trash, and back. Outside the inbox a thread leaves Open and stops counting as unread. Received mail brings it back from archive and trash, not from spam. Resend deletes a trashed thread for good after 30 days; there is no "delete forever". Readers never see a thread that holds only sent mail (2026-12-25).
18. Replies and new emails are saved as drafts in Resend while someone writes them. An email has one reply draft and a draft has one writer; anyone who may reply can take it over or discard it, and readers see reply drafts. A draft stays until it is sent or discarded. Forwards are not saved (2026-12-25).

Unread state has its own decisions under [Unread](#unread).

## Who can do what

| Who                                                                                 | Can                                                                                                                     |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Platform admin (`/admin/mailboxes`; own session, not impersonating, verified email) | Create, connect, disconnect and close Mailboxes                                                                         |
| Operator (`apps/core/scripts/mailbox-register.mts`)                                 | Connect an inbox; release an unfinished create                                                                          |
| Organization owner or admin                                                         | Change the roster and sharing. Not read, unless on the roster or the Mailbox is shared                                  |
| Roster member, or any verified member of a shared Mailbox                           | Read; with **read and reply** (sharing gives it) reply, save drafts, assign, mark done, reopen and write internal notes |

A person **reads** only when all hold: their own browser session (no impersonation), `MAILBOX_DOMAIN`, a verified email, the Mailbox is live (`ACTIVE`, Workspace not deleted) and in their active Workspace, a `Member` row in its Organization, and a roster row or `sharedWithEveryone`. Nothing is cached. Personal workspaces have no Mailboxes.

Only verified members go on a roster. Managing never grants reading, but a manager may add themselves. The roster is kept while sharing is on and applies again when it is off.

## 1. Threats and the access design

| #   | Threat                                                              | Guard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Someone without access reads mail, or an admin reads it implicitly. | One guard for every Mailbox route (above). Admins get no implicit read. Creating or connecting names the first roster member.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| T2  | Cross-Workspace or cross-Mailbox leak through ids or caches.        | The Mailbox is found by id and active Workspace; its inbox id comes from its row. A thread id is shared by every inbox a message reached, so a thread is always (inbox, thread). Email and attachment ids must come from that inbox's thread read; visible `To`/`Cc` never count. Anything else is a 404. Cache keys carry the Mailbox id. Access and inbox are checked again after waiting on Resend. No Resend URL or inbox id in responses.                                                                                                                                                    |
| T3  | Spoofed sender, display name or `Reply-To`.                         | Aligned DKIM (`verifyAlignedDkim`) on the raw MIME. Full address shown, `Reply-To` when different. No per-email mark; a thread-wide caution when a recorded inbound email is `mismatch` or `unverified`.                                                                                                                                                                                                                                                                                                                                                                                          |
| T4  | Mail bomb.                                                          | Hourly caps per email before any Resend call: 2,000 global, 300 per Mailbox; over them, the row is `unchecked`, and only in a thread Core already has an email or thread row for: a flood of new threads writes nothing, though a thread the mail finds in the trash is still brought back. Best-effort sender limits per Mailbox: 30 per address, 150 per domain, 30 for an unparseable `From`; over them, the row is `unchecked`. Sender limits never drop mail.                                                                                                                                |
| T5  | Address probing and look-alikes.                                    | A Mailbox never auto-replies or bounces. Reserved names (compared without separators) need a stated reason; Cuso's address and inbox are always refused. Only platform admins and the operator create or connect.                                                                                                                                                                                                                                                                                                                                                                                 |
| T6  | A closed address is taken by another team.                          | A closed Mailbox keeps its row and address. A disconnect frees both on purpose (owner decision).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| T6a | An inbox lands with the wrong team, or shows its earlier mail.      | Connect needs a check, then a confirm bound to it for ten minutes. Refused: address outside `MAILBOX_DOMAIN` or not plain ASCII, already mapped, personal workspace, cap reached, forwarding on (`receiving_address` not `null`), agent settings, unverified first member. Mail in any folder needs a recorded reason.                                                                                                                                                                                                                                                                            |
| T7  | A removed person keeps access, or gets it back on rejoining.        | Every request reads roster, sharing and membership. Organization exit and a trigger on `Member` delete remove roster rows. Grants and replies lock the rows they depend on.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| T8  | Webhook replay or shared ids.                                       | Signature, `svix-id` claim, unique `(mailboxId, resendEmailId)`; a checked verdict is never downgraded.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| T9  | Hostile attachments.                                                | At most 5 per email, 10 MiB each, allowed types, type taken from the file name. Sanitized names, `.txt` and `text/plain` for active types, `attachment`, `nosniff`, streamed, never stored. A forward sends every file of the email unscanned (owner decision), names each one first, and is refused when a type is not allowed. Files a person adds to a reply or new email: at most 5, 4 MB together, none empty, allowed types without `.js` (Resend refuses it), unscanned, passed on in the send request and never stored.                                                                   |
| T10 | Script or tracking in HTML mail.                                    | Plain text by default. "Show formatted" cleans with DOMPurify plus CSS rules in the browser and renders in a sandboxed iframe without scripts, with a `default-src 'none'` CSP. Real-browser tests assert no network requests.                                                                                                                                                                                                                                                                                                                                                                    |
| T11 | A reply reaches someone the sender did not see.                     | One target from the raw headers: one `Reply-To` address, else one `From` address; anything ambiguous, loop-guard mail or a recipient on the Mailbox's domain is refused. The person sees it first; a changed target answers 409. Reply-all names only who the raw `To` and `Cc` headers name, never an address Resend lists only because it delivered there. Those and added people go out only as `Cc` and `Bcc` addresses the form shows; an unsafe one is named as left off or refused, never dropped silently. A forward goes only to the addresses typed, checked like those of a new email. |
| T12 | Another credential gets in.                                         | API keys, OAuth and MCP tokens, Coworkers, bot turns and impersonation are refused. The group is off the agent surface; an import-boundary test keeps it out of Soko Bot code.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| T13 | Mail survives closing or deletion.                                  | Close deletes the inbox, the email, read and thread rows, and the cached threads; cached reply targets expire on their own within 10 minutes. Resend keeps received mail for a period it does not document, and the close confirm says so. A deleted Workspace ends access at once. Routing can treat its Mailbox as live for up to a minute, but the write rechecks the row and records nothing. Its Mailboxes wait for an admin to close or disconnect.                                                                                                                                         |
| T14 | Spam from `cmo.xyz`.                                                | Replies only answer inbound mail; 30 per person and 60 per Mailbox an hour. New emails may go to anyone (owner decision): 10 an hour and 20 a day per person, 30 a day per Mailbox, 100 a day in total, counted per recipient and with people added to a reply, at most 10 recipients per email, forwards included, the switch `MAILBOX_COMPOSE_ENABLED`, and a pause after spam reports or failed addresses. Every email records who sent it.                                                                                                                                                    |
| T15 | Cuso breaks, or a flood disables the shared webhook.                | Cuso's inbox id is matched first. The Mailbox handler answers 5xx only when Postgres fails, while a send holds the Mailbox for over 5 seconds, while a renamed inbox cannot be read from Resend, for two minutes on a delivery event whose email Core may not have saved yet, while an earlier attempt of the same delivery still runs, or when Resend could not say whether the thread of a received email is in the trash, or bring it out of there.                                                                                                                                            |
| T16 | Mail content in logs or error reports.                              | Ids, outcomes, limit names, statuses and error classes only. No Sentry bodies; session replay blocks Mailbox pages. Internal notes and search words follow the same rule: Mailbox addresses go to Sentry, Vercel's analytics and Google without their query, and session replay stops at the first search until the next full page load.                                                                                                                                                                                                                                                          |

## 2. How it works

### Data

Nine shared-schema tables, described in `packages/database/prisma/mailbox.prisma`: `mailbox`, `mailbox_member`, `mailbox_email` (one row per email Core checked or sent; an unsent reply's draft state too; `kind` is `forward` for a forward sent from the app), `mailbox_email_recipient` (per email and recipient, whether it was delivered or failed), `mailbox_thread_read_state` (per person), `mailbox_thread` (assignee and done, the same for everyone), `mailbox_thread_note` (internal notes), `mailbox_saved_draft` (which draft in Resend, its email, writer and revision; no content) and `mailbox_new_mail_subscription` (who switched new-mail alerts on). A Workspace has at most 3 Mailboxes that are not `CLOSED` (Q3).

### API

`/v1/mailboxes`: availability, list, threads (`view=open|mine|done` or `folder=inbox|sent|archive|spam|trash`), thread, assign, mark done or move (`PATCH …/threads/{threadId}`), who can be assigned (`assignees`), internal notes (`POST …/threads/{threadId}/notes`, `DELETE …/notes/{noteId}`; the thread lists them), mark read, mark unread, an email's formatted HTML, attachment download, reply target, reply, forward (`…/emails/{emailId}/forward`), new email (`emails`), saved drafts (`GET …/drafts`; `GET`, `PUT` and `DELETE …/drafts/{draftId}`, `POST …/drafts/{draftId}/take-over`), roster (`members`), the caller's new-mail alerts (`PUT …/notifications` with `{ newMailAlerts }`) and `PATCH { sharedWithEveryone }`. `/v1/admin/mailboxes`: list, free inboxes, check, connect, create, disconnect, close. Reply, new email and saving a draft take JSON, or `multipart/form-data` with the JSON in `message` and up to 5 `files`. All `no-store`, off the CLI and MCP.

### Webhook routing

`/v1/webhooks/resend/inbound`, after the signature check, by `inbox_id`: Cuso's configured id goes to Cuso's path even while his email is off; a live Mailbox to the Mailbox handler; a Mailbox that is not live is logged `closed` and nothing is recorded; anything else is dropped. Both answer 200 `received: true`. The inbox-id lookup is cached for a minute and the write re-reads the row.

The handler applies the caps and limits of T4, reads the email, downloads the raw MIME (two at once per instance), runs loop guards and DKIM, and upserts the row. A full Resend window or a Resend failure records `unchecked`. With Redis down every email is recorded `unchecked`, without a Resend call. The mail still shows, read from Resend.

`email.bounced`, `email.complained`, `email.suppressed` and `email.failed` come to the same route for every email of the Resend account. Core finds the live Mailbox by `from` and its sent email by id, keeps the gravest problem of each recipient the event names in `mailbox_email_recipient`, with a keyed hash instead of the address, and drops everything else. The thread names the addresses that failed by hashing the ones Resend lists; one Resend does not list fails unnamed. Problems from before that table stay on the email's row and still count.

`email.delivered` takes the same path and sets `deliveredAt` of each recipient it names. Only an email sent from the app gets it: its row is saved under the lock a failure event waits on. One sent in Resend is known only once its sent event arrives, and a failure that came before may have been given up on, so it never says Delivered. A thread says **Delivered** only once every listed recipient has it and while no problem is recorded for the email, so a failure wins in either order. It means the recipients' mail servers accepted the email, never that someone read it; opens are not tracked.

`inbox.email.sent` comes for every email that leaves an inbox, sent in Resend or by the app, and names no person. Core records it for the live Mailbox of that inbox and clears the cached lists and thread, so it shows on the next load and its bounces and spam reports count toward the pause. It takes no cap and no Resend call. The event and the app's own save come in either order: the save adds the person, the event adds the real thread of a new email.

`inbox.thread.folder.updated` comes when a thread moved, through the API or in Resend. Core notes the folder of a live Mailbox's thread, unless it knows of something later; Cuso's inbox and unknown ones are ignored.

`inbox.draft.created`, `inbox.draft.updated`, `inbox.draft.sent` and `inbox.draft.deleted` are optional: drafts work the same without them, only later (see Saved drafts). Core ignores them while `MAILBOX_COMPOSE_ENABLED` is off, for Cuso's inbox and for unknown ones. Created and updated are ignored too when their `source` is `api`, as that is Core itself, or missing. An update made in Resend raises the draft's revision and removes its writer, unless Core knows of a later change. A draft without a row gets one only after Resend says it is still unsent. Sent and deleted drop the row. So order and repeats do not matter.

`inbox.deleted` comes when an inbox is deleted. For a live Mailbox Core clears its cached mail and logs a warning for the admins; the inbox of a close, Cuso's and unknown ones are ignored. The Mailbox is never closed by itself, since a close retires the address for good: an admin disconnects it to use the address again with a new inbox, or closes it. Without the event nobody is warned, but the page still finds out from Resend's 404 once the cached list is gone.

`inbox.updated` comes when an inbox's settings change. Core takes only the inbox id from it, reads the inbox from Resend with a 10-second limit and no lock, and saves the name only while the Mailbox still has the name it had before the read; otherwise it answers 503 and Resend's retry reads both again. So neither a late event nor two at once bring an older name back, and no send waits for Resend's answer. A live Mailbox gets the name as connecting does: `from_name`, else `name`. It shows on the next load. While the inbox has a `receiving_address`, Core also warns the admins that it forwards its mail, which connecting refuses (T6a); it changes nothing in Resend. A failed read, or a full Resend window, answers 503 so Resend sends the event again; an inbox Resend no longer has is left to `inbox.deleted`. Cuso's inbox, unknown ones and Mailboxes that are not live are ignored without asking Resend. A name PostgreSQL cannot store counts as none, and without any the old name stays.

### Provisioning

- **Connect** takes an inbox that exists in Resend (T6a).
- **Create**: a `PROVISIONING` row claims the address, then Core asks Resend once. An address Resend already has is refused; connect it instead. A lost answer, or a new inbox that fails the checks, leaves the claim: nobody can read it, and an operator releases it with `mailbox-register.mts --reconcile <mailboxId> --reason "<why>"`, then connects the inbox if there is one. Core never deletes an inbox here.
- **Disconnect** ends access at once, deletes the roster, read state, assignees, done marks, internal notes and the rows of saved drafts, and frees address and inbox. Core keeps the email rows and the closed Mailbox row as the audit record; cached content ages out within 10 minutes. Resend keeps both inbox and mail.
- **Close** is final: access ends, then the Resend inbox, the email, read, thread, note and draft rows and the cached threads are deleted. Cached reply targets expire on their own within 10 minutes. If a step fails the Mailbox stays `CLOSING`, unreadable, until an admin closes it again.

`/sync/mailboxes` (every 5 minutes) only warns about unfinished creates and closes. It never creates, adopts or deletes.

### Resend budget

Mailbox calls share a ceiling of 3 of Resend's 10 requests a second (Q5). When full, the webhook records `unchecked`, reads serve the cache, and a read with nothing cached waits up to two seconds, as replies do, before it answers 429. Refreshing a cached copy never waits. Reading the folder of an open thread, or of one about to be moved, takes one more call and waits up to one second. A Mailbox page that still fails tries again by itself four times, then shows an error with a button. Thread lists are fresh for 60 seconds, threads for 10 minutes; every cached copy is gone within 10 minutes. When the list answers 404, Core asks Resend for the inbox itself: only its 404 makes the list say the inbox was deleted (`inboxDeleted`), anything else is a failed read.

### Replies

Plain text from the Mailbox's address, in the thread, with `X-Auto-Response-Suppress` and no `Auto-Submitted`. One `draftId` sends once. If Resend gives no clear answer in 15 seconds the reply stays unconfirmed: the same draft can be retried for 23 hours, and a new one needs "Send anyway". Under the locks, right before a reply or new email goes out, Core checks the session row, the access and the caps again; if Redis is down, nothing goes out.

A reply stops once when someone else answered since the email it answers, in Resend or in the app, or has a reply on its way, and the person was not shown it: the form sends the ids the thread listed when it opened, and Core compares them with its rows under the same locks. The 409 carries a key for those answers, the page shows them, the text stays, and "Send anyway" sends the key back, which goes past exactly those. The person's own replies never warn, except that an unconfirmed one can come back from Resend without a name; repeating it then asks first and still sends once.

**Reply** answers the one checked address. **Reply all** puts everyone else from the email's raw `To` and `Cc` headers into `Cc`, without the Mailbox and duplicates. A group or an entry that is not one plain address is left off. `To` cannot be changed; people can be added in `Cc` and `Bcc`. An email goes to at most 10 addresses. An address that cannot be used, `CUSO_EMAIL_FROM` included, is named as left off by reply-all and refused by name when typed. Everyone who can open the Mailbox sees the `Bcc` of a sent email, and the form says so. All of this needs `MAILBOX_COMPOSE_ENABLED`; without it a reply goes to the one address only.

### Files

A reply and a new email can carry files (limits in T9). They travel inside the send request, Web to Core to Resend, so all of them together stay below Vercel's 4.5 MB per request. The browser checks them first, Core again. Their names, types and bytes are part of the draft: a repeat must carry the same files, so while a send is unconfirmed the form keeps and locks them with the text. A refusal for size (`413`) or by Resend sends nothing and locks nothing. Web offers files only when Core says `canAttach`. The thread names the files of our own emails but offers no download.

### Forwards

Every received email can be forwarded, also automatic mail that takes no reply, such as an invoice. Our own emails cannot. It goes to one or more `To` addresses with optional `Cc` and `Bcc`, 10 in all, never Cuso and never the Mailbox itself, with an optional plain-text message. Resend writes the subject, quotes the email and attaches its files. It offers no way to leave a file out, so the form lists every name, also of files the page does not offer for download, and there is no Send when a type is not allowed; Core checks this again. If Resend refuses the forward, nothing is sent and the form says so; the answer does not tell files and addresses apart.

A forward needs `MAILBOX_COMPOSE_ENABLED`, counts toward the limits of new emails and stops while they are paused. It sends once like a reply, and in its thread an unconfirmed forward and an unconfirmed reply each ask before the person's next one. A forward sent past an unconfirmed reply leaves that reply unconfirmed, so it still warns the others. The row's `kind` keeps a forward from counting as an answer in the warning above and lets the texts say "forward". One made in Resend has no kind and still warns.

### New emails

Off until `MAILBOX_COMPOSE_ENABLED=true`; the list's `canCompose` then says who may write, the same people who may reply. One or more plain `To` addresses, optional `Cc` and `Bcc`, 10 in all, a subject and plain text, from the Mailbox's address. Core commits a pending row, creates a Resend draft, saves its id in the row and sends that draft; every retry sends the same draft, and Resend refuses to send one twice. The row's thread is `draft:new`, since Resend returns no thread id; the sent event adds it to the email's own row. An unconfirmed new email needs "Send anyway" before the person's next one; it never blocks replies. A domain that takes no mail is refused, for people added to a reply too.

The caps (T14) count in fixed clock hours and UTC days, so up to twice an hourly cap can go out around a full hour. A retry counts once per window. Reply caps are separate, so a full new-email cap never blocks a plain reply.

**Accepted risk (owner).** Resend's [Acceptable Use Policy](https://resend.com/legal/acceptable-use) does not allow cold email. The account must stay under a 4% bounce rate and a 0.08% complaint rate or Resend may shut it down, and Cuso, notifications, billing mail and newsletters use it too.

New emails from a Mailbox pause for 7 days after a spam report, or while its emails to 3 different addresses bounced for good in the last 7 days. An address counts once, by its latest bounce, and only a bounce Resend calls `Permanent` counts. Core counts this on every list and again right before a send, so nothing stores or lifts a pause. The send and the webhook lock the same Mailbox row, so a failure recorded first stops the send; the list's `composePause` names the reason and the end. Replies count. A reply to people already on the email is never paused; one with an added person is refused, naming them, until they are removed.

`GET …/threads?folder=sent` lists the threads nobody has answered, only to those who may write; an answer moves a thread to the inbox.

Without it the list holds the threads of Resend's inbox folder. `folder=archive`, `spam` and `trash` list the others. This replaces the decision of 2026-12-23 that archived threads stay listed and count as unread.

### Saved drafts

Core only; Web does not save drafts yet. Off with `MAILBOX_COMPOSE_ENABLED`. The text, people and files of a draft are in Resend; Core keeps a row with the draft's id there, the email it answers, who writes it and a revision. The caller picks the draft's id and saves the whole form with the revision it last saw. Files are kept unless a save says `replaceFiles`. Everyone who reads the Mailbox opens a reply draft; a new email's only those who may reply. The thread and its row in the list name the draft and its writer, read beside the cached page.

- **One writer.** A save by anyone else, or with an old revision, is a 409 with the draft as it is now. Taking it over makes the caller the writer, and the one before gets that 409 on the next save. A draft that is too long, or has files Core does not send, cannot be taken over; nor can a reply whose first save got no answer, as its text is unknown here: its writer saves again, or someone discards it.
- **One change at a time.** Resend compares no versions, so a save, take-over, discard or send holds a lock on the draft in Redis, and a second one answers 429. Core raises the revision before it asks Resend and takes it back only when Resend surely did nothing. After a 503 the save may have happened: the next one gets a 409 with the caller as writer and goes on from its revision.
- **Access** is checked again after the wait for Resend's window, right before each change.
- **Drafts from Resend.** An email has one reply draft in Resend too: creating a second returns the first, unchanged. When that one was written in Resend, Core keeps it, names no writer, and answers 409, so a person sees it before taking it over.
- **First save of a new email.** Core makes the draft with a fixed content and an idempotency key from the draft's id, keeps its Resend id, then writes the text. A first save repeated after a lost answer so finds the same draft. It is one more call to Resend than a later save.
- **List** (`GET …/drafts`), only for those who may reply: Resend's newest 100 unsent drafts, last changed first, cached for a minute and refreshed in the background, joined on each read with Core's rows, so a sent or discarded one is gone at once. A draft that Core does not know gets a row without a writer once it is 5 minutes old; until then it may be one of ours on its way. An unconfirmed first save, and a draft held by an unconfirmed send, are not listed.
- **Sending** a reply or new email with `savedDraft` writes the final content into the draft and sends that draft, with the checks, caps and rows of any other send. Repeats send the same draft, which Resend sends once. A reply without it is a 409 while someone else writes a draft for that email. A draft that was sent or deleted in Resend is gone here at its next use.
- **Budget.** All autosaves together take at most 1 of the 3 requests a second. A save that finds it used is a 429 and changes nothing.

### Folders

Resend keeps each thread in one folder: inbox, archive, spam, trash or sent, the last for threads nobody answered. Everyone who may reply can move one with `PATCH …/threads/{threadId}` and `{ folder }`; a thread that holds only sent mail returns to sent when it is moved to the inbox. Core first asks Resend, then notes the folder and its time in `mailbox_thread`. If the note fails, Resend's event repeats it.

Outside the inbox a thread is not in Open and counts for nobody as unread, and it cannot be marked unread. Mine and Done still show archived threads, so archiving hides no assigned work.

Resend holds the truth; `mailbox_thread.folder` is a dated copy of it for the unread count, and of events that come late or in another order the latest time wins. Resend itself moves an archived thread back when mail is received, but not one in the trash or in spam. A thread in spam stays there. Core brings a trashed one back whenever mail is received, also when the email is over a cap, because Resend destroys what is in the trash after 30 days. It answers the webhook 503 until that is done, so that Resend sends the event again.

Core takes the received event's word for spam, and for the inbox or sent unless it knows the thread in the trash. In every other case, also when the event names no folder, it asks Resend where the thread is, and moves it only out of the trash.

Core holds no lock or transaction while it asks Resend. Bringing a thread back is safe to repeat, and one side sees the other, except for mail without a row ([accepted limits](#accepted-limits)): the webhook records the email and then looks at the folder, while a person's move to the trash changes the folder and then looks for mail received since the click, also when Resend did not confirm the move. When it finds some and cannot bring the thread back, the person gets a 503; choosing the trash again is a new decision.

Archive, spam and trash may hold threads with only sent mail. Those show only to people who may write; readers get a thread there only when Core recorded an email received in it. Mine follows the same rule for archived threads while new emails are switched off. A thread is refused like it is left out: for anyone who does not see Sent, a thread with only sent mail, its HTML and its attachments are a 404 by address. Where Core has no record, the first page of the thread decides. Core reads on past the ones it leaves out, as for the views, so an answer may be short or empty and still go on.

On the page the folders sit in one menu after the tabs. The thread's "More" menu moves it: Archive, Report spam and Delete, and Move to inbox when it is elsewhere. Only Delete asks first, and names the 30 days. After a move the page goes back to the list with an Undo, which moves the thread to where Resend had it right before the move, not where the page last saw it. When Core does not know that folder, or the thread was already in the chosen one, the message comes without Undo. A move that Resend did not confirm keeps the thread open and says so; asking again is safe. A thread in spam or the trash shows a notice and offers no reply, forward or note. An open thread asks Resend for its folder on every read, since the list shows Resend's and Core's copy can trail it; if Resend does not say within a few seconds, the copy counts.

### Assign and done

Everyone who may reply can assign a thread, to themselves or to anyone else who may reply, mark it done and reopen it. Readers see both and get 403 on a change. A thread without a row in `mailbox_thread` is open and assigned to nobody.

An assignee counts only while they may still reply, and only from the start of their current access. Someone removed, set to read, or losing access when sharing ends is unassigned in the same change, so getting access again does not bring their threads back. Assigning sends the assignee the page showed; if it changed meanwhile, the answer is 409 with the current one. Assignee and done are saved apart, so neither change undoes the other. Of two people marking done and reopening, the last one wins.

Done is a time, not a flag. The client sends `doneThrough`, the id of the newest received email the person was shown, and Core looks up when it arrived: in its own row or in Resend. Any other id, such as one of our own emails, is a 422. Core returns the id with the last page of a thread, and null when the thread has no received email, which then cannot be done. A thread is open again as soon as a received email that no loop guard caught is newer, so one that arrives during the click opens it. The assignee stays. Our replies, emails sent in Resend and auto-replies a loop guard caught leave it done. Mail over a cap has a row in every thread Core knows, so it opens the thread like any other.

Unread counts only mail newer than `doneThrough`, for everyone. Reopening by hand brings back the unread mark for those who had not read it.

`GET …/threads?view=` takes `open`, `mine` (assigned to the caller, done or not) and `done`; without it the list holds all threads. Resend cannot filter by Core's state, so Core reads pages of 100 and stops at 20 matches or after 3 pages. An answer can therefore be short or empty and still have a next cursor. Mine and Done share one cached first page, Open shares the inbox's; state is added after the cache, so a change shows on the next load.

### Unread

Owner decisions:

- Counts are unread threads, not emails.
- Only new mail is unread: nothing from before the person got access or before unread state shipped.
- Only incoming mail makes a thread unread, not a teammate's reply. Auto-replies and bounces do not.
- No mark-all-as-read.
- The section's dot covers the active Workspace only, with no number.
- No tab title changes.

A thread is unread when a recorded inbound email that no loop guard caught is newer than the person's read mark, the start of their access and what the thread is done through; a thread outside the inbox never is. Opening the thread marks it read, never on prefetch. Counts stop at 100 per Mailbox and refresh every 60 seconds, on tab return and after reading, from Core's database alone.

### Mark unread

Everyone who reads a thread can mark it unread, for themselves only. Resend is not told. `POST …/threads/{threadId}/unread` moves the person's read mark to just before the newest received email no loop guard caught, so that email is new again and older read ones stay read. The thread's `canMarkUnread` says whether this would count: not on a done thread, nor when that email is older than the person's access. Asked anyway, it changes nothing. Web goes back to the list the thread was opened from, since a thread left open would be marked read again.

### Internal notes

A note is plain text of 1 to 2,000 characters that stays in Core. No code that sends mail can load one: `mailbox-note.test.ts` lists every file that may touch them, and a reply, forward or new email is tested to carry none.

Everyone who reads the thread gets its notes, with the author's name and `mine`. Only those who may reply add one, and only its author deletes it, for good. A deleted account leaves its notes without a name. A note changes nothing else: not unread, done, assignee, the reply target or the thread's place in the list. It [alerts](#alerts) the assignee and earlier authors.

The client picks the note's id, so a repeated save returns the first one. The same id on another thread or by another person is a 404. A thread holds 100 notes; beyond that a save is a 422. Names of authors and senders are cut at 128 characters, and an author's picture is left out when its address is over 1,000 characters, as an inline image is. With these caps a page stays below Vercel's response limit.

Notes come with the thread's pages, by time. Each is on exactly one page: from the time of the page's first email up to the next page's first one. The first page also has earlier notes, the last all later ones. They are read beside the cached page and never put in Redis. Disconnect and close delete them.

On the page each note is a yellow card between the emails, before the first email that came later, with the words "Internal note", its author and time. It is never quoted, folded or listed to a reply. "Internal note" in the reply bar opens one form per thread, below the reply and forward forms; its first line says that only the team sees it and nothing is sent. A refused or failed save keeps the text. A repeated save keeps the note's id until the text changes. Closing a form with text, and deleting a note, ask first. A page of an older Core, which sends no notes, offers none.

### Alerts

Assigning a thread to someone else alerts them. A new note alerts the assignee and everyone who wrote an earlier note, except its author. New mail alerts the thread's assignee or, when nobody is assigned, everyone who switched alerts on for that Mailbox; they are off until then. An alert names the Mailbox and, if there is one, the teammate, never a subject, a sender, an address or the note's text, since it also goes out as push and email. It opens the thread.

Only mail that counts as unread for the person alerts them. So automatic mail, our own, mail in archive, spam or trash and mail they already read alert nobody. Mail over an hourly limit alerts nobody either, though it counts as unread: a flood of mail must not become a flood of alerts. While a new-mail alert of the thread is unread, more mail in it adds none.

Assignments, notes and the assignee's new mail share one row in the notification settings, `MAILBOX_ATTENTION`: in the app on, push off, email on. Email goes out for assignments only. New mail in a Mailbox switched on has its own row, `MAILBOX_NEW_MAIL`: in the app on, push off, never by email. There is no reminder a day later. Core leaves both categories out of `/users/{id}/preferences` unless the client sends `includeMailbox=true`, because installed Apple apps cannot read a category they do not know.

Opening the last page of the thread marks the person's alerts about it read, also when its mail was read before: `unreadThrough` is then the newest email shown. Reassigning clears the old assignee's; done, spam and trash clear everyone's. Who loses access to the Mailbox loses its alerts and their new-mail switch in the same change.

### Search

`GET …/threads?q=` passes the words to Resend's inbox search, over received, sent and archived email, and returns threads like the list does, 20 at a time. It takes no `folder` or `view`. Over 256 characters or 32 words, Resend and Core answer 422. Core neither caches nor logs anything of a search, but the words are in the address of the page and of the Core request, which the host's request logs can hold (accepted, decision 16).

Nobody gets a thread whose folder is missing or unknown. Readers also get none that holds only sent mail: Resend files a thread with received mail under `inbox`, but an archived one may hold only sent mail, so readers find it only when Core recorded an email received in it. Archived mail from before the Mailbox was connected has no such record, so readers do not find it. Threads Core knows to be in spam or trash are left out too.

Core reads on past threads it leaves out, up to three Resend pages per answer, so an answer may be short or empty and still go on. The cursor is encrypted for its Mailbox: it can stand on a thread the caller may not know of. So are the cursors of archive, spam and trash; any other cursor there is a 422. The Inbox, Mine and Done keep thread ids as cursors, so that pages opened before a release go on, and take encrypted ones too: a reader gets one where the id is of an archived thread with sent mail only. Access and inbox are checked again after each wait for Resend's window, right before the call, and once more before the answer.

A search finds old mail too: like the list and the thread, it has no limit to the time since someone's access began.

On the page the words are in the address as `words`, not `q`, which Google reports as a site search. A page showing a search, or a thread opened from one, does not refresh by itself, since each search is a call to Resend.

### UI

A Mailboxes navigation section for people with a Mailbox to open or manage: thread list, thread, reply, new email, and roster and sharing for managers. Each list names a Mailbox by its display name and address, or by the address alone when no name is set or it only repeats it. From `md` up the list beside the sidebar shows the name alone, since the sidebar has the address and leads to all Mailboxes. Next to the name a bell is the reader's own switch for new-mail alerts. Unread threads are bold with a dot, each Mailbox has a count and the section a dot. Above the list stand New email and the tabs Inbox (open threads), Mine (assigned to the reader, done or not), Done and Sent, then a menu with the folders Archive, Spam and Trash; readers have no Mine, and Sent needs `canCompose`. The search field below them covers the whole Mailbox, so no tab is marked while it shows a result; an empty search leads to the Inbox. Where the page has room, the list stays beside the thread or the new email and keeps its tab, page and scroll; otherwise one shows at a time. A thread's address carries the tab and page it was opened from, for "All threads". Beside a page loaded by its address the list shows the Inbox. The thread's header names the assignee and, for those who may reply, changes it and marks the thread done or reopens it. Its "More" menu marks the thread unread. [Which action lives where](actions.md) lists every action, the planned ones too. Pages refresh on window focus and when the Mailbox's polled unread count goes up.

A thread opens at its first unread email, else at the last. No email is folded. Emails are full-width cards below each other: ours in an Iris tint, theirs in gray, and screen readers hear whether each was sent or received. To and Cc open on click; the closed row says how many are in Cc, and a differing reply address is always shown. Ours name the teammate who wrote them, from `sentByUserId`, then the Mailbox; the name opens a direct chat unless it is the reader or someone who left the Organization. Where Core recorded nobody (sent outside the app, or a deleted account) it says so. The quoted block that ends a reply is folded behind "•••" ("Show earlier message"), by its form alone: the last run of `>` lines, or what follows Outlook's From, Sent, To and Subject lines. The line that introduces it ("On <date>, <name> wrote:", in English, German or Spanish) and Outlook's header lines fold with it; an email that is nothing else stays open. Matching it against the thread left real history open, because the quoted email is often not in the thread. Text after a `>` block or between quoted lines stays visible; Outlook marks nothing, so an answer typed inside its history folds with it. A forward is never folded: a forwarded-message line, or a subject that starts with Fwd, FW, WG or RV. A quote is only the sender's claim, so an opened one that is not word for word an earlier email on the page says "Quoted text, not checked against this thread". In the formatted version only a `blockquote` that ends the email folds, always with that note. Only the last page of a thread marks it read, up to its newest unread email but never past the newest email shown.

Every received email that no loop guard caught has a reply icon in its header, on every page; Core may still refuse it. With `canCompose` a menu beside it holds Reply all and Forward, or Forward alone where there is no Reply. The form always opens at the end of the thread, after the last email, as a card like the emails, and says which email it is about, for a reply to the last email only to screen readers. A reply bar below it does the same for the newest received email that takes a reply, also when an answer of ours follows it. While a reply or forward form is open its Reply, Reply all and Forward are hidden, and while the note form is open its Internal note. Reply all opens the form with everyone in `Cc`; only the raw email, read then, says who that is, so it may add nobody. The form shows every address before sending and names the people in `To` and `Cc` who are left off. `Cc` and `Bcc` open on click, in a reply, a forward and a new email. A sent reply shows at once and is replaced by the listed email.

## Accepted limits

- A request already handed to Resend may complete after access is revoked. A download already started continues.
- An email whose webhook fails until Resend stops sending it again gets no row, and its thread stays where it is. Nothing sweeps for it.
- A thread moved out of the inbox in Resend before Core followed folders still counts as unread, until it moves again or an operator runs the [one-off fill](./migration.md#folders).
- Resend takes no move on a condition. A thread marked as spam in the seconds while Core brings it back from the trash can end in the inbox; it has to be marked again.
- When a received event comes late, a thread moved to the trash after that email was read can come back once.
- Closing or disconnecting a Mailbox does not wait for a move: one already handed to Resend may finish up to 10 seconds later.
- Mail received in the same second as a move to the archive can stay archived and uncounted. It is not deleted.
- Mail over the hourly cap in a thread Core has no record of leaves no row. When it arrives while someone moves that thread to the trash, it can stay there, where people see it for 30 days until Resend deletes it.
- If bringing a thread back fails on every retry of Resend (about 28 hours), the email stays in the trash, where people see it, and Resend deletes it after 30 days.
- Mail without a row does not open a done thread; the next recorded email does. That is mail whose webhook kept failing, and mail that arrives over a full cap, in a thread Core has no record of, after the person loaded the page and before they mark it done.
- A thread cannot be marked done while its last page holds only our own emails and Core has no row of a received one. It stays open, and the next received email makes it possible.
- An assigned or done thread in spam or trash is in no view, only in its folder.
- Someone whose email becomes unverified and is verified again gets their threads back: that change does not go through the roster.
- Mail without a row never shows as unread. Badges can be 60 seconds late. Auto-replies recorded without loop guards (cap, sender limit, Redis down, Resend failure, unparseable `From`) do count as unread.
- Within a minute of reconnecting an inbox, mail can skip the sender check. Cautions do not carry over to the new Mailbox.
- Nothing compares a Mailbox's name with Resend's: a rename made before `inbox.updated` was on the webhook, or while the inbox was being connected, shows only after the next change of the inbox's settings. A name changed from A to B and back to A while one event is handled can end as B until then.
- During a close: an admin demoted after the last check does not stop the delete; a read in flight can leave a cached copy and a reply its draft row; cached reply recipients expire within 10 minutes.
- A reply Resend took whose transaction failed is not recorded if the Mailbox was closed or disconnected meanwhile.
- A second email in a thread that is already unread changes no count, so an open page shows it on the next focus.
- The warning about another answer knows an email sent in Resend only once its sent event arrived. Two people who send at the same moment can both be warned. A teammate's reply on its way warns before the page shows it, and again once it is out.
- A forward that went out while Resend's answer was lost comes back in its sent event without a kind. Until its sender repeats it, it counts as an answer: a teammate may be warned once too often, never too rarely.
- If Resend puts a forward into another thread, the thread it came from says for up to an hour that it is out but not shown there.
- An unconfirmed reply does not settle from the thread list. An unconfirmed new email shows nowhere; its sender is warned at the next one. A crash during a send can leave an unsent draft in Resend.
- A new email's first save that got no answer and is repeated more than a day later makes a second draft, as Resend keeps an idempotency key that long. One discarded before it was confirmed can leave an empty draft "New email" in Resend, which Core does not list. Disconnecting a Mailbox leaves its drafts in Resend.
- A text changed in Resend while someone writes the draft here is overwritten by their next save, unless `inbox.draft.updated` is on and came first.
- The Drafts list ends at 100 and then says `hasMore`.
- A failed email is named in its thread, not in the Sent list. Gmail reports few spam complaints, so the pause misses some. A failure is lost if Core still does not know its email after two minutes. A failed address counts once for the pause, also when several emails to it fail; three bad addresses on one email pause. An unconfirmed email that did go out reads "Sent in Resend" until its sender repeats it.
- Core buffers one Resend page (up to 50 emails) before cutting it; bound this before general traffic. `htmlToText` is quadratic on hostile HTML, so input is cut to 100,000 characters.
- Emails that share one time across a page break: a note of that very moment shows on the later page.
- Within 10 minutes of the release with notes, a page cached before it can also show notes of the pages after it.

## Out of scope

Personal Mailboxes; changing `To` on a reply, address suggestions, choosing the files of a forward, forwarding a whole thread or our own emails, rich text, adding files to a forward, attaching from Drive, downloading files we sent, saved drafts and their list in Web, saving a forward, following up an unanswered email, signatures; bulk send, templates; Soko Bot, Cuso, CLI or MCP access; custom domains and renames in Sokosumi; search in notes or across Mailboxes, search filters, labels, editing an internal note, mentions or files in one, deleting someone else's; remote or `cid:` images; malware scanning; the Apple app.

## Unverified against real Resend

Tests use a fake Resend. Not checked live:

- The id a reply returns is the id the thread lists (else "Sent by" is missing).
- An inbox email's attachment id works on the received-attachment endpoint (else downloads answer 404).
- Creating an existing address answers 409.
- For new emails: Send Draft returns the id the thread lists; sending a sent draft again answers 409 and Get Draft then names the email; `folders=sent` lists the new thread with its `to`; an answer from Gmail and Outlook lands in the same thread and moves it to the inbox.
- For several recipients:
  - A reply goes to the `cc` and `bcc` it is given, and a draft to its whole `to` list, `cc` and `bcc` (confirmed only from the SDK types).
  - An email with good and bad addresses gives events whose `to` names only the addresses they are about, `Cc` and `Bcc` ones included. Resend documents one per event. An event that names several is noted for none and logged as `ambiguous`, so if `to` names every recipient instead, such an email shows neither a failure nor Delivered and never pauses.
  - The thread read lists the `bcc` of a sent email (else a failed `Bcc` address is not named, and Delivered does not wait for it).
- For forwards (known only from the SDK types and public docs):
  - Resend sends every original file, quotes the email below the message and writes the subject "Fwd: …".
  - More than 10 files, more than 25 MB in one or 40 MB in all, or a blocked type answers 422 and sends nothing.
  - Whether a forward lands in the thread it came from, and whether its sent event carries the id the request returned (else it shows as "Sent in Resend" and warns like an answer).
  - The `Idempotency-Key` makes a repeated forward send once, as for a reply.
- **Before `inbox.email.sent` is added to the webhook**, on a sandbox inbox:
  - `data` holds `inbox_id`, `thread_id` and `email_id` as non-empty strings and `created_at` is ISO 8601 with an offset (else the event is logged and dropped).
  - `email_id` equals the id a reply and Send Draft return, the id the thread lists, and the `email_id` of `email.bounced`, `email.complained`, `email.suppressed` and `email.failed` (else rows double, "Sent by" is lost and nothing pauses).
  - `thread_id` equals the id the thread API lists, for a reply and for a new email.
  - Mail between two inboxes, or from an inbox to itself, gives the sent and the received copy different `email_id`s (else one of the two rows is missing).
  - It fires for a reply, a new email, a forward and a sent draft from the dashboard, once per email and not per recipient, and only after the email is accepted.
  - A failure event's `from` is the inbox's address (else nothing pauses).
- **Before `email.delivered` is added to the webhook**: its `data` holds `email_id`, `from` (the inbox's address) and `to` (a non-empty array) like the failure events, with `created_at` in ISO 8601, and `email_id` equals the id the thread lists (else no email says Delivered).
- `inbox.deleted` carries `data.inbox_id` as documented, and getting a deleted inbox or listing its threads answers 404.
- `inbox.updated` fires for a rename in the dashboard and through the API, with `data.inbox_id` (else the event is logged and the old name stays), and reading the inbox then already answers the new name. It also fires when forwarding is switched on (else nobody is warned).
- **Before `inbox.draft.*` is added to the webhook**, on a sandbox inbox: `data` holds `inbox_id`, `draft_id` and `source`; Core's own creates, updates and sends carry `source: "api"` (else each autosave takes the draft from its writer); an edit in the dashboard carries another one; and opening a draft there without a change fires no update.
- For the Drafts list: a repeated create with the same `Idempotency-Key` returns the first draft's id, `updated_at` moves with an edit in the dashboard, and sent drafts are not listed (known only from the public docs).
- For saved drafts: what an edit in Resend's dashboard changes, and what deleting an inbox does to its drafts.
- Listing threads takes `limit=100`.
- Listing `folders=inbox,archive` returns both in one order, newest first, and pages with one cursor.
- For folders: a list read right after a move already shows it; whether a real received event carries `thread.folder` (look at one before release; without it Core asks Resend for every received email, one more read from the shared 3 per second, and answers 503 when Resend does not); a cursor whose thread has left the folder still pages (else 503).
- Production `CUSO_EMAIL_INBOX_ID` equals the id of `cuso@cmo.xyz`.

Checked with test mail (2026-12-25): a second reply draft for the same email returns the first one with its text; a new text keeps a draft's files, and an update can add files; a sent reply draft lands in the same thread; received mail moves an archived thread back to the inbox, without a folder event; a trashed or spam thread stays where it is; a thread with only sent mail can be archived and trashed, and moving it to the inbox puts it in sent; `inbox.thread.folder.updated` fires for moves through the API.

Checked on a sandbox domain (2026-12-21): a thread read through another inbox answers 404; one mail to two inboxes gets two email ids and one thread id; a reply goes to `Reply-To`, else `From`; deleting an inbox leaves received mail readable by id.

## Open questions for the owner

| Q   | Question                                                        | Current behaviour or recommendation                                                         |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Q1  | Must addresses start with the Organization slug?                | Free plus reserved names while only platform admins create. Decide before customers create. |
| Q3  | Cap per Workspace?                                              | 3.                                                                                          |
| Q4  | Is it acceptable that Resend keeps received mail after a close? | Mail stays until close, no auto-expiry; the confirm says Resend keeps copies.               |
| Q5  | Team-wide Resend limiter?                                       | 3 of 10 ceiling only; add a limiter with Cuso priority before general traffic.              |
| Q6  | Malware scanning?                                               | None for staff, also for files they send; scan before any non-staff rollout.                |
| Q7  | Domain for preview and preprod?                                 | `MAILBOX_DOMAIN` unset there.                                                               |
