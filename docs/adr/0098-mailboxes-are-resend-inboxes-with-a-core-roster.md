# Mailboxes are Resend Inboxes with a Core roster

- Status: Proposed (not yet accepted by the owner; the code follows it)
- Date: 2026-12-21
- Spec: [Mailboxes](../features/mailboxes/spec.md)

A Mailbox is a shared team address on `cmo.xyz`. Each one is its own Resend Inbox in the same Resend team as Cuso's. Resend keeps the mail, as for Cuso ([ADR 0094](0094-cuso-email-threads-live-in-resend-inboxes.md)). Core keeps slim tables: the address-to-inbox mapping, a per-Mailbox roster, one row per email with its sender check and, for sent ones, who sent it, how far each person has read each thread, who a thread is assigned to and whether it is done, and the team's internal notes. The one inbound webhook routes by Resend inbox id. Who may read is decided by the roster, or by a manager sharing the Mailbox with everyone in the Organization.

## Decisions

1. **One Resend Inbox per Mailbox.** A platform admin creates the address in the app and Core creates the inbox through Resend's API, or a platform admin or the operator script connects an inbox that already exists. Core never adopts an existing inbox by address. A registration that would expose an inbox's earlier mail needs a recorded reason. The alternative, one catch-all inbox for the domain that Core splits by recipient, would put every Workspace's mail in one Resend inbox, so one wrong filter leaks mail between Workspaces and one inbox's limits (100 labels) are shared by all.
2. **Resend stores the mail; Core stores none of its content.** Internal notes, which people write in Sokosumi and which never leave it, are the one text in Core (owner decision, 2026-12-24); Resend has no place for them. No subject, body, outside address or file in Core; of a saved draft it keeps only the id, the writer and a revision. Reads go to Resend through a cache and a Mailbox share of the Resend budget. The alternative, copying mail into Core, makes reads fast and Resend-independent, but duplicates what Resend holds, doubles what deletion must reach, and is what ADR 0094 moved away from.
3. **One webhook, routed by inbox id.** Cuso's configured inbox id is reserved and goes to his path even while Cuso email is off; a live Mailbox's id goes to the Mailbox handler; any other id is dropped. The Mailbox handler never answers 5xx for its own limits, Resend or Redis: it answers 200, recording the email as not checked or not at all. A Postgres failure answers 503, so Resend retries. A second webhook endpoint would need its own secret and still receive both inboxes' events, since Resend sends every inbox event of the team to each endpoint that listens to it.
4. **The roster is the read grant, unless a manager shares the Mailbox with everyone.** A person reads a Mailbox only from a browser session (no API key, OAuth or MCP token, Coworker, bot turn or impersonation), with a verified email, the Mailbox in their active Workspace, a live Organization membership, and a roster row or the Mailbox's `sharedWithEveryone`, checked on every request with nothing cached. Whoever creates or connects names the first roster member. Owners and admins manage the roster and sharing but do not read by default. There is no allowlist; an unset `MAILBOX_DOMAIN` turns the feature off. Making every Mailbox readable by every Workspace member was ruled out; sharing is a choice per Mailbox, off by default.
5. **Mailbox traffic has a ceiling.** Core counts every Resend call made for Mailboxes, pages and retries included, against a Redis window of 3 requests a second. It caps Mailboxes; it reserves nothing for Cuso or other mail, which a team-wide limiter would.
6. **A closed Mailbox's address is never reused; a disconnected one is.** Closing and disconnecting are separate platform-admin actions: close deletes the Resend inbox, Core's email, read, thread and note rows and the cached threads (cached reply targets expire within 10 minutes), and only an admin's own request does so, never a cron. A closed Mailbox keeps its row, without roster or inbox, so its address stays taken and mail meant for the old team never reaches a new one. A platform admin's disconnect, which undoes a registration and leaves the Resend inbox alone, frees both address and inbox so they can be connected again, to any Workspace, with the earlier mail authorized by a recorded reason. The owner decided that disconnect stays this way.
7. **No agent access.** No Soko Bot tool, CLI command or MCP tool reads or sends from a Mailbox in v1, and no bot turn, a personal bot's owner turns included, gets Mailbox content or context. A later bot opt-in is read-only, a shared bot never sends from a Mailbox, and a turn without a role is a guest turn.
8. **People may write to anyone, within caps.** The owner decided on 2026-12-23 that whoever may reply may also write to any address, in a new thread, a forward or added to a reply, without a consent step, through the same Resend account. Caps, `MAILBOX_COMPOSE_ENABLED` and a pause of new emails after a spam report or three failed addresses in 7 days limit the risk to the shared account, whose provider does not allow cold email. A new email is created as a Resend draft and then sent, so a repeat cannot go out twice.

## Considered options

- **A domain per Workspace (`sales@acme.cmo.xyz`).** Removes look-alike addresses between Workspaces, but needs DNS and Resend domain setup per Workspace, which only the owner can do. Rejected for v1; see the spec's Q1.
- **Reusing chat rooms for access.** A Mailbox could hang off a Channel and use its members. Rejected: Channel membership changes for chat reasons (guests, invite links), which would silently change who reads the mail.
- **A separate Resend team for Mailboxes.** Gives Mailboxes their own 10 requests a second and their own reputation. The owner chose the same team and key.

## Consequences

- Mailbox reads depend on Resend being up; a cache softens it but does not remove it.
- A Mailbox flood uses at most 3 of Resend's 10 requests a second and its limits never make the shared webhook answer 5xx (a Postgres failure still does, and for two minutes so does a delivery event whose email Core may not have saved yet); other mail can still use all 10 and slow Mailboxes.
- The webhook route's Cuso-off early return moves behind the signature check, so Mailboxes work while Cuso email is off; a missing secret still answers `received: false`.
- A thread id is shared by every inbox a message reached, so a Mailbox thread is always the pair (inbox, thread).
- Resend's reply goes to the original `Reply-To`, so inbound mail decides who a reply reaches; the reply is bound to the recipients the person saw.
- Deleting a Resend inbox does not delete its received mail, and Resend documents no retention for it: closing a Mailbox removes the mail from Sokosumi, not from Resend (spec Q4).
- Closing or disconnecting a Mailbox deletes its internal notes for good; Resend has no copy.
- Unread state is per person and counts threads, from Core's rows alone.
- No view marks a sender as verified; the thread list carries a thread-wide caution and nothing else.
- An overlapping webhook delivery is answered 503 and a running claim lapses after 5 minutes, so Resend sends the event of an attempt that died again. An email whose webhook fails until Resend stops trying has no row, with no healing sync; it still shows from Resend.
- Resend's thread grouping, which is undocumented, now decides the threads of every Mailbox as well as Cuso's.
