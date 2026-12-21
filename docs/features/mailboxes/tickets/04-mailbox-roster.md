# 04: The Mailbox roster

**What to build:** admins put Workspace members on a Mailbox with Read or Read and reply, and take them off. Only roster members read. Removal and Organization exit end access at once.

**Blocked by:** 02.

**Status:** ready-for-agent

**Migration:** yes, owner's word needed. Adds `mailbox_member`, shaped like `chat_room_user_member` (`access` with a CHECK of `read` or `reply`).

**Outside settings:** none.

## Done means

- [ ] `GET`, `PUT` and `DELETE /mailboxes/{id}/members[/{userId}]` for gated owners and admins. `PUT` only for Organization members; idempotent.
- [ ] The shared access check now requires gate, Organization membership and a roster row; admins no longer read without a row. The 02 operator script takes a first roster member.
- [ ] Organization exit deletes the person's Mailbox roster rows in the same transaction as the chat revocation.
- [ ] Web: roster screen for admins (add member, level, remove), and the Mailbox list shows only rostered Mailboxes to non-admins.
- [ ] Roster changes logged with the acting admin.

## Test plan

- Route tests: read with and without a row, admin without a row (404 on threads), `PUT` for a non-member (400), level change.
- `*.postgres.test.ts`, following `chat-room-organization-exit.test.ts`: exit removes rows; a request after removal is refused; removal racing a read.
- One `verify-sokosumi` journey: admin adds a member, member sees the Mailbox, admin removes them, the next load shows no access.
