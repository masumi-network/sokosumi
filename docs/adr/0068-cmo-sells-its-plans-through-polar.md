# CMO sells its plans through Polar

- Status: Accepted
- Date: 2026-11-13

Sokosumi bills organizations through Stripe: a seat-based plan and top-ups into the **Organization credit pool** ([ADR 0019](0019-organization-credit-pool.md)). CMO had no payment of its own; every hire granted 10,000 **Starter credits** ([ADR 0067](0067-cuso-starter-credits-are-project-credits.md)) and Core's subscription check always passed. CMO now sells a **CMO subscription** per Cuso and **Project top-ups** through Polar, a merchant of record, so CMO's sales carry no tax filing of our own. Stripe stays as it is for Sokosumi. Two payment providers in one Core is deliberate: do not fold CMO's plans into the Stripe integration.

## Decisions

- **Core owns the integration.** Core calls the Polar SDK and receives Polar's webhooks itself. The `@polar-sh/better-auth` plugin is not used: its checkout belongs to a user and its organization support is experimental, while a CMO subscription belongs to a Cuso.
- **The ledger stays in Core.** One grant per paid Polar order, keyed by the order. Polar's meters and credits benefit are not used, because Polar does not block spending past the balance.
- **The organization is the Polar customer.** Core creates it before the first checkout as a team customer whose external id is the organization's id, with no email of its own (Polar keeps customer emails unique, and organizations may share one) and a current organization owner as owner (the payer when they are one, else the longest-standing owner), and passes its id to every checkout. With only the external id, Polar files the order under whichever customer already has the email the payer types. Each checkout copies the organization's Stripe billing address and first tax ID onto it.
- **One subscription per Cuso.** Its credits are **Project credits** of his Project. An organization with three Cusos holds three subscriptions.
- **Three CMO plans.** $200 for 10,000 credits, $500 for 25,000, $1,000 for 50,000, per month. Yearly costs ten months and still grants month by month. A month's credits expire at the end of that month. USD only, no trial. The plan checkout takes Polar discount codes (top-ups do not); each discount is limited in Polar to the products it applies to, and a paid order grants the plan's full credits whatever the discount.
- **Starter credits end.** A hire grants nothing. A Cuso's work is not charged until Launch, and a person may have one unpaid Cuso at a time (a tester on `CMO_SUBSCRIPTION_SKIP_ALLOWLIST`, who can put any Cuso on Tester credits, may hire more, 2026-11-23). Cusos hired before keep their Starter credits (Tester credits now, below) and work without a subscription until those run out.
- **The checkout is the last step of Hiring Cuso and is mandatory.** It is Polar's hosted checkout; any member who finishes the flow may pay.
- **The subscription is the gate.** Without an active one Cuso is paused, even when the Organization credit pool has credits. A failed renewal pauses him until Polar collects.
- **Plan changes stay within the interval.** An upgrade applies at once, with a prorated charge and prorated extra credits; a downgrade applies at the next renewal. Owners and admins change, cancel and pay through Polar's customer portal. A cancel runs to the period end.
- **Each paid order of a year grants its own credits** (2026-12-30). The year's order grants the plan's credits every month. An upgrade's order grants the prorated rest of its month, then what it adds in every later month, so an upgraded year has two or more credit lines a month. Each payment records on its order (`PolarOrder`) what the grant job needs, from its own payload; the job reads neither the current tier nor another order, so the order Polar delivers its events in does not matter. To undo an upgrade, refund its order.
- **A kept upgrade outlives its returned year.** When the year's order is returned but a paid upgrade of it is not, the upgrade's part continues, because it is still paid for, and Core raises a Sentry alert: a refund does not end the subscription at Polar, so an admin cancels it there if the customer is leaving.
- **Project top-ups cost more than a plan.** $0.03 per credit against a plan's $0.02, in packs of 5,000, 10,000 and 25,000. They expire 12 months after purchase, are spent after the month's plan credits, and need an active subscription. CMO no longer links to Sokosumi's top-up.
- **Ending a Cuso ends his subscription.** Start over, archive and delete cancel it at once without a refund and write off his credits, as ADR 0067 already does for Starter credits.
- **Returned money writes off the rest.** When an order is refunded in Polar, in full or in part, or a dispute on it opens, Core writes off everything left of the credits it granted. Spent credits stay spent. An event that arrives before the order's payment is recorded, and the payment then grants nothing. A returned order stops only itself: a yearly order grants no more months, and the other orders of its year keep granting theirs.
- **A won dispute restores nothing by itself.** Core raises a Sentry alert per dispute with the most credits it can have taken, and an admin checks the ledger and grants them again, for a yearly plan its remaining months too. Polar does not order its events, so Core reads the dispute before it takes anything, and takes nothing when it is already won. That read needs the token scope `disputes:read`; without it Core goes by the event, and an alert names what it took and what to undo if the dispute is already won. The credits go when the dispute opens, not when it is lost, so refunds and disputes follow one rule. Stripe payments follow the same rules ([ADR 0019](0019-organization-credit-pool.md)).

## Considered Options

- **The existing Stripe integration.** Less code and lower fees, but we would stay the seller of CMO.
- **Creem.** About 40% cheaper for non-US cards (3.9% + 40¢ against Polar's 5% + 50¢ + 1.5%), but one product per checkout, a portal that cancels at once, and its Moderation API required for generated images.
- **Paddle, Dodo Payments, Lemon Squeezy.** No account and no advantage that outweighs the Polar account we already have.
- **One subscription per organization.** A second hire's checkout would have nothing to sell.
- **A trial allowance instead of a free wizard.** A small grant written off at checkout; rejected for work that is simply not charged.

## Consequences

- ADR 0067's "they never expire" holds only for Tester credits (formerly Starter credits). Project credits now also come with an expiry: a month for a plan's grant, 12 months for a top-up.
- The Organization credit pool still pays a Project's charges after his Project credits. CMO no longer advertises it.
- Billing columns, enum values and the webhook path are Stripe-named today. Polar needs its own or provider-neutral ones.
- The records that mirror Polar are provider-level and shared: `PolarSubscription` (with a `kind`, `CMO` its only value today, and an optional Project that CMO's paths require), `PolarOrder` and the `POLAR_SUBSCRIPTION_MONTH` credit buckets, handled by the `polar-*` services. Polar may later carry Sokosumi's subscriptions too. CMO's catalog, the gate and CMO's routes keep their CMO names.
- Testers skip the subscription: a person on `CMO_SUBSCRIPTION_SKIP_ALLOWLIST` gives a Cuso 10,000 **Tester credits** (their own credit bucket type) when nothing pays for him. The Starter credits of earlier hires became Tester credits (a data migration retyped their FREE buckets); code finds them by type only.
- An ending does not wait for Polar. When the revoke fails, Core ends the subscription on its side and marks it owed a revoke (`revokeOwedAt`); the Polar sync job retries it every run and reports one that has failed six times. Polar's events leave an owed subscription ended. An organization deletion would delete the mark, so it still refuses while Polar fails.
- Embedding the checkout in CMO is a follow-up.
