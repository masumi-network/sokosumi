# 04: Manage the Mailbox roster

**What to build:** Workspace owners and admins add members to a Mailbox with Read or Read and reply, change the level and remove them, in the app. The roster table, predicate and exit cleanup already exist from 02.

**Blocked by:** 02.

**Status:** ready-for-agent

**Migration:** no. **Outside settings:** none.

## Done means

- [ ] `GET`, `PUT` and `DELETE /mailboxes/{id}/members[/{userId}]` for managers (spec "access design"). `PUT` only for verified Organization members, idempotent. A grant locks the person's `Member` row and the live Mailbox row in its transaction.
- [ ] Managing never grants reading; a manager who adds themselves is logged like any grant.
- [ ] Web: roster screen for managers; non-managers see only their own Mailboxes.
- [ ] Roster changes logged with the acting person's id.

## Test plan

- Route tests: non-manager refused, non-member grant refused, level change, removal then read (404).
- `*.postgres.test.ts`: a grant racing an Organization exit leaves no row; concurrent grant and downgrade end in one row.
- One `verify-sokosumi` journey: admin adds a member, member sees the Mailbox, admin removes them, the next load shows no access.
