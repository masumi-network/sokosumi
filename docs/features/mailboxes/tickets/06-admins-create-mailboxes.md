# 06: Admins create Mailboxes in the app, with a cap

**What to build:** a gated Workspace owner or admin creates a Mailbox by choosing an address on `cmo.xyz` and a display name. Core creates the Resend inbox. A Workspace has at most a fixed number of Mailboxes.

**Blocked by:** 04, and the owner's answer to Q1 if creation opens beyond staff.

**Status:** ready-for-agent

**Migration:** no (`state` and `closedAt` land in 02). **Outside settings:** none per Mailbox; `MAILBOX_DOMAIN` stays unset on preview and preprod before this merges.

## Done means

- [ ] `POST /mailboxes` with `{ localPart, displayName }` as the spec's "Provisioning": failed attempts rate-limited before availability checks; reserved, taken and provider conflicts all answer "address unavailable"; cap under a Workspace lock; `PROVISIONING` row; creator on the roster with `reply`.
- [ ] Resend inbox created once, forwarding off, under a Redis lock on the row. The `PROVISIONING` row is only a claim against a double create; Core never adopts an existing inbox by address. A refused create deletes the row ("address unavailable"); a lost or timed-out response leaves `PROVISIONING` for operator reconciliation (`mailbox-register.mts --reconcile`, reason in `registrationReason`), and the Workspace gets no access automatically. Before activation Core reads the inbox back and requires forwarding off and empty agent settings; `ACTIVE` only through a conditional update from `PROVISIONING`; a late success on a closing row queues the inbox for deletion.
- [ ] `/sync/mailboxes` added to `apps/core/vercel.json` every 5 minutes, production only, honouring `shouldContinue`, logging `PROVISIONING` rows older than five minutes as needing reconciliation; it never creates or adopts.
- [ ] The 02 operator script stays and shares the checks.
- [ ] Web: create form with fixed `@cmo.xyz`, the cap shown, one error message for unavailable addresses.

## Test plan

- `*.postgres.test.ts`: two concurrent creates at the cap; same address from two Workspaces; an unclaimed pre-existing inbox with history at the requested address (create refused, row deleted, never adopted); a successful create whose response was lost (row stays `PROVISIONING`, sync creates nothing, no access until reconciliation); reconciliation attaching an inbox with forwarding on refused; close during provisioning.
- Route tests: reserved names and Cuso's address give the same answer as a taken one; non-manager; gate off; failed-attempt limit.
