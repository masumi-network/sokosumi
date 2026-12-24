# Write a new email from a Mailbox: plan

Item 957. Status: **built, off until the live check** (tickets 01 to 03; ticket 04 is next). Extends the [Mailboxes spec](./spec.md) and [ADR 0098](../../adr/0098-mailboxes-are-resend-inboxes-with-a-core-roster.md). Resend facts come from its public docs, read 2026-12-23, and its SDK types; the API was not called.

## Owner decision (2026-12-23)

"Just make it a simple compose, we can email everybody we want." So there is no recipient restriction, no consent or approval step, and no notice about consent on the page. The other recommendations stand: same Resend account and address, everyone who can reply may write, the caps below, one recipient, plain text, no Cc, Bcc, saved drafts or attachments, and a normal page.

**Known risk, accepted.** Resend's [Acceptable Use Policy](https://resend.com/legal/acceptable-use) does not allow cold email, and its [FAQ](https://resend.com/docs/knowledge-base/does-resend-approve-use-cases) grants no exceptions. The account must stay under a **4% bounce rate** and a **0.08% complaint rate**, and above either Resend may shut it down. Cuso, notifications, billing mail and newsletters use the same account. An address that bounces or complains is blocked for the whole account, so that person also stops getting our notifications. What limits this: the caps, the off switch and the automatic pause.

**Since then**, several recipients, `Cc`, `Bcc` and reply-all were built (ticket 05), then forwarding. The [spec](./spec.md) describes them; this plan describes the first version.

## Problem and solution

A team can answer mail in a Mailbox but cannot start a conversation. People switch to a private account, and the team loses the thread.

Someone who may reply from a Mailbox gets a **New email** button. They enter one recipient, a subject and plain text, and send. The email goes out from the Mailbox's address and appears under **Sent**; its thread names the person who sent it. When the recipient answers, the conversation appears in the Mailbox as unread for everyone who reads it.

## Smallest first version, and later

|               | First version                                                   | Later, in this order                                             |
| ------------- | --------------------------------------------------------------- | ---------------------------------------------------------------- |
| Recipients    | One `To` address                                                | Several `To`, `Cc`, `Bcc`, **together with reply-all**           |
| Text          | Plain text, subject required                                    | Formatting, signature                                            |
| Drafts        | Text stays on the open page only; a warning before leaving      | Drafts saved in Resend, shared by the Mailbox                    |
| Attachments   | None                                                            | Up to 5 files, 10 MiB each, after the malware question (spec Q6) |
| After sending | Sent list, "Sent by"; bounce and complaint notice in the thread | Follow-up on an unanswered email, undo send, scheduled send      |
| Safety        | Caps, off switch and automatic pause                            | Per-Mailbox switch or a separate access level                    |

Not planned: address book or autocomplete (Core stores no outside address), bulk send, templates, tracking opens or clicks, bot, CLI or MCP sending, the Apple app.

## Flow

Gmail's order is kept: Compose, To, Subject, message, Send. What differs is the container. Gmail docks a floating window; this plan uses a **page** at `/mailboxes/[id]/new`:

- One layout serves desktop and phone, and the browser's Back button works.
- Session replay skips Mailbox content through a wrapper on the Mailboxes layout. A floating window renders outside that wrapper, so it could record mail text (T16). The reply form is inline for the same reason.

**Desktop**

1. The Mailbox page gets an **Inbox / Sent** switch and a primary **New email** button above the list. Both only show to people who may send.
2. The page shows, in the usual light-gray panel: **From** (the Mailbox's name and address, fixed), **To**, **Subject**, **Message**. Focus starts in To. Below: **Send** and **Discard**. Ctrl/Cmd + Enter sends.
3. Errors appear above the buttons. The text is never lost on an error.
4. After sending: an "Email sent" message, then the Sent list. Resend may take a moment to list the email, so the message says it can take a minute to appear.
5. Discard asks once when there is text: "Discard this email?" Closing or reloading the tab with text entered asks too; a link to another page of the app does not.

**Phone**: the same page at full width. To opens the email keyboard.

**Sent list**: only for those who may write new emails, in the app and in the API; readers and a switched-off compose get none of it. A single thread still opens for everyone who reads the Mailbox. It is Resend's `sent` folder, meaning threads where nobody has answered yet. Rows show **To**, not From. Once someone answers, Resend moves the thread to Inbox.

**Not confirmed**: if Resend gives no clear answer, the text locks and the button becomes **Try again**, as for replies.

## Rules

**Who may send.** The same people who may reply: "Read and reply" on the roster, or any verified member when the Mailbox is shared with everyone. Every existing check applies again right before the send. API keys, bots and impersonation stay refused.

**Off switch.** `MAILBOX_COMPOSE_ENABLED`, off by default. Turning it off stops new emails and leaves reading and replying alone.

**Recipient.** Any one plain address, `cmo.xyz` included, checked by the existing strict parser. Refused: display names, lists and malformed addresses.

**Caps**, counted in Redis like replies. If Redis is down, nothing is sent.

| New emails             | Cap                  |
| ---------------------- | -------------------- |
| Per person             | 10 an hour, 20 a day |
| Per Mailbox            | 30 a day             |
| All Mailboxes together | 100 a day            |

Hours and days are fixed clock windows (UTC), so up to twice an hourly cap can go out around a full hour. A retry of the same email counts once per window, and the caps are checked again right before the send. Reply caps stay separate, so a full compose cap never blocks answering a customer. Each recipient counts, as in Resend's own quota.

**Bounces and complaints.** The thread says in plain words that the email did not arrive, or that the recipient marked it as spam. The Sent list cannot: Resend's thread list names no email ids and its delivery events name no thread. New emails from a Mailbox **pause automatically** after 1 complaint or permanent bounces from 3 different addresses within 7 days. Replies that bounce or are reported count too. A temporary bounce, such as a full inbox, and an address Resend already blocks show in the thread but do not count. The pause ends by itself as those events age out; replies keep working. While it lasts, the Mailbox page and the new email page show the reason and the end. **New email** and **Send** stay usable, because an open page can be older than the pause: only Core refuses, and the text stays.

**Dead domains.** A domain without a mail server and without an address, or one that says it takes no mail, is refused before anything is sent. If DNS fails, the email goes on.

**Replies to a composed email.** Resend sets the threading headers and groups the answer into the same thread. The existing webhook records it, and unread state works unchanged. A person who starts a fresh email instead of answering gets a new thread. In the first version an unanswered email cannot be followed up from its thread, since the reply form only answers received mail; people write a new email. Out-of-office answers are allowed, because the sender wants to know. They show in the thread without marking it unread.

**Why Cc and Bcc wait.** Replies today go to one address. If a first email had Cc, the next reply would silently drop everyone else. Cc, Bcc and reply-all must ship together. Bcc addresses will also be visible to everyone who reads the Mailbox, which the form must say.

## How it works

**Resend calls**

| Call                                                                                            | When                           | Notes                                                                              |
| ----------------------------------------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------- |
| [Create Draft](https://resend.com/docs/api-reference/inboxes/create-draft)                      | Send pressed                   | No thread id, so it starts a new thread. Sends nothing yet                         |
| [Send Draft](https://resend.com/docs/api-reference/inboxes/send-draft)                          | Right after                    | Returns the email id, not the thread id. Answers 409 if the draft was already sent |
| [Retrieve Draft](https://resend.com/docs/api-reference/inboxes/get-draft)                       | Only when the send was unclear | `email_id` is null until the draft is sent, so it settles the question             |
| [Delete Draft](https://resend.com/docs/api-reference/inboxes/delete-draft)                      | Send definitely refused        | Best effort, so no text is left behind                                             |
| [List Threads](https://resend.com/docs/api-reference/inboxes/list-threads) with `folders: sent` | Sent list                      | Today's list only asks for `inbox`, the default                                    |

Cuso already starts threads with the same draft-then-send pair (`startInboxThread`). Mailboxes need their own version in the Mailbox Resend module, inside the shared 3 requests a second. A normal send costs 2 requests. Plain Send Email is not used: the docs do not say that it adds the email to the inbox's thread list.

**Double sends.** Stronger than replies. The page makes one id per email. Core commits a pending row, creates the Resend draft, saves the draft's id in that row, then sends that draft. Every retry sends the same draft, and Resend refuses to send one twice. This also holds after its 24-hour idempotency window. Changing the text after an unclear send is refused, and so is a parallel send by the same person. If someone gives up on an unconfirmed email and writes another, they are warned once and can choose **Send anyway**, as for replies.

**Data.** Core still stores no subject, text or outside address.

- _Sending needs no migration._ It reuses the `mailbox_email` draft states. `resendThreadId` is required and unknown at send time, so compose rows hold the marker `draft:new`. No real Resend id contains a colon, so no thread route can reach it. "Sent by" is matched by email id and keeps working.
- _Bounces need three small migrations_ (`20261223115050_mailbox_delivery_problem` and the two after it) on `mailbox_email`: nullable `deliveryProblem` (`bounced`, `complained`, `suppressed`, `failed`, with a check), nullable `deliveryProblemAt`, nullable `deliveryProblemRecipient` (a keyed hash, to count each address once) and a partial index. No backfill. The pause is a count over these columns, so it needs no state of its own.

**Webhook.** The existing inbound webhook also accepts `email.bounced`, `email.complained`, `email.suppressed` and `email.failed`. Someone must add these events to it in Resend's dashboard; until then nothing pauses. They arrive for the whole account, so Core finds the Mailbox by the `from` address, then the row by email id, and drops the rest. An email keeps its gravest problem, so repeated and late events change nothing. Only a bounce of type `Permanent` is `bounced`; any other or unknown type is `failed`, which never pauses. An event can arrive before Core saved the email id. Only for a Mailbox address and an event under two minutes old, Core answers 503 so Resend retries, as it does when a send holds the Mailbox for over 5 seconds (after 5 seconds, then 5 minutes). It never does so for longer, because repeated failures would disable the webhook Cuso needs (T15).

**API.** `POST /v1/mailboxes/{id}/emails` with `{ to: [one address], subject, text, draftId, unresolvedReplyId? }`, and `GET /v1/mailboxes/{id}/threads?folder=sent`. `to` is a list so that later versions only raise its limit. Both are `no-store` and off the CLI and MCP. A send waits on Resend, so it will not meet the 300 ms target; replies do not either.

### New threats

| #   | Threat                                                                  | Guard                                                                                                              |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| T17 | Outreach or a hijacked account gets the shared Resend account suspended | Caps, off switch, sender recorded; automatic pause. Accepted by the owner                                          |
| T18 | Mail loops with Cuso or between Mailboxes                               | A Mailbox never answers by itself, and a person sends every email; Cuso cannot be a recipient, of a forward either |
| T19 | Injected headers or hidden recipients                                   | One strictly parsed address; no line breaks in the subject; no custom headers                                      |
| T20 | The same email goes out twice                                           | One Resend draft per email, its id saved before the send                                                           |
| T21 | A forged or foreign bounce event pauses a Mailbox                       | Signature check; the event must match an email Core sent from that Mailbox                                         |
| T22 | Unsent text stays in Resend                                             | Deleted after a definite refusal; a crash can leave a draft visible only to Resend account users                   |

### Tests

Test behavior at the seams that exist: the Core route with the fake Resend SDK, the service against Postgres, the webhook route, and the Web page with its action. The reply tests are the model. Cover: refused recipients, each cap, access lost during the send, an unclear send that did or did not go out, a retry after 24 hours, a parallel send, events that arrive early, twice or for foreign mail, the pause starting and ending, and no content in logs.

## Tickets

### 01: Send a new email from a Mailbox

**Builds:** someone who may reply opens New email, sends plain text to one address, and the recipient gets it from the Mailbox's address. Behind the off switch.
**Status:** built.

- [x] The button and page show only when compose is on and the person may send; Core decides again on every send
- [x] Recipient rules, required subject, and the hourly and daily caps hold
- [x] One email id sends at most once, including after a lost answer and after 24 hours
- [x] A failed or unclear send keeps the text; discarding text or closing the tab asks first
- [ ] Checked in a real browser at desktop and phone width
- [x] Spec, ADR 0098 (T14 no longer covers all sending) and core environment docs updated

### 02: See sent emails

**Builds:** an Inbox / Sent switch, with recipient and "Sent by". A thread moves to Inbox when it is answered, and shows as unread.
**Status:** built. An unconfirmed email is not marked in Sent: Core does not know its thread or recipient, so the sender is warned at their next new email instead.

- [x] Sent rows show To
- [x] Sent has its own cache entry, cleared after a send, on incoming mail and when the Mailbox closes
- [ ] An answer to a composed email is recorded, unread and in the same thread (live check, ticket 04)

### 03: Show failed delivery and pause risky Mailboxes

**Builds:** the team sees when an email bounced, was blocked or was reported as spam, and the Mailbox pauses new emails after too many.
**Status:** built. The Sent list does not mark a failed email (see Rules).

- [x] Migration with lock timeout, plus the network deploy and baseline, SQL parity and cache-inventory tests
- [x] Events are matched to the right Mailbox email; other mail is ignored; Cuso's path is unchanged
- [x] The pause starts and ends as described, says why on the page, and never blocks replies
- [x] A domain that cannot receive mail (no MX or address record) is refused before sending; a DNS failure does not block

### 04: Check with real Resend, then switch on

**Builds:** a recorded check from a sandbox inbox, then compose is on in production.
**Blocked by:** nothing in the code. Needs the owner's permission to call Resend, and someone to add the four webhook events.

- [ ] The id Send Draft returns is the id the thread lists
- [ ] An answer from Gmail and from Outlook lands in the same thread and moves it from Sent to Inbox
- [ ] Sending a sent draft again answers 409, and Retrieve Draft then names the email
- [ ] The four events arrive with a `from` that Core can match

Later, each its own ticket after 04: **05** Cc, Bcc, several recipients and reply-all (built); **06** saved drafts; **07** attachments; **08** follow-up on an unanswered email. Saved drafts cost a Resend request per autosave out of 3 a second, so they need a slow save rhythm or a higher limit. Attachments need temporary file storage, which owner decision 3 ("Core stores no file") rules out today.

## Not certain

- Resend does not document how it matches an answer to a thread, or over what period it measures the bounce and complaint rates.
- Gmail usually does not report spam complaints back (Resend's docs), so the pause will miss some.
- Resend's docs do not say what happens to unsent drafts when an inbox is deleted.
- A follow-up reply to our own unanswered email looks possible in Resend, since such a reply goes to the original recipients. Ticket 08 would check it.
