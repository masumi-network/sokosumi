# Core credits

Required when the matching pointer in [`apps/core/AGENTS.md`](../../apps/core/AGENTS.md) applies: converting, charging, refunding, writing off, or granting credits.
Paths are relative to `apps/core/` unless stated otherwise.

## Credit Conversion

Use the credit helpers for converting between cents (stored) and credits (user-facing):

```typescript
import {
  convertCentsToCredits,
  convertCreditsToCents,
} from "@sokosumi/utils";

// Convert stored BigInt cents to user-facing decimal
const credits = convertCentsToCredits(BigInt(1000000000000)); // 1.0

// Convert user-facing decimal to stored BigInt cents
const cents = convertCreditsToCents(1.0); // BigInt(1000000000000)
```

**Note**: Credits use base 10^10 for precision (1 credit = 10^10 cents). Never expose cents in request/response bodies or query parameters; convert at the boundary (see [Credit handling](#credit-handling)).

## Credit handling

- Credits are stored as BigInt cents (base 10^10)
- **Never expose cents in the API**: request/response and query params use credits only; convert at the boundary with `convertCentsToCredits()` / `convertCreditsToCents()` from `@sokosumi/utils`
- Always use `convertCentsToCredits()` when returning credit values to users
- Use `convertCreditsToCents()` when storing user-provided credit values
- Take absolute value when displaying credits: `Math.abs(convertCentsToCredits(amount))`
- **Agent availability, prices and rail readiness** come from `src/lib/agent-catalog/` on the caller’s Network scope ([ADR 0086](../../docs/adr/0086-agent-catalog-owns-availability-and-prices.md)).
- **A new credit debit calls `spend` from `@/lib/credits/spend`**, with a Network scope and the caller's open transaction of the shared side, as every payer opens it today: every statement of the spend runs on that transaction. A Network-side transaction comes with the ticket that moves a payer to that side. A `kind` says what it pays for (`job_hire`, `task_credits`, `coworker_usage`, `seo_chat`, `competitor_check`, `soko_bot_turn`), a `mode` what it does with the price (`in_full`, `in_full_or_zero`, `up_to_balance`), and the result's `outcome` says what was written (`charged`, `partly_charged`, `recorded_zero`, `recorded_not_charged`, or `not_charged` with nothing written). **Preprod costs no credits** (`src/lib/credits/policy.ts`, the one place that tells the Networks apart; `src/lib/db/__tests__/credits-network-branch.test.ts` fails on a second Network comparison in a payer or reader): on Preprod a Job hire, Task credits and Coworker usage are recorded at their price with no consumption (`recorded_not_charged`), every other kind is refused, and grants, write-offs, balances and plan credits refuse a Preprod scope; the credits payload has no balance or plan, and the ledger joins a shared receipt only when it names that Network. It always throws the original error, so the transaction's retry sees a conflict; a caller that answers a failed preparation with its own status asks `spendFailedInPreparation(error)`, true for any failure before the write, a conflict included. The caller keeps who may spend, the price, the transaction and its own receipt. All application payers use this entry point. Record the previous payer's result, rows and statements when changing its writer (`src/services/competitor-check-spend.postgres.test.ts`). **A credit refund calls `refund` from `@/lib/credits/refund`** with the scope, the caller's open transaction, the charge as the caller read it there (`COMPENSATED_SPEND_CONSUMPTIONS_SELECT`) and the refund's referenceId; it gives each Project's part back to that Project and the rest to the pool (`createCompensatingRefund`) and returns the linked refund's id. With the Mainnet scope it always returns an id; with a Preprod scope it writes nothing and returns null (nothing was charged). The caller keeps when a refund is due, its guard against a second one, the link and its audit row. The Job, Cardano claim and x402 refunds call it (`src/lib/credits/refund.postgres.test.ts`). **A write-off calls `writeOff` from `@/lib/credits/write-off`** with the Mainnet scope, the caller's open transaction and a Project's id or the bucket ids: it spends what is left of each live bucket, once. It is not a refund. A Cuso's end and a refund into a Project without a live Cuso reach it through `helpers/cuso-project-credits.ts`, a refunded Polar order with the buckets the order granted; the caller keeps the write that serializes it with a grant.
- **Every credit grant calls `grant` from `@/lib/credits/grant`**, with a Network scope, the caller's open transaction and its `kind`: each kind takes its own owner, amount (in the unit its writer keeps), reference and expiry, and has its own receipt, so a later kind is added beside the others without changing them. It writes the positive transaction and its bucket, with the input as given (a Project id that is not one fails in the write, as before). `wakeTasks: true` wakes the owner's Tasks waiting for credits right after a new grant, in the same transaction; a caller whose wake comes later (once for several grants, or after a write of its own) passes `false` and wakes itself. The sign-up bonus and admin free credits (with the CMO Tester grant and the eval lane top-up) go through it, and so do the local free plan's periods and the enterprise contracts' periods and top-ups: the database helpers that open a period or activate or renew a contract take `grant` as a port (`grantLocalFreePeriods`, `grantEnterpriseCredits`), and a contract's cancellation expires its credits through `expireEnterpriseGrants`. So do the Polar grants (`polar`, from `grantPolarCredits`, which keeps the fence on the Polar order, the subscription and the Cuso before it, the caller's own write after it, the wake, and the answer for a grant the bucket's key refuses). Stripe invoice grants use `stripe_invoice` for both periods and top-ups. The invoice handler keeps line aggregation, invoice expiry, one Task wake per newly credited invoice and the post-commit notification. Admin verifies the top-up by its owner and invoice reference. The PostgreSQL recordings are in `src/lib/credits/grant*.postgres.test.ts`.
