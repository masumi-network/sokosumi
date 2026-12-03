# PR 2 spec: hire listed x402 agents as Jobs

> **Status:** implemented by SOKD-588. Substrate:
> [ADR 0001](../../adr/0001-x402-evm-payment-rail.md).
>
> **Correction.** The 2026-08-11 version of this spec planned
> `Job.paymentRail`, a `JobX402Payment` table with a sign lease, charge before
> sign, and synchronous refunds for a documented node refusal. SOKD-588
> replaced that design. Core now signs first and debits only after a verified
> signature, so a failure before the debit charges nothing and no refund path
> is needed. The rail is `Job.jobType = X402`, not a new `paymentRail` column.
> The earlier plan was correct for charge-then-sign. Signing first removes the
> state that needed a lease, a fence and a refund lever.

## 1. Scope

Core lets an agent or a person hire an x402 agent that public
`GET /v1/agents?kind=x402` lists. Core calls the resource, has the node sign
the payment, replays the call, and records the answer as a Job.
`buildAvailableAgentWhereClause` stays Cardano MIP-003. Escrow paths are
unchanged. Web `/agents` does not hire (SOK-805 remainder).

| Route                            | Caller                                                              | Payer                                                      |
| -------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------- |
| `POST /v1/agents/{id}/x402-jobs` | A person's API key or session. Coworker keys and Soko Bots get 403. | The key owner, or the org that `X-Organization-Slug` names |
| `POST /v1/tasks/{id}/x402-jobs`  | A Coworker key or personal Soko Bot that collaborates on the Task.  | The Task owner, or the Task org                            |

The body holds `resource` (https only), `method` (`GET` or `POST`, default
`POST`), optional `query` and `body`, `idempotencyKey`, `maxCredits`, `name`
and `projectId`. The Task route takes `agentId` in the body and no
`projectId`. Without a `name`, Core generates one as for other Jobs. A
`projectId` must name a Project of the payer's workspace.

On the Task route, any `X-Context-*` header returns 403 for every actor.
Project and workspace Soko Bots return 403: they have no Task collaboration
rule yet.

A 200 or 201 answers `{ job, quotedCredits, chargedCredits, httpStatus,
contentType, result }`. On a repeat, both credit fields hold the stored
charge, and `httpStatus` and `contentType` are null.

## 2. Schema

- `JobType.X402`. An x402 Job has no `agentJobId` from a MIP-003 start, so
  `agentJobId` is the Job id.
- `Job.x402IdempotencyKey String? @unique`. The value is
  `task:<taskId>:<key>`, `org:<organizationId>:<key>` when an Organization
  pays, or `user:<userId>:<key>`. Two members of one Organization that send
  the same key get one Job and one debit.
- No `JobX402Payment` table, no `REFUNDED` status, no sign lease and no stored
  signed header.

## 3. Flow

1. Auth and payer.
2. Idempotency lookup. A repeat with the same key returns the existing Job
   with 200. The same key on another agent returns 409 `x402_job_key_reused`.
   Then admission, else 429 with nothing charged:
   - 30 new hires per payer per minute, in Core's Redis counter. Without
     Redis this budget is off: Core logs a warning and continues, as its
     other Redis budgets do.
   - At most 3 hires of one payer and 20 hires in total run at once in one
     process (`X402_JOB_IN_FLIGHT_PER_PAYER`, `X402_JOB_IN_FLIGHT_TOTAL`).
     These caps need no Redis. They are per process, so N instances allow N
     times as many.
3. Balance floor: the payer must hold at least 1 cent before any outbound
   call. The registered fixed price is a ceiling (a 402 may ask less), so it
   is not a floor. Then the unpaid call to the resource through `ssrfSafeFetch`, redirects manual,
   10 s and 256 KiB. Anything but a 402 returns 422.
4. Normalize and verify the 402:
   - the resource must equal a `resource` of one of the agent's payment
     sources, and the 402's `resource.url`, when present, must match too;
   - only x402 v2, scheme `exact`, USDC on Base and the trusted EIP-712
     domain pass.
5. Price. A fixed demand above the registered price returns 422. Core
   prices the demand first. A dynamic price without `maxCredits` returns 400
   `x402_max_credits_required` with `quotedCredits`. A price above
   `maxCredits` returns 400 with `quotedCredits`.
6. Balance preflight in a serializable read, with the Task collaboration
   check again on the Task route. On the Task route each serializable read
   compares the Task's owner, organization and workspace with the ones read
   at the start. A change returns 409 `concurrency_conflict` and charges 0.
7. `payX402` with `TASK_X402_SIGN_REQUEST_TIMEOUT_MS`.
8. `verifySignedX402` against the narrowed demand.
9. One serializable transaction. It first locks FOR SHARE, in this order,
   the Task (Task route), the payer's Organization membership (an
   Organization payer) and the Project (when sent). Then it repeats the
   checks of step 6: the payer, the seat, the Project's workspace, the CMO
   rule and the balance. A Task move or a membership removal that commits
   before the lock makes the serializable read fail; the retry answers 409
   or 403 and charges 0. One that starts after the lock waits until the
   debit commits, so the old payer pays once, before the change. The CMO
   marker is a Soko Bot row, not a locked row: a CMO change that races the
   debit falls under serializable order only. Then `spend` with `job_hire` and `in_full`, the
   Job with `JobType.X402` and an `INITIATED` event whose input holds the
   request and the verified terms, the idempotency key, and the same
   `jobCount` and side effects as `createPaidJob`.
10. Replay the call with the signed header: https only, 60 s and 1 MiB.
11. Write a `COMPLETED` event with the body, or a `FAILED` event with
    `{"kind":"replay_failed","httpStatus":<status|null>}`. Before the write,
    Core replaces exact text copies of the signed header value, the
    signature and the nonce in the body with `[redacted]` (with or without
    `0x`, any case, JSON-escaped slashes). An encoded or split copy is not
    caught. Response headers are never stored. The returned `contentType`
    is the media type only (`type/subtype`, lowercase, no parameters), or
    null when the header is not a plain media type or holds a secret.
    One transaction writes the terminal event. Its first statement locks
    the Job row. Later statements each get a fresh snapshot: they check for
    a terminal event, then read the database clock and insert. At 30 s or
    less before the 5-minute mark, or later, the insert writes `FAILED`
    `{"kind":"timeout",...}`, never `COMPLETED`.
    A `COMPLETED` write runs in its own transaction with a 10 s
    `statement_timeout` and `lock_timeout`, so it commits before the
    5-minute mark even when it waits after the clock read (for example on
    a History row in a trigger). A `COMPLETED` write that runs past that
    bound becomes `FAILED` `{"kind":"timeout",...}`. So a Job a reader saw
    as `failed` never turns `completed`. A Job that has a terminal event
    gets no second one. The hire returns the event that was recorded. A
    2xx body with a NUL character, or a `COMPLETED` write that fails for
    another reason, becomes `FAILED` `{"kind":"unsupported_result",...}`.
    The `FAILED` write has the same 10 s bound. If it also runs past the
    bound, it is not retried: the Job stays `INITIATED` and reads `failed`
    through the 5-minute rule below. The hire still answers 201 with
    `failed` `{"kind":"timeout",...}`, the status readers will see.

A Job still `INITIATED` 5 minutes after its creation reads as `failed`: on a
repeat, on `GET /v1/jobs/{id}` and in History (`compute_history_job_status`).
The debit stands. Sentry gets fixed kinds and the node's numeric status
only, never the node's text.

## 4. No refunds

| Outcome                                           | Answer                         | Charge            |
| ------------------------------------------------- | ------------------------------ | ----------------- |
| Any failure in steps 1 to 6                       | 4xx or 502                     | 0, no Job         |
| Node refusal                                      | 502 `x402_pay_refused`         | 0, no Job         |
| Sign timeout, transport error or malformed answer | 502 `x402_pay_outcome_unknown` | 0, no Job         |
| Signed header fails verification                  | 502 `x402_pay_outcome_unknown` | 0, no Job         |
| Lost race or shortfall after signing              | The winner's Job, or the error | 0, header dropped |
| Replay fails after the debit                      | 201, Job `failed`              | Debit stands      |
| Answer cannot be stored                           | 201, Job `failed`              | Debit stands      |
| Answer arrives at the 5-minute deadline           | 201, Job `failed` `timeout`    | Debit stands      |
| Process stops before the terminal event           | Job `failed` after 5 minutes   | Debit stands      |

A dropped header can still be settled by whoever holds it. Core never stores,
logs or returns it, so only the node and the resource server saw it. Core
adds no refund lever and no reconciler.

Two concurrent retries with one key can both have the node sign. Only one
debits and replays; the other header is dropped and no USDC moves for it
unless its holder settles it.

**Threat model of the stored answer.** "Core never stores or returns the
signed header" covers exact copies only. The resource server answers after
the debit, and it holds the signed header anyway. Core replaces exact text
copies of the header, its signature and its nonce in the answer. An
encoded or split copy is stored and returned as it is, so a reader of the
Job can see an EIP-3009 authorization. That is an accepted residual risk: a
leaked authorization can only pay `payTo` the debited amount, once, before
`validBefore`.

## 5. Limits

Request body 64 KiB. Methods `GET` and `POST`. Unpaid call 10 s and 256 KiB.
Replay 60 s and 1 MiB.

## 6. Operator prerequisites

- A `CreditCost` row for `eip155:8453` USDC
  with the lowercase CAIP-19 unit
  `eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913`.
- The node's `X402Network` for Base enabled, and the Soko key's
  `ChainIdLimit` covering `eip155:8453`.
- A funded Purchasing wallet on Base with native gas and USDC that the Soko
  key can reach.
- When the Soko key is `usageLimited`, usage credits for
  `eip155:8453:<USDC address>` (masumi ADR 0016).

## 7. Known limits

- The split database layout refuses x402 hires until ticket 29, because the
  PR 1 catalog read `findListedX402Agent` uses the shared client.
- The in-flight caps are per process (step 2). Without Redis only they and
  the balance floor bound the outbound calls.
- `GET /v1/jobs?status=FAILED` lists an x402 Job with no terminal event
  that is older than 5 minutes, as the detail read shows it `failed`. Such a
  Job matches no other status filter.
- The CLI and MCP map both routes as `false` (payments).

## 8. Tests

`apps/core/src/services/x402-job.postgres.test.ts` drives both real routes
against Postgres. It stubs only the node (`payX402`) and the resource HTTP
(`ssrfSafeFetch`). Cases: each payer with one debit and an idempotent repeat,
verify drift, node refusal and sign ambiguity, failed replay, a same-key race,
dynamic price without or above `maxCredits`, and a Coworker key on the person
route. `x402-job-guards.postgres.test.ts` adds: a NUL answer, an answer that
echoes the header, signature and nonce, an interrupted hire after 5 minutes,
a plain http resource, a Soko Bot with an `X-Context-*` header, a payer change
mid-hire, the hire budget and the balance floor, a name and a Project, what
reaches Sentry, a Content-Type that carries the header or the nonce, an
answer at the deadline, one Organization key from two members, and the
in-flight cap. `x402-job-payer.postgres.test.ts` races the debit with a Task
move and with a membership removal, in both commit orders.
