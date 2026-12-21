# 01: Route inbound mail by Resend inbox id

**What to build:** a prefactor. The inbound webhook verifies the signature whether or not Cuso email is on, then routes `inbox.email.received` by inbox id: Cuso's id to his handler, unchanged; every other id dropped as today. The Mailbox branch exists but finds no Mailbox yet. Cuso's behaviour does not change.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

**Migration:** no. **Outside settings:** owner check only (below); no production change.

## Done means

- [ ] The signature check runs before the Cuso-off early return. With Cuso email off and the secret set, a valid event answers 200 `received: true`; with no secret it answers `received: false` as today.
- [ ] A dispatcher picks the handler by inbox id. Cuso's handler, labels, tables and env are not edited.
- [ ] The Resend client functions Mailboxes need (create inbox, delete inbox, list threads, get thread) are written against the SDK types, unused by production code until ticket 02. If the SDK lacks one, the ticket says so instead of hand-rolling HTTP.
- [ ] Owner check, written up in the PR, run by the owner with a non-production Resend key: an inbox-scoped thread read with another inbox's thread id answers 404; the inbox create payload (address, `from_name`) and idempotency; whether deleting an inbox deletes its mail (spec Q4).

## Test plan

- Cuso's existing inbound route and service tests pass unchanged.
- New route tests with the signed-event helper: Cuso id goes to Cuso's handler; unknown id answers 200 and calls nothing; Cuso off plus a valid signature answers 200 without reading mail; bad signature answers 401.
