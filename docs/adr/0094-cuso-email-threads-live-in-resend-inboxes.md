# Cuso's email threads live in Resend Inboxes

- Status: Accepted
- Date: 2026-12-11 (address moved to `cuso@cmo.xyz` the same day)
- Supersedes: parts of [ADR 0093](0093-cuso-answers-email-through-his-chat-room.md): its mail setup (decision 1), inbound storage (decision 11), the signed plus-address Reply-To and `Message-ID` threading.

Cuso's address, `cuso@cmo.xyz`, is a Resend Inbox. Resend already keeps every email to and from it in threads, and threads replies by their real headers. So Core stops copying email into its own tables. The Resend thread is the Email thread. Core keeps one slim row per thread for what Resend cannot hold: which member, which Cuso, which room. The webhook handles each email itself, with no work queue, and leans on Resend's webhook retries. Each outcome becomes a label on the Resend thread and a structured log.

Production email is still off (`CUSO_EMAIL_FROM` unset), so `cuso_email_thread` and `cuso_email_message` are empty and change without a data migration.

## What stays from ADR 0093

- Identity: the `From` must be a user with a verified email, and that user must be a member of the Cuso's business.
- Aligned DKIM from the raw MIME with `mailauth`. Resend's verdict is only logged.
- What an email may do, and that it never counts as approval (decisions 2 and 9, and the authority rules).
- Visibility: Email threads live in the shared Cuso room, marked "by email" (decision 3).
- Several Cusos ask "Which business is this about?" (decision 4). As today, the question goes again when an answer is unclear, at most three times a thread.
- Unknown senders, failed DKIM and the fixed replies, with their daily caps (decisions 5, 7 and 8).
- Asks by email, opt-in (decision 6), and `cuso_email_ask_opt_in`.
- Loop guards and the inbound rate limits.
- Cuso's answer goes out through a second `SokoBotDelivery` row with `destinationKind: "EMAIL"`.

## Decisions (Francis, 2026-12-11)

1. **No work queue.** The webhook processes each email before it answers, and Resend's retries replace Core's retry cron. A temporary failure returns 5xx and logs a `warn`, never a Sentry error. A permanent outcome returns 200. Resend disables an endpoint that keeps failing, so only the temporary failures listed below may return 5xx.
2. **Outcomes are Resend labels** on the thread, plus structured logs. The label set is below; it stays far under Resend's 100 labels per inbox.
3. **`inbox.email.received` only.** The Cuso webhook drops `email.received`. The reasons are under "The webhook event".
4. **Cuso's mail shows as `Cuso <cuso@cmo.xyz>`.** The inbox's `from_name` is set to `Cuso` (2026-12-11). It is set once on the inbox, not per email.

## Design

### The slim thread table

`cuso_email_thread` keeps one row per Email thread that reached a member's Cuso, or is waiting for their choice:

| Column              | What it holds                                                                         |
| ------------------- | ------------------------------------------------------------------------------------- |
| `id`                | Core's id. The `EMAIL` delivery row's `destinationId`, and `email_thread_id` in chat. |
| `resendInboxId`     | Resend's inbox id.                                                                    |
| `resendThreadId`    | Resend's thread id. Null only for an ask nobody has answered yet.                     |
| `userId`            | The member.                                                                           |
| `sokoBotId`         | The Cuso. Null while the thread waits for the business choice.                        |
| `roomId`            | Cuso's shared room. Null until routed.                                                |
| `rootChatMessageId` | The room message every later email and answer replies under.                          |
| `state`             | `ROUTED` or `NEEDS_CHOICE`.                                                           |
| `askKey`            | Set when Cuso started the thread with an ask. Unique with `userId`.                   |
| `askEmailId`        | The ask's sent email id, until a reply tells Core its thread.                         |
| `choiceEmailId`     | The email that named the business. It is never posted.                                |

`(resendInboxId, resendThreadId)` is unique and is how the webhook finds a thread. `REFUSED` goes: a refused email gets a label, not a row. Mail from an unknown sender leaves no row at all. `subject` goes: Resend has it.

`cuso_email_message` is dropped. Its direction, `Message-ID` chain, `From`, status and reason now come from the Resend thread, its emails and its labels.

### The webhook event

The Cuso webhook listens to **`inbox.email.received`** only, and stops listening to `email.received`.

- The event carries `inbox_id` and `thread_id`, so Core finds the thread without another call.
- Resend sends both events for every inbound email. Listening to both would handle each email twice.
- Core keeps an event only when its `inbox_id` is Cuso's inbox. That replaces the envelope-recipient check (`isForThisDeployment`), and keeps previews and other inboxes of the team out. The inbox id comes from a new env var, `CUSO_EMAIL_INBOX_ID`, because the event names the inbox by id, not by address.
- The route, `/v1/webhooks/resend/inbound`, and its signing secret stay. Only the endpoint's event list changes in Resend, in the same release as SOKD-735.

`email_id` in the event is the email's id, and the spike showed an inbox email's id is its receiving email id (check 1). So Core still reads the email with `emails.receiving.get`, downloads the raw MIME and checks aligned DKIM, as before.

### Handling one email

1. Verify the signature. A bad one returns 401: only a forgery or a wrong secret sends one.
2. Skip, with 200: an event for another inbox, an outbound email, or Cuso email off.
3. Dedup (below).
4. Read the email, check it, and route it as ADR 0093 says.
5. Record the outcome: a post to the room, a held email, or a label. Send a fixed reply when one is earned.
6. Return 200.

A thread already in the table routes by its row, but only for the row's own user, as today. Mail from anyone else in that thread, such as a colleague's reply-all, gets the label `other-sender` and no reply: only the sender who started the thread gets answers. A thread new to Core with an `In-Reply-To` header may answer one of Cuso's asks: Core lists the thread's emails and looks for one whose id is an `askEmailId`. If it finds one, it fills in that row's `resendThreadId`.

**The business choice.** While a thread is `NEEDS_CHOICE`, Core holds the member's emails in Resend and asks the question as a reply. The answer that names a business routes the thread and is stored as `choiceEmailId`. Core then lists the thread's emails and checks every other inbound email again, without labels or replies. It posts those that pass, oldest first. Posting is idempotent, so a retry of the choosing email runs the same list again, and a retry never posts the choice itself. A held email checks the thread once more before it answers 200: if the thread was routed meanwhile, it posts itself. This replaces the `AWAITING_CHOICE` status. The question goes at most three times a thread, so there are few emails to re-check.

### Temporary and permanent failures

**Temporary: return 5xx, log `warn`, Resend retries.**

- Resend's API answers 429 or 5xx, times out, or cannot be reached.
- Resend has no raw MIME yet, or its download fails.
- Redis cannot answer, for dedup or for a rate limit. The limiter still fails closed.
- Postgres cannot answer, or a transaction fails.
- Posting the member message to the room fails.
- The business question cannot be sent.
- Another delivery of the same event is still running (see Dedup).
- Resend answers 409 because a request with the same idempotency key is still running.

**Permanent: return 200.**

- Every outcome of the checks: posted, held for the business choice, dropped, refused.
- The email or thread no longer exists in Resend (404). Logged as `warn`.
- A payload that does not parse. Logged as an error: a retry cannot fix it.
- A refusal Resend will not send. Logged as `warn`. Silence is the safe side of a refusal, as in ADR 0093.
- The last attempt. Resend retries for about 28 hours: immediately, then after 5 seconds, 5 minutes, 30 minutes, 2, 5, 10 and 10 hours. An event whose payload `created_at` is more than 24 hours old is on its last attempt (`svix-timestamp` is per attempt, so it cannot tell). If it still fails, Core labels the thread `gave-up`, logs an error, and returns 200. Missing raw MIME on the last attempt makes the mail unverified, as in ADR 0093.
- **Anything else.** Any other error, including a 4xx from Resend's API (a bad key, a rejected request), is a bug or a setup fault that a retry will not fix. Core labels the thread `gave-up`, logs an error, and returns 200. Retrying it would only push Resend toward disabling the endpoint for every email.

A `gave-up` email stays visible in the logs and in Resend. Its `svix-id` is released (see Dedup), so once the cause is fixed, ops can replay the event from Resend's dashboard.

**Time.** Resend does not document its delivery timeout. Core does the whole check inline: reading the email, DKIM, at most five attachments of 10 MB each, posting and labels. A slow run that Resend gives up on still finishes on Core's side. Resend's next attempt then finds the `svix-id` running or done (see Dedup).

### Labels

Each label says that at least one email in the thread had that outcome. The log has the detail per email. A `dropped-` label means no reply at all. The others may come with a fixed reply.

| Label                      | When                                                            |
| -------------------------- | --------------------------------------------------------------- |
| `dropped-auto-reply`       | `Auto-Submitted` other than `no`, or an auto-reply subject.     |
| `dropped-bulk`             | `Precedence: bulk/list/junk` or `List-Id`.                      |
| `dropped-automated-sender` | A mailer-daemon or no-reply sender.                             |
| `dropped-own-address`      | Mail from Cuso's own address.                                   |
| `dropped-empty`            | No new text.                                                    |
| `unknown-sender`           | No user with this email.                                        |
| `email-not-verified`       | A user whose email address is not verified.                     |
| `dkim-fail`                | A member's mail failed aligned DKIM.                            |
| `no-cuso`                  | A verified user with no Cuso.                                   |
| `other-sender`             | Mail from someone other than the thread's member.               |
| `rate-limited`             | Over an hourly inbound budget. The log names the budget.        |
| `reply-capped`             | It earned a fixed reply, but today's was already sent.          |
| `needs-choice`             | Waiting for "Which business?". Removed once the member answers. |
| `gave-up`                  | The last retry failed.                                          |

Core creates a missing label on first use and caches the name-to-id map in Redis for an hour. When two first uses race, the loser's create fails as a duplicate, and it reads the list again. A posted email gets no label: the chat shows it, and Cuso's reply shows in the thread.

### Dedup

- **`svix-id`.** Resend sends the same `svix-id` on each retry of an event. Core claims it in Redis with `SET NX`, marked running, for a few minutes. A temporary failure deletes the key. A permanent outcome marks it done for 48 hours, longer than Resend's retries; `gave-up` deletes it instead, so a manual replay runs again. A retry that finds the key done returns 200 and does nothing. One that finds it still running returns 5xx, and Resend tries again later.
- **The chat `clientMessageId`.** The member message is still posted with `clientMessageId: email:<email id>`, unique per room. So a retry after a crash between posting and the 200 never posts twice, even when the `svix-id` key was lost.
- **Caps count an email once.** A retry runs every check again, so each cap claim records the email id. The inbound rate limits, the fixed-reply daily cap and the business-question cap skip an email they already counted, and a retry of the email that took today's fixed reply may still send it. The reply's idempotency key, one per email as today, stops a second send.

### Sending

- **Cuso's answers and the fixed replies** use the inbox reply API, `POST /inboxes/{inbox}/threads/{thread}/emails/{email}/reply`. Resend sets `In-Reply-To` and `References`, and replies come back to `cuso@` itself. Core no longer sets `Message-ID`, `References`, `Reply-To` or the `cuso+<token>@` address. It still sets `Auto-Submitted: auto-replied` and `X-Auto-Response-Suppress`. The answer's idempotency key is the delivery id, as before. Resend keeps a key for 24 hours, the same as the delivery outbox's retries.
- **Asks** use a draft, then send. Core creates the row first: the unique `(userId, askKey)` makes sure each ask goes out once. It creates the draft and sends it with keys derived from the row id, then stores the sent email id as `askEmailId`.
- **Trap: the send result has no thread.** It returns only the email id. The draft keeps `thread_id: null`, and `GET /emails/{id}` does not name the thread either (checked 2026-12-11). Core learns the thread when the member replies, as described above.
- **Trap: an unanswered thread sits in the `sent` folder.** `GET /threads` lists only `inbox` by default. Read with `folders=inbox,sent` (plural; `folder=` is ignored).
- **Display name.** The inbox's `from_name` is `Cuso` (decision 4). The next real reply confirms how it shows.
- The inbox's built-in agent stays off. Cuso answers through Core only.

### Chat metadata

The member message keeps `source: "email"` and `clientMessageId: email:<email id>`. Its metadata holds:

- `email_thread_id`: the slim row's `id`, as today, so `cusoEmailThreadForTurn` still finds the thread;
- `resend_email_id`: the email Cuso's answer replies to.

### Caps move to Redis

The two caps that counted rows move to Redis, next to the existing ones:

- at most 10 replies a thread an hour (`CUSO_EMAIL_REPLIES_PER_HOUR`);
- at most 3 business questions a thread (`CUSO_EMAIL_CHOICE_QUESTIONS`), kept for 30 days.

Like the other caps, they fail closed: when Redis cannot count, the reply waits for the delivery outbox's next attempt.

### Rate-limit budget

Resend allows 10 requests a second for the whole team, shared with all Sokosumi mail. Core keeps the calls per email low:

| Flow                     | Calls                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| An email that is posted  | `emails.receiving.get` and the raw download (2), Cuso's reply later (1)                           |
| An email that is dropped | the read and raw download (2), one label (1), a fixed reply if earned (1)                         |
| Attachments              | one list call, plus one download per kept file (at most 5)                                        |
| A business question      | the reply (1), adding `needs-choice` the first time (1)                                           |
| A business choice        | listing the thread (1), removing `needs-choice` (1), the read and raw download per held email (2) |
| An ask                   | the draft (1) and the send (1)                                                                    |
| A first reply to an ask  | listing the thread (1)                                                                            |

Labels cost one list call an hour. A 429 is a temporary failure, so a burst slows down instead of losing mail.

## Spike result (2026-12-11)

A live spike on `cuso@sandbox.cmo.xyz` checked the plan with real mail to one team mailbox. The write-up is `sokosumi-e2e-proofs/sokd-697/SPIKE-inboxes.md` on Francis's Mac.

1. An inbox email's id equals the receiving email id and the webhook's `email_id`. `GET /emails/receiving/{id}` still gives the raw MIME, the verdicts and the headers.
2. The inbox reply API threads the reply itself and is idempotent on `Idempotency-Key`: the same key twice sent one email.
3. A reply to Cuso's reply joins the same Resend thread by its headers, with no plus-address.
4. Labels can be created, added, read, removed and deleted.
5. A sent draft starts an outbound thread, and the reply joins it. The two traps above come from this check.

It also showed why 0093's threading had to go: Resend replaces the `Message-ID` Core set, so replies could never match it.

## Considered options

- **Keep the database copy (status quo).** Rejected. It duplicates what Resend already stores, so the two can drift. Its threading needs two workarounds, the plus-address token and our own `Message-ID`, and the second never worked.
- **A tiny receipt table.** Store each email id on receipt and process it in the background, with a cron for retries. Rejected: it keeps a queue we own, with its states and cron, to do what Resend's retries already do for about 28 hours.
- **Unread in Resend as the queue.** A cron lists unread threads and marks each read when done. Rejected: polling spends the shared 10-requests-a-second budget on every run, read state is per thread and not per email, and anyone opening the thread in Resend's dashboard would mark mail read before Core saw it.
- **Webhook retries (chosen).** Nothing to store or poll. Resend retries with backoff and shows each failed delivery, which ops can replay. What Core must make safe is a repeated delivery, which the dedup above covers.
- **Listen to both `email.received` and `inbox.email.received`.** Rejected: each email would arrive twice, and only the inbox event names the thread.
- **Outcomes in a status column.** Rejected: a label is visible where the mail is, in Resend, and needs no table.

## Consequences

- SOKD-735 switches Core: the slim table, the new event, the reply API, Redis caps, labels, and `CUSO_EMAIL_INBOX_ID`.
- SOKD-735 also deletes the signed Reply-To (`reply-token.ts`), `CUSO_EMAIL_REPLY_DOMAIN`, `CUSO_EMAIL_REPLY_SECRET`, and the inbound retry job. `/sync/cuso-email-inbound` stays, for the asks only. SOKD-736 drops `cuso_email_message` and its enums.
- An email that fails for the whole 28 hours is lost to Core. It keeps its `gave-up` label, the error log, and the failed delivery in Resend, which can be replayed.
- Resend's thread grouping is not documented. The spike confirmed it live, and a change there would split or merge Email threads.
- `inbox.email.received` events have no guaranteed order. Creating a thread row and picking its root message stay race-safe, as they are today.
- Moving to `cmo.xyz` (SOKD-719) took only the env switch. Production turned email on directly with the `cuso@cmo.xyz` inbox on 2026-12-11, so no production thread lives in the `sandbox.cmo.xyz` inbox and Core accepts one inbox id. A later address move would need Core to accept both inbox ids for a while.

## Open point

- **`Auto-Submitted` on Cuso's replies: set by Core; delivery unconfirmed.** The API does not show outbound headers, and the docs allow custom headers. "Show original" on "Re: entry strategy" will confirm it. If Resend strips it, other mail systems' auto-replies may answer Cuso, and only the inbound loop guards stop a loop. This does not block SOKD-735.
