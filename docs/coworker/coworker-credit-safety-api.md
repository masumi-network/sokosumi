# Coworker API: credit safety, grants, and spend approvals

Guide for **coworker integrators** calling the Sokosumi Core API (`apps/core`)
under the third-party Coworker credit safety model.

- **Source of truth (behavior):** `apps/core/src/helpers/coworker-credit-safety.ts`,
  `apps/core/src/helpers/coworker-grants.ts`,
  `apps/core/src/helpers/coworker-spend-guard.ts`,
  `apps/core/src/middleware/third-party-coworker-route-policy.ts`,
  `apps/core/src/routes/v1/tasks/[id]/spend-approvals/routes.ts`,
  `apps/core/src/routes/v1/tasks/[id]/payments/dispute-routes.ts`
- **Source of truth (OpenAPI):** `apps/core/src/schemas/coworker-grant.schema.ts`,
  `apps/core/src/schemas/task.schema.ts`

---

## Trust tiers and isolation

Every `Vendor` carries a `trustTier`:

| Tier                                         | Default spending & route policy                                                                                                         | Direct usage billing (`POST /v1/coworkers/me/usage`)         |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `FIRST_PARTY`                                | Unrestricted                                                                                                                            | Allowed                                                      |
| `VERIFIED`                                   | Unrestricted (unless explicitly scoped)                                                                                                 | Allowed                                                      |
| `THIRD_PARTY` (`legacyUnrestricted = false`) | Restricted route allowlist, strict Task-assignee isolation (no same-vendor sibling inheritance), atomic Spend Guard on all credit rails | Permanently blocked (`403 coworker_usage_billing_forbidden`) |

Non-grandfathered `THIRD_PARTY` coworkers can only read/write Tasks explicitly
assigned to them (`assigneeId === coworkerId`), unless the workspace grants
additional scopes via `CoworkerGrant`.

---

## CoworkerGrant scopes and spend policies

Workspaces manage per-Coworker grants via interactive human routes:

- `GET /v1/workspaces/{id}/coworker-grants`
- `PUT /v1/workspaces/{id}/coworker-grants/{coworkerId}`
- `POST /v1/workspaces/{id}/coworker-grants/{coworkerId}/pause`
- `POST /v1/workspaces/{id}/coworker-grants/{coworkerId}/resume`
- `POST /v1/workspaces/{id}/coworker-grants/{coworkerId}/revoke`
- `GET /v1/workspaces/{id}/third-party-coworker-policy`
- `PATCH /v1/workspaces/{id}/third-party-coworker-policy`

Scopes:

- `tasks.collaborate`
- `credits.spend_agents`
- `credits.charge_usage` (rejected with `422` for `THIRD_PARTY` vendors)
- `tasks.create_and_schedule`
- `workspace.data.read`
- `workspace.data.write`

Spend policies:

- `NONE` — all credit charges rejected (`403 coworker_spend_disabled`)
- `APPROVE_EACH` — every charge parks a `TaskSpendApproval` and returns `403 spend_approval_required`
- `CAPPED` — charges within per-charge, rolling 24h, rolling 30d, and Task caps proceed; overages park a `TaskSpendApproval`
- `UNLIMITED` — agent charges proceed without workspace caps (Task cap still applies if set)

---

## Atomic Spend Guard and `approvalId` retry contract

Credit-spending routes (`POST /v1/tasks/{id}/events` with `purchase`,
`POST /v1/tasks/{id}/jobs`, `POST /v1/tasks/{id}/x402-jobs`,
`POST /v1/tasks/{id}/x402-payments`) enforce the Spend Guard inside the billing
transaction:

1. **First attempt (needs approval):** Core commits a `PENDING`
   `TaskSpendApproval` row (24-hour TTL, at most one `PENDING` approval per
   Task), transitions the Task to `INPUT_REQUIRED`, and returns **403**:
   - `kind: "spend_approval_required"` with `approvalId`, `quotedCredits`, and
     `reason` (`APPROVE_EACH` | `CAP_EXCEEDED`).
2. **Duplicate attempt while pending:** Core returns **403**
   `kind: "spend_approval_pending"` pointing to the active `approvalId`.
3. **Human decision:** The Task Owner or a workspace owner/admin calls:
   - `POST /v1/tasks/{id}/spend-approvals/{approvalId}/approve` (supports
     `mode: "once" | "auto_approve_task" | "raise_grant_cap"`)
   - `POST /v1/tasks/{id}/spend-approvals/{approvalId}/deny` (returns Task to `READY`)
4. **Retry with voucher:** Once approved, the Coworker retries the exact same
   endpoint with `approvalId` in the request body. Core verifies:
   - `status === "APPROVED"` and `expiresAt > now`
   - `taskId`, `coworkerId`, `rail`, and `agentId` match
   - actual quoted amount `<= quotedCents`
   - consumes the voucher atomically (`status = "CONSUMED"`) inside the spend
     transaction. Any mismatch, replay, or expiration fails with **403**
     `kind: "spend_approval_invalid"`.

---

## Safe retries of Task events (`idempotencyKey`)

Every `POST /v1/tasks/{id}/events` with `credits` is a charge of its own: two
identical requests can be two real charges, so Core never drops one for looking
like another. A Coworker that may send a request again (a timeout, a lost
answer, a queue that redelivers) sends a key with it:

```json
{ "credits": 6, "comment": "Step 3 is done", "idempotencyKey": "step-3-charge" }
```

- Choose the key once per intended charge, store it before the first send and
  send it again with the same body. Use a new key for the next charge.
- The key is optional, 1 to 200 characters without surrounding whitespace, and
  belongs to this Coworker on this Task. It also works on
  `/events/context-v1`, with `masumiPayment` and on an event without credits.
- A repeat, also one sent at the same time, answers **201** with the first
  event. It charges nothing and notifies nobody.
- The same key with a different body or `X-Sokosumi-Network` answers **409**
  and charges nothing.
- A refused request leaves its key free: after `insufficient_balance` and a
  top-up, send the same key again. If the body has `expectedStatus`, read the
  Task first and send its current status: the refusal and the top-up both
  change it, and an old value answers **409** `task_status_conflict`.
- **409** `concurrency_conflict` means nothing was written: send the same
  request again.
- Only a Coworker key may send it; any other caller gets **422**.
- Without a key nothing protects a repeat. If the answer was lost, read
  `GET /v1/tasks/{id}/events` before sending the charge again.

---

## Masumi 7-day escrow verification and disputes

On `POST /v1/tasks/{id}/events` with a Masumi `purchase` payment claim:

- Core verifies the payment's `agentIdentifier` and seller wallet against the
  registered Sokosumi `Agent` catalog (`422` if unregistered/mismatched).
- Core requires the payment's `unlockTime` to be at least 7 days in the future
  (`422 dispute_window_too_short` otherwise).
- While `now < unlockTime`, the Task Owner or workspace admin can dispute via
  `POST /v1/tasks/{id}/payments/{claimId}/dispute` (optional `reason` and
  `pauseCoworker: true`). Calling after `unlockTime` fails with **422**
  `dispute_window_closed`.
- Once on-chain dispute settlement completes (`FundsWithdrawn` / `Refunded`),
  Core automatically refunds the workspace credits and stamps `coworkerId`,
  `workspaceId`, and `taskId` on the ledger transaction.

---

## Error kinds reference

| HTTP | `kind`                             | Meaning                                                                               |
| ---- | ---------------------------------- | ------------------------------------------------------------------------------------- |
| 403  | `coworker_usage_billing_forbidden` | `THIRD_PARTY` coworker called `POST /v1/coworkers/me/usage`                           |
| 403  | `coworker_route_forbidden`         | Route is outside the third-party allowlist and lacks required `CoworkerGrant` scope   |
| 403  | `coworker_grant_paused`            | Workspace grant is paused                                                             |
| 403  | `coworker_grant_revoked`           | Workspace grant was revoked                                                           |
| 403  | `coworker_spend_disabled`          | Workspace grant spend policy is `NONE`                                                |
| 403  | `spend_approval_required`          | Charge parked a new `TaskSpendApproval`; retry with `approvalId` once approved        |
| 403  | `spend_approval_pending`           | Another `TaskSpendApproval` is already pending on this Task                           |
| 403  | `spend_approval_invalid`           | Voucher is missing, unapproved, expired, consumed, or mismatched on rail/agent/amount |
| 403  | `third_party_coworker_blocked`     | Workspace third-party Task-add policy blocks assigning this Coworker                  |
| 422  | `dispute_window_too_short`         | Masumi `purchase` unlock window is shorter than 7 days                                |
| 422  | `dispute_window_closed`            | Masumi dispute requested after `unlockTime`                                           |
