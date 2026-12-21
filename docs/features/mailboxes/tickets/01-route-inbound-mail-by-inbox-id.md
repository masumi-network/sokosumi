# 01: Route inbound mail by Resend inbox id

**What to build:** a prefactor. The inbound webhook routes `inbox.email.received` by inbox id. Cuso's configured id is reserved and goes to his path, even while Cuso email is off. Every other id is dropped as today; the Mailbox branch exists but finds no Mailbox yet. Cuso's service does not change.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

**Migration:** no. **Outside settings:** the owner check below, with a non-production Resend key; no production change.

## Done means

- [ ] Missing `RESEND_INBOUND_WEBHOOK_SECRET`: 200 `received: false` with today's warning.
- [ ] Secret set: the signature is verified first (401 on failure). Then, in order and terminal: Cuso's configured id goes to Cuso's path (with `CUSO_EMAIL_FROM` unset it answers 200 `received: false` and warns, as today); other ids go to the Mailbox dispatcher, which drops them for now. No Mailbox lookup runs for Cuso's id. Claim, last-attempt and settlement behaviour for Cuso stays as it is.
- [ ] The route's OpenAPI description says the above.
- [ ] Resend client functions written against the SDK types and unused until 02: get inbox, create inbox, delete inbox, list threads, get thread, streaming attachment download. If the SDK lacks one, the PR says so instead of hand-rolling HTTP.
- [x] Owner check (done 2026-12-21 on a sandbox domain, no production inbox; results in the spec's "Owner check results"): (1) does `inbox.email.received` carry the sender (`from`)? (2) an inbox-scoped thread read with another inbox's thread id answers 404; (3) one message sent to Cuso's inbox and a test inbox: one email id or two? (4) what the inbox reply API sends to when the email has `Reply-To`, `CC` or several recipients, and whether it accepts explicit recipients; (5) inbox create payload, `from_name`, idempotency, and whether the inbox agent and forwarding can be read and set through the API; (6) whether deleting an inbox deletes its mail, and Resend's retention for inbox mail (Q4); (7) Cuso's configured id resolves to `cuso@cmo.xyz`. Answers: (1) yes per Resend docs, not seen live; (2) yes, 404 live; (3) two email ids, one shared thread id; (4) reply goes to `Reply-To`, else `From`, no explicit recipients, only `cc`, `bcc`, reply-all; (5) create returns `{ object, id }`, no idempotency key, agent settings readable and empty by default; (6) deleting an inbox keeps received mail readable by id, no documented retention; (7) the inbox exists.
- [ ] Owner compare still open: production `CUSO_EMAIL_INBOX_ID` equals the id of `cuso@cmo.xyz`.

## Test plan

- Split the `it.each` in `inbound.test.ts` that covers the three unset variables: the missing-secret case keeps its assertions; `CUSO_EMAIL_FROM` unset and `CUSO_EMAIL_INBOX_ID` unset get their own cases with a signed event (verified, Cuso not handled, nothing read). The Cuso service tests pass unchanged.
- New cases with the signed-event helper: Cuso id, unknown id, outbound, bad signature; a dual-recipient fixture and a Cuso-plus-Mailbox fixture, each asserting zero calls to the other handler.
