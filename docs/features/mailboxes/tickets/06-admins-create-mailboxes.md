# 06: Admins create Mailboxes in the app, with a cap

**What to build:** a gated Workspace owner or admin creates a Mailbox by choosing an address on `cmo.xyz` and a display name. Core creates the Resend inbox. A Workspace has at most a fixed number of Mailboxes.

**Blocked by:** 04 (the creator joins the roster).

**Status:** ready-for-agent

**Migration:** no (`state` lands in 02). **Outside settings:** none per Mailbox once `MAILBOX_DOMAIN` is set; the domain's receiving setup already exists for Cuso.

## Done means

- [ ] `POST /mailboxes` with `{ localPart, displayName }`: local-part syntax, reserved list, address free (closed tombstones count), cap `MAILBOXES_PER_WORKSPACE` counted under a Workspace lock, per-user creation rate limit. Row as `PROVISIONING`, creator on the roster with `reply`.
- [ ] Resend inbox create with `from_name` and an idempotency key from the row id; store the id, `ACTIVE`, invalidate the routing cache. A Resend refusal deletes the row and names the reason.
- [ ] The sync job finishes `PROVISIONING` rows older than a few minutes with the same key.
- [ ] The 02 operator script stays for inboxes made in the Resend dashboard and shares the same checks.
- [ ] Web: create form with fixed `@cmo.xyz`, the cap and errors (taken, reserved, cap reached).

## Test plan

- `*.postgres.test.ts`: two concurrent creates at the cap (one wins); same address from two Workspaces (one wins); crash after the row then retry finishes with one inbox.
- Route tests: reserved names, Cuso's address, non-admin, gate off, rate limit.
