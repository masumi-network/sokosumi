# Mailboxes are Resend Inboxes with a Core roster

- Status: Proposed (draft for the owner; not accepted)
- Date: 2026-12-21
- Spec: [Mailboxes](../features/mailboxes/spec.md)

A Mailbox is a shared team address on `cmo.xyz`. Each one is its own Resend Inbox in the same Resend team as Cuso's. Resend keeps the mail, as for Cuso ([ADR 0094](0094-cuso-email-threads-live-in-resend-inboxes.md)). Core keeps three slim tables: the address-to-inbox mapping, a per-Mailbox roster, and one row per email with its sender check and, for replies, who sent it. The one inbound webhook routes by Resend inbox id. Who may read is decided only by the roster, never by Workspace membership alone.

## Decisions

1. **One Resend Inbox per Mailbox, created by Core.** Admins create addresses in the app; Core creates the inbox through Resend's API. The alternative, one catch-all inbox for the domain that Core splits by recipient, would put every Workspace's mail in one Resend inbox, so one wrong filter leaks mail between Workspaces and one inbox's limits (100 labels) are shared by all.
2. **Resend stores the mail; Core stores no content.** No subject, body, outside address or file in Core. Reads go to Resend through a cache and a Mailbox share of the Resend budget. The alternative, copying mail into Core, makes reads fast and Resend-independent, but duplicates what Resend holds, doubles what deletion must reach, and is what ADR 0094 moved away from.
3. **One webhook, routed by inbox id.** Cuso's inbox id goes to his handler unchanged, an active Mailbox's id to the Mailbox handler, any other id is dropped. A second webhook endpoint would need its own secret and still receive both inboxes' events, since Resend sends every inbox event of the team to each endpoint that listens to it.
4. **The roster is the only read grant.** A person reads a Mailbox only with a roster row, a live Organization membership and the feature gate, checked on every request with nothing cached. Owners and admins manage the roster but do not read by default. The alternative, "every Workspace member reads", is simpler but makes a shared address as open as the Workspace, which the owner ruled out.
5. **Mailbox traffic has its own budget.** Core counts every Resend call made for Mailboxes against a Redis window of 3 requests a second. Cuso and other mail never take from it, so Mailboxes cannot starve them.
6. **Addresses are never reused.** A closed Mailbox keeps its row, without roster or inbox, so its address stays taken and mail meant for the old team never reaches a new one.
7. **No agent access.** No Soko Bot tool, CLI command or MCP tool reads or sends from a Mailbox in v1. A later bot opt-in is read-only, a shared bot never sends from a Mailbox, and a turn without a role is a guest turn.

## Considered options

- **A domain per Workspace (`sales@acme.cmo.xyz`).** Removes look-alike addresses between Workspaces, but needs DNS and Resend domain setup per Workspace, which only the owner can do. Rejected for v1; see the spec's Q1.
- **Reusing chat rooms for access.** A Mailbox could hang off a Channel and use its members. Rejected: Channel membership changes for chat reasons (guests, invite links), which would silently change who reads the mail.
- **A separate Resend team for Mailboxes.** Gives Mailboxes their own 10 requests a second and their own reputation. The owner chose the same team and key.

## Consequences

- Mailbox reads depend on Resend being up; a cache softens it but does not remove it.
- A Mailbox flood cannot starve Cuso, but a newsletter burst can still slow Mailboxes.
- The webhook route's Cuso-off early return moves behind the signature check, since Mailboxes work while Cuso email is off.
- Resend's thread grouping, which is undocumented, now decides the threads of every Mailbox as well as Cuso's.
