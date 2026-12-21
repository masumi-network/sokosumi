# 06: Admins create Mailboxes in the app, with a cap

**What to build:** a gated Workspace owner or admin creates a Mailbox by choosing an address on `cmo.xyz` and a display name. Core creates the Resend inbox. A Workspace has at most a fixed number of Mailboxes.

**Blocked by:** 04, and the owner's answer to Q1 if creation opens beyond staff.

**Status:** ready-for-agent

**Migration:** no (`state` and `closedAt` land in 02). **Outside settings:** none per Mailbox; `MAILBOX_DOMAIN` stays unset on preview and preprod before this merges.

## Done means

- [ ] `POST /mailboxes` with `{ localPart, displayName }` as the spec's "Provisioning": failed attempts rate-limited before availability checks; reserved, taken and provider conflicts all answer "address unavailable"; cap under a Workspace lock; `PROVISIONING` row; creator on the roster with `reply`.
- [ ] Resend inbox created with forwarding off under a Redis lock on the row. Create takes no idempotency key and returns only `{ object, id }`, so the `PROVISIONING` row is the claim and a retry first looks the address up among the team's inboxes and adopts a match; agent settings stay empty; `ACTIVE` only through a conditional update from `PROVISIONING`; a late success on a closing row queues the inbox for deletion.
- [ ] `/sync/mailboxes` added to `apps/core/vercel.json` every 5 minutes, production only, honouring `shouldContinue`, finishing `PROVISIONING` rows older than five minutes by the same look-up, adopt or create.
- [ ] The 02 operator script stays and shares the checks.
- [ ] Web: create form with fixed `@cmo.xyz`, the cap shown, one error message for unavailable addresses.

## Test plan

- `*.postgres.test.ts`: two concurrent creates at the cap; same address from two Workspaces; crash after the Resend create then sync adopts the inbox, never creating a second; close during provisioning.
- Route tests: reserved names and Cuso's address give the same answer as a taken one; non-manager; gate off; failed-attempt limit.
