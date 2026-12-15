# ADR 0001: x402/EVM payment rail as a sibling of Cardano escrow

- Status: Accepted
- Date: 2026-07-28 (proposed); 2026-08-11 (accepted)
- Deciders: sokosumi core team
- Technical story: follow-up phase to the Masumi payment-node V2 migration
  (PR #3440), which cut the sockets this rail plugs into.

PR 1 (`TaskX402Payment`) is on main. PR 2 shipped as SOKD-588:
`POST /v1/agents/{id}/x402-jobs` and `POST /v1/tasks/{id}/x402-jobs`. Spec:
[`PR2-SPEC.md`](../wayfinder/x402-evm/PR2-SPEC.md).

**Amendment (SOKD-588).** PR 2 does not follow Decisions 2, 3 and 4 or the
PR 2 refund bullets below. Those parts planned charge then sign, a
`paymentRail` column, a `JobX402Payment` table and refunds. The shipped
design is:

- **Sign first.** Core verifies the 402, checks the balance, has the node
  sign, and verifies the signed header. Only then does one serializable
  transaction debit the credits and create the Job.
- **No refunds.** A failure before the debit charges nothing and creates no
  Job. After the debit the charge stands, also when the replay fails. There
  is no `REFUNDED` status, no refund lever and no `EXPIRED_UNUSED`
  reconciler for x402 Jobs.
  Amended 2026-12-09: when the payment node reports a Job's payment as never
  settled (its authorization expired unused), a sync refunds the debit and
  sets `Job.x402UnsettledAt`. Sokosumi paid nothing, so the charge goes back.
- **`JobType.X402`** marks the rail, with `Job.x402IdempotencyKey` for
  idempotency. There is no `paymentRail` column and no `JobX402Payment`
  table.
- Core never stores, logs or returns an exact copy of the signed header.
  It replaces exact text copies of the header value, the signature and the
  nonce in the stored answer, returns only `type/subtype` as the
  Content-Type, and calls only https resources. The rule covers exact
  copies only. An encoded or split copy in the resource's answer is stored
  and returned as it is. That is an accepted residual risk: a leaked
  EIP-3009 authorization can only pay `payTo` the debited amount, once.
- The debit transaction locks the Task, the payer's membership and the
  Project, then checks the payer again. Admission caps hires per minute
  (Redis, fails open) and in flight (per process). Two retries can both
  sign; one header is dropped. An answer at the 5-minute deadline is
  `FAILED` `timeout`. Details: PR2-SPEC sections 3, 4 and 7.
- A charged Job never stays `processing`: an answer that cannot be stored is
  `FAILED` `unsupported_result`, and a Job still `INITIATED` after 5 minutes
  reads as `failed`. The debit stands in both cases.

The earlier text stays below as the record of the charge-then-sign design.
It was correct for that design. Signing first removed the reason for the
lease, the fence and the refund lever.

## Spent

- **Wayfinder MAP / PR1-SPEC** (archived 2026-09-17). Unique PR 1 facts live
  in Decision 3, Decision 8, and the refund policy. Do not restore those
  files as the implementer surface.
- **NODE-QUESTIONS.md** (dropped 2026-09-14, #4553). Ticket-011 node answers
  live in this ADR (Decision 4 and Context). Do not restore the draft.
- **Masumi ADR 0016** (2026-08-28). The node removed `GET /x402/budgets` and
  the `x402.budget` rail check. The spend cap is key usage credits
  (`eip155:<chainId>:<asset>`, gated by `usageLimited`); wallet access is an
  `ApiKeyX402WalletScope` grant. Decision 6 is the restated live gate.
- **ADR 0024** (2026-09-13). Web `/agents` is a browse catalog again. App
  Hire stays off (SOK-805 remainder / ADR 0006). Pay stays coworker +
  assigned task.

## Context

Sokosumi buys agent work through the Masumi payment node. Today every paid
job runs on the Cardano escrow rail (Web3CardanoV1/V2): funds lock in a smart
contract, the seller submits a result hash, and disputes/refunds resolve
on-chain. The payment node has since shipped an x402 rail: HTTP-402
pay-per-call on EVM chains, where the node signs an `X-PAYMENT` header and the
buyer replays the original request with it. The V2 registry already describes
x402 agents (`X402` manifests and `OpenApi` entries with EVM payment sources),
and sokosumi already ingests them. They appear on public `GET /v1/agents` as
`kind: "x402"` next to Cardano hire items (`kind: "cardano"`). There is no
`/v1/agents/x402`. Web `/agents` restored Agent catalog browse (ADR-0024);
app Hire stays off (SOK-805 remainder). Paying an x402 agent stays coworker

- assigned task.

The two rails differ structurally, not just by network:

- **Escrow** is asynchronous and stateful: a purchase row advances through
  FundsLocked → ResultSubmitted → Withdrawn (or refund states), and the buyer
  can recover funds when a seller never delivers.
- **x402** is synchronous and terminal: call the resource, receive a 402 with
  payment requirements, have the node sign a payment, replay the call, and
  the HTTP response _is_ the result. The buyer node's OUTBOUND attempt
  lifecycle terminates at `Verified` (or `Failed`) once the payment is
  signed; settlement to `Settled` is the receiving side's concern. There is
  no escrow, no result hash, and no on-chain refund path.
  **Confirmed (ticket 011):** the pinned spec exposes a flat five-value
  `X402PaymentAttempt.status` (`PaymentRequired | Verified | Settled | Failed
  | Replayed`), but for an OUTBOUND attempt the lifecycle terminates at
  `Verified` | `Failed` — `Settled`/`Replayed` are inbound-only. Eventual
  settlement (agent → facilitator → chain) is observed post-hoc by a later
  reconciler (see the refund policy), never carried on this status.

Relevant payment-node surface (pinned in `packages/masumi/spec/payment.openapi.json`):

- `POST /x402/pay` — signs a payment for a forwarded 402
  (`evmWalletId`, `paymentRequired`, `preferredNetwork`, `preferredAsset`,
  `paymentIdentifier`).
- `GET /rail-readiness` — per-rail checks; the X402 rail's `isReady` covers
  _receiving_ only. The coarse buy-side check is `x402.purchasing_wallet`.
  (Superseded: an `x402.budget` check sat beside it until masumi ADR 0016
  removed it.)
- `GET /api-key-status`: the calling key's own record, including
  `usageLimited` and its `RemainingUsageCredits` rows. This is where the x402
  spend cap lives after masumi ADR 0016.
- `/x402/networks`, `/x402/wallets`, `/x402/payments`: operator-level
  network and wallet management stays in the node. (Superseded:
  `/x402/budgets` sat in this list until masumi ADR 0016 removed it.)

Schema sockets already in place after the V2 migration:

- `AgentEntryType.X402`, `AgentEntryType.OPEN_API`,
  `Agent.x402ResourcesUrl`, and `Agent.openApiSpecUrl`.
- `AgentPaymentSource.network` is a plain string that carries either a
  Cardano network name or a CAIP-2 id (`eip155:8453`), with `payTo`,
  `scheme`, and `resource` columns.
- `AgentPaymentSourceAmount.unit` carries a chain-native asset identifier
  (Cardano unit or ERC-20 address) with optional `decimals`.

## Decision

### 1. x402 is a new rail, not a MIP-003 variant

The x402 job flow bypasses the MIP-003 start-job/status polling protocol
entirely. We will not shoehorn it into the existing purchase pipeline:
no `JobPurchase` row, no purchase-state polling, no submit-result deadline
bookkeeping.

### 2. `paymentRail` discriminator on Job

> Superseded by the SOKD-588 amendment: `JobType.X402` marks the rail.

`Job` gains a `paymentRail` enum: `CARDANO_ESCROW` (default, backfilled for
all existing rows) `| X402`. Rail-specific logic branches on this field
instead of inferring the rail from identifier shapes or agent entry types.

### 3. `JobX402Payment` as a sibling of `JobPurchase`

> Superseded for PR 2 by the SOKD-588 amendment: no `JobX402Payment`
> table. `TaskX402Payment` (PR 1) is unchanged.

A dedicated model records the payment leg of an x402 job:

- `attemptId` — the node's payment-attempt id, our join key against
  `/x402/payments`.
- `paymentPayloadHash` — hash of the signed payment payload we replayed.
- `paymentIdentifier` — present when the 402 advertises the Masumi
  payment-identifier extension. **Confirmed (ticket 011):** it is a fail-loud
  correlation echo into the signed payload's extensions — the node 400s if the
  402 does not advertise the extension — never an independent dedup key.
- `caip2Network`, `asset`, `amount` (a digit `String` of chain-native base
  units), and `decimals` (from the **node-published** ready pair, never
  the agent row) — what was paid.
- Status mirrors the node's OUTBOUND attempt lifecycle: `PaymentRequired` →
  `Verified` | `Failed`, terminal at `Verified` once the payment is signed.
  There is no settle leg on this row — `Settled` belongs to the receiving
  node's inbound lifecycle and never arrives for our outbound attempts.
  (Terminal status confirmed — ticket 011; see Context above.) The persisted
  Soko enum is `PENDING | VERIFIED | FAILED | REFUNDED` — `PENDING` is the
  pre-sign row (the node's `PaymentRequired`), and `REFUNDED` is Soko's
  compensating-refund state (admin goodwill lever or the future
  `EXPIRED_UNUSED` reconciler), not a node status — matching shipped
  `TaskX402Payment` in `packages/database/prisma/schema.prisma`. See also
  PR2-SPEC §2.

`JobX402Payment` (job-scoped, **PR 2**, not on `main`) and `TaskX402Payment`
(task-scoped, **PR 1** — the Bazaar coworker surface, **on `main`**) are
**two sibling tables, not one shared row**. Both record an x402 payment leg
with the same core columns (`amount` is a digit `String` plus node-published
`decimals` at charge time), but they hang off different parents and carry
different lifecycles (a job flow vs a terminal coworker payment), exactly the
JobPurchase-vs-escrow separation this ADR already argues for. Shared
behavior — amount→credits conversion, the `/x402/pay` call, the
verify-against-listed-source check, the CAIP-19 credit keys — factors into a
helper, not a table with a nullable parent. `TaskX402Payment` and
`TaskX402PaymentAction` shipped; `Job.paymentRail` / `JobX402Payment` still
await PR 2.

### 4. Job flow

> Superseded by the SOKD-588 amendment and PR2-SPEC section 3: Core
> never stores the header, and it debits only after a verified signature.

1. Call the agent resource; expect `402 Payment Required`.
2. Normalize and narrow the 402 to one verified requirement. Forward that
   requirement to `POST /x402/pay` with Soko's configured `evmWalletId`.
3. Store the exact returned bearer header. Replay with its protocol-specific
   header name and value.
4. The response is the job result — persist it and complete the job in the
   same flow.

Timeouts and non-2xx replays leave the job failed with the payment attempt
recorded. `/x402/payments` lookups confirm what was signed and charged, but
NOT whether funds actually moved: the node's reconciler covers inbound
settlements only, and outbound attempts never advance past `Verified`. A
signed-then-failed replay is therefore not provably unpaid at replay time —
the agent holds a settleable header — so the debit stands, subject to the
post-hoc `EXPIRED_UNUSED` refund defined below.

**Confirmed (ticket 011):** the `/x402/pay` error contract is now known —
400 = deterministic pre-sign rejection (bad `accepts`, no `ChainIdLimit`
match, network disabled, requirements drift, identifier not advertised),
402 = usage-credit/balance refusal, and 500 = config/signing failure. Core
refunds only when one of these node-owned statuses also has the documented error
envelope. Transport failures, gateway statuses, malformed responses, and lost
responses remain ambiguous. `/x402/payments` still has no by-`attemptId`
filter and no `/x402/payments/{id}` route. Core therefore treats every ambiguous sign as
potentially live through a persisted `signRiskExpiresAt` fence; only after that
window may an operator resolve the held charge. Paginate-and-match remains
adequate for audit, so a direct node lookup is a low-priority nicety.

### 5. Credits pricing via CAIP-19-style unit keys

`CreditCost.unit` keys extend to CAIP-19-style ids for EVM assets
(`eip155:8453/erc20:0x…`). Cardano keys are unchanged. An x402 agent is
priceable only when every advertised amount's asset resolves to a configured
credit cost, exactly like the Cardano availability rule.

### 6. Buy-side readiness gating

Availability and pre-charge gates use Soko's cached set of ready
`(network, asset, evmWalletId, evmWalletAddress, decimals)` sources. A source
requires an enabled x402 network with a usable default-asset scale. Core also
requires a locally trusted exact-EVM EIP-712 domain for that pair. The Soko API
key's spend cap must allow the pair's unit, and some Purchasing wallet the key
can reach on that chain must hold positive native gas and a positive
default-token balance. The environment-global `x402.purchasing_wallet` rail
check remains a coarse diagnostic, not a listing or pre-charge gate. The cache
follows Cardano V2's last-known-value pattern.

**Live gate (masumi ADR 0016).** The spend cap is on the key, not a
per-wallet budget row. The `x402.budget` rail check is gone. What stands:

- The cap is on the KEY, not the wallet. `usageLimited` off means uncapped.
  On, the key needs remaining credit for unit `eip155:<chainId>:<asset>`,
  which is byte-identical to the pair key readiness composes on. The gate
  tests presence, not sufficiency: no price exists at sync time, so a nearly
  exhausted unit stays listed and the node refuses the charge with a 402.
- A `usageLimited` key holding no `eip155:` credit row at all is grandfathered
  uncapped by the node and really can pay, so it stays listed and the sync
  warns that the intended cap is not in force.
- Admin permission is no longer the gate; PAY permission is. The node applies
  one owner scope to both `GET /x402/wallets` and `POST /x402/pay`, so a
  wallet the listing returns is a wallet the key is scoped to. The permission
  TIER differs though: the listing is read-authenticated and the charge is
  pay-authenticated (masumi payment-node `payment-core/src/auth.ts`), and read is
  satisfied by `canRead` alone. So readiness still asks the key for
  `canPay === true || canAdmin === true` before it lists anything, and a
  read-only key composes zero pairs instead of a full set whose every charge
  401s. Admin qualifies because the node's `hasPermission` returns true for
  any admin key; it is no longer required. Because the cap is key-global,
  nothing binds a chain to one wallet: the sync ranks the funded candidates
  and records the most-funded, tie-broken on wallet id so the cached set stays
  stable across syncs.

Readiness composition (verified 2026-08-11):

- The Cardano V2 pattern is **not** TTL'd. It serves the last recorded value
  and fails closed only in the never-recorded cold state
  (`apps/core/src/helpers/agent.ts` `getCardanoV2ReadySources`,
  `agent-sync.readiness.ts`). x402 readiness should follow the same shape,
  not a TTL.
- **Confirmed (ticket 011):** `/rail-readiness` exposes the x402 checks
  **once per environment, not per network** — there is no x402 analog of the
  Cardano `PurchaseSources` per-source readiness. Per-chain buy-side readiness
  is therefore **composed Soko-side** from `/x402/networks/available`, the
  calling key's spend caps on `/api-key-status`, `/x402/wallets`, and
  `/x402/wallets/balance`, reusing the same cached last-known-value pattern;
  the env-global `/rail-readiness` checks stay the coarse health signal. (The
  2026-08-11 wording read "Soko-key `/x402/budgets`, admin `/x402/wallets`";
  masumi ADR 0016 replaced the first with the key's usage credits and made the
  second reachable without admin.) Un-collapsing the per-chain breakdown
  `/rail-readiness` already computes is a low-priority node ask, not a build
  gate.

The trusted exact-EVM domain allowlist currently contains Base Sepolia USDC
(`USDC`, version `2`) and Base mainnet USDC (`USD Coin`, version `2`). The
resource server cannot override this signing domain.

### 7. Node prerequisites (operator runbook, not code)

- X402Network enabled on the node per target chain.
- A funded Purchasing EVM wallet per chain that the sokosumi API key can
  reach, holding both native gas and the chain's priced token.
- The sokosumi API key's `ChainIdLimit` includes the relevant `eip155:*` ids.
- For PR 2 Jobs on Base: a `CreditCost` row for Base USDC. See PR2-SPEC
  section 6.
- When that key is `usageLimited`, credits for unit
  `eip155:<chainId>:<asset>` on each target chain, granted with
  `PATCH /api/v1/api-key` (masumi ADR 0016).

### 8. One public `GET /v1/agents`

x402 agents are agents. They share the public Cardano catalog:

- `GET /v1/agents` returns a discriminated union on `kind`: `"cardano"`
  (MIP-003 hire) or `"x402"` (EVM pay). Filter with `?kind=cardano`,
  `?kind=x402`, or omit for both.
- There is **no** `/v1/agents/x402`.
- List auth is **public**, same as today's Cardano catalog.
- **Pay** stays coworker + assigned task
  (`POST /v1/tasks/{id}/x402-payments`). Listed ⇒ payable, fail-closed,
  scheme `exact`.
- Web `/agents` restored Agent catalog browse (ADR-0024). App Hire stays
  off (SOK-805 remainder). x402 pay stays coworker + assigned task, not app
  Hire.

A dedicated coworker-only `/v1/agents/x402` was sketched and dropped
during implementation. This ADR records the shipped contract.

**PR 1 (shipped).** Canonical model: Prisma `TaskX402Payment` +
`TaskX402PaymentAction`. Standing constraint: **no EVM keys in Soko** —
`evmWalletId` is never caller-supplied; the payment node (`POST /x402/pay`)
signs. Coworker loop: public `GET /v1/agents?kind=x402` → call the agent
outside Soko → `POST /v1/tasks/{taskId}/x402-payments` (coworker + assigned
task; sub-tasks are `Task` rows linked by `TaskLink` `PARENT`) → replay the
returned header outside Soko. No job row.

Listing and pay share the same catalog predicate. Fail-closed is
**per-agent**. Scheme `exact` only. Node-published decimals. Every advertised
asset needs a `CreditCost` row. Network in the per-env allowlist. Locally
trusted exact-EVM EIP-712 domain. `DYNAMIC` entries may list as non-payable
previews; pay requires `maxCredits` for Dynamic, compared in **credits** after
conversion. Fixed demand must be ≤ advertised native amount; Free rejects a
positive demand.

Charge then sign. Debit and `PENDING` in one transaction; bounded sign lease
(`processingAt`, `signAttemptCount`, `signRiskExpiresAt`) because the node
has no idempotency. Persist `VERIFIED` and `xPaymentHeader` before returning
the header. Soko's sole dedupe is `@@unique([taskId, idempotencyKey])` bound
to a SHA-256 demand fingerprint. Documented node refusal on the fresh first
attempt refunds and marks `FAILED`. Same-key `PENDING` replay may re-sign
under the lease with **no second debit** and must not auto-refund.
`FAILED` / `REFUNDED` consume the key (`409`). There is no `Task.maxCredits`;
the debit draws the task org's ordinary credit balance, ceiled to
`MIN_CHARGEABLE_CREDITS`. Admin goodwill refund is `VERIFIED → REFUNDED` via
append-only FK-free `TaskX402PaymentAction`. Per-agent aggregation
(`@@index([agentId, status])`) feeds whitelist-disable.

## Credit-refund policy (resolved 2026-08-11)

The proposed draft left this as the blocking product decision. Resolved via
the wayfinder map (ticket 006), stated per settlement layer — x402 direct
settlement has no clawback by construction, Disputable (Masumi) escrow does,
and by registry design an agent offers exactly one, so the two never compete
on a single job:

- **PR 2 (masumi jobs on x402): superseded by the SOKD-588 amendment. No
  refunds; sign first, debit after.** The original bullet follows.
  **Auto-refund only when provably unpaid.**
  Credits return synchronously only when the node's documented refusal status
  and error envelope prove signing never happened. Transport failures,
  gateway statuses, malformed 200s, and lost responses remain ambiguous and
  held because a header may have been signed. Once a usable header is delivered
  for replay, the debit stands: a settled payment, a garbage result, or a
  non-2xx / timed-out **replay** leaves the agent holding a settleable header.
  A signed-but-unused authorization becomes provably unpaid only after the
  expiry observation below. There is
  deliberately **no parity** with escrow-job refunds — escrow can claw back,
  x402 cannot, and Soko does not absorb a settled loss silently.
- **`EXPIRED_UNUSED` (phased settlement observation — explicitly future
  work).** The one narrow exception to "signed ⇒ debit stands": an EIP-3009
  authorization Soko signed but that **expired without ever being consumed**
  on-chain is provably unpaid after its `validBefore`. Records store the
  authorization fields (`from` / nonce / `validBefore` / payload hash) now; a
  later settlement-observation reconciler checks `authorizationState` past
  expiry — consumed → settled-observed, debit stands; **expired unused →
  `EXPIRED_UNUSED` → post-hoc auto-refund**. This is distinct from an
  unresolved in-flight timeout, which stays ambiguous (debit stands) until
  expiry resolves it, and from a signed-and-used authorization, which is never
  refunded. Consistent with PR2-SPEC §5; the reconciler and the node-side
  outbound settlement-observation surface it depends on are not yet built and
  do not gate the initial ship.
- **PR 1 (Bazaar coworker payments): auto-refund only when unsettleable.**
  Soko has no visibility into the externally-fetched result. Credits return
  synchronously only when no header was ever written to the row — a
  documented node refusal on the **fresh first** sign attempt. After a
  header exists on the row (or was returned to the coworker), the debit
  stands: garbage results, unused replay, and crash-after-delivery are
  admin / future `EXPIRED_UNUSED`, not a sync refund. Persist `VERIFIED`
  **before** returning the header. Charge-then-sign and idempotency live in
  Decision 8 (PR 1 shipped). An **admin refund / resolve lever** plus
  **per-agent refund/failure aggregation** feeds a **whitelist-disable**
  for bleeding endpoints.
- **Absorbed loss is bounded operationally**, not by refund policy: the
  per-agent aggregation + whitelist-disable is the control that stops a
  bad agent from bleeding credits, on both rails.

## Alternatives considered

- **Model x402 payments as `JobPurchase` rows with a type column.** Rejected:
  the escrow state machine (locking deadlines, result hashes, refund states)
  is meaningless for x402, and every consumer of purchase state would need
  rail-specific branches anyway. A sibling model keeps both lifecycles honest.
- **Integrate an x402 facilitator/wallet directly in sokosumi.** Rejected:
  custody of EVM keys moves into sokosumi, duplicates the node's wallet,
  spend-cap, and settlement machinery, and diverges from the payment-node
  delegation model the Cardano rails use.
- **Infer the rail from the agent's entry type at runtime.** Rejected: jobs
  outlive agent revisions (agents are re-registered and superseded), so the
  rail must be pinned on the job at creation, consistent with the V2
  migration's snapshot-on-job pattern.
- **Dedicated coworker-only `GET /v1/agents/x402`.** Rejected: callers see
  one agent catalog. A `kind` discriminator on `GET /v1/agents` is enough.
  Pay stays a separate coworker+task route. Web `/agents` is a browse
  catalog again (ADR-0024); app Hire stays off.

## Consequences

- **Ingest** already lands x402 payment sources. Discovery is public
  `GET /v1/agents` (`kind: "x402"`), not a dedicated `/v1/agents/x402`.
  Web `/agents` restored Agent catalog browse (ADR-0024); app Hire stays
  off (SOK-805 remainder). Flipping Cardano-catalog hire
  availability for x402 jobs is PR 2, not ingest.
- The jobs pipeline gains one discriminator and one sibling model; escrow
  code paths remain untouched.
- Status tooling uses `/x402/payments` lookups to confirm signing/charging
  only, never settlement (outbound attempts have no reconcilable settle
  state). The pinned spec offers no by-`attemptId` filter, but that is a
  low-priority nicety, not a correctness gap — paginate-and-match suffices
  (ticket 011).
- The credit-refund product decision is **resolved** (above), and the
  ticket-011 node confirmations have landed in this ADR
  — nothing external gates the build. Engineering can proceed to the PR 2 spec
  and implementation; the only remaining node-side work is the future
  settlement-observation surface, which does not gate the initial ship.
- PR 1 (the Bazaar coworker surface) shipped independently as
  `TaskX402Payment`. It shares the CAIP-19 credit keys, the `/x402/pay`
  delegation, and the refund policy with this rail, but no job pipeline.
  Remaining implementer spec:
  [`PR2-SPEC.md`](../wayfinder/x402-evm/PR2-SPEC.md).
