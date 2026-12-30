# Core environment and commands

Required when the matching pointer in [`apps/core/AGENTS.md`](../../apps/core/AGENTS.md) applies.
Paths are relative to `apps/core/` unless stated otherwise.

## Environment Variables

Environment variables are accessed via `process.env`, validated at startup with Zod in `src/config/env.ts`. See `apps/core/README.md` (Environment Configuration) for tables and `.env.example` for a full template.

**Common URL-related variables:**

- `PORT` — HTTP port (default `8787`; portless injects an ephemeral `4000–4999` port)
- `WEB_APP_BASE_URL` — Browser origin. Default `http://localhost:3000`; `pnpm portless:dev` / `pnpm portless:core` set this to `pnpm portless:url web`
- `BETTER_AUTH_SECRET` — Better Auth server secret (sessions, cookies, OAuth state) and the key for stored OAuth provider tokens. Do not replace it in place, or stored tokens become unreadable; rotate by setting `BETTER_AUTH_SECRETS` (`2:<new>,1:<old>`) and keeping this value. Independent of web `APP_SIGNING_SECRET`.
- `OAUTH_PROXY_SECRET` — Vercel only, shared by Production and Preview. Key for the `oAuthProxy` hand-off that lets previews sign in with Google and Microsoft through production Core. Keep it separate from `BETTER_AUTH_SECRET`, which the two environments do not share.
- `BETTER_AUTH_URL` — Public base URL of this Core service; used as Better Auth `baseURL` except on Vercel Preview
- `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_BRANCH_URL`, `VERCEL_PROJECT_PRODUCTION_URL` — Optional; on Preview, `getBetterAuthPublicBaseUrl()` prefers `VERCEL_BRANCH_URL` over `VERCEL_URL`, and prefers a `*.sokosumi.com` candidate when only one of those is on the preview suffix (see `@sokosumi/utils` `resolveBetterAuthPublicBaseUrl`)

**New Core Vercel project checklist (preview auth):** set team [Preview Deployment Suffix](https://vercel.com/docs/deployments/preview-deployment-suffix) to `preview.sokosumi.com` so `VERCEL_BRANCH_URL` / `VERCEL_URL` are sokosumi hosts. Without that, session cookies with `BETTER_AUTH_COOKIE_DOMAIN=sokosumi.com` fail on `*.vercel.app`.

**Note**: Environment variables are loaded via `dotenv/config` at the application entry point.

**Signup bonus** (Core only — granted on `user.create.after`, not via Stripe):

- `SIGNUP_BONUS_CREDITS` — credits per new user (default `3000`)
- `SIGNUP_BONUS_TTL_DAYS` — bucket expiry in days from grant time (default `30`)

Buckets use `referenceType: SIGNUP_BONUS` and `referenceId: user:{userId}`. Grants are idempotent per user via the `(referenceId, referenceType)` unique key.

**Operations:**

- Alert on Sentry events tagged `context:signup_bonus_grant`. Grant failures are swallowed so signup is not blocked; there is no batch backfill job.

**Free credits** (Core admin — granted via `POST /v1/admin/credits`, not via Stripe):

- Admin-only direct grants to a user or organization from the web UI at `/admin/free-credits`.
- Buckets use `referenceType: FREE`, `referenceId: user:{userId}:free:{grantId}` or `org:{orgId}:free:{grantId}`, and optional `referenceNote` (free-text audit note from the admin form).
- Each grant uses a new `grantId` (UUID); repeat grants to the same target are allowed.
- Organization grants attach credits to the org bucket and write `Transaction.userId` null. Personal grants still stamp the target user.

**Operations:**

- Schema for free credits (`FREE` reference type, `credit_bucket.referenceNote`) is applied automatically by Core’s Vercel build (`pnpm vercel-build` → the guarded deploy `prisma:deploy:network` after a successful app build). Ensure pending migrations are committed before deploying Core.

**Cuso email** ([ADR 0093](../adr/0093-cuso-answers-email-through-his-chat-room.md), [ADR 0094](../adr/0094-cuso-email-threads-live-in-resend-inboxes.md)). All optional. The email channel needs all three; leave them unset to keep it off.

- `RESEND_INBOUND_WEBHOOK_SECRET` — signing secret (`whsec_…`) of the Resend webhook that sends `inbox.email.received` to `POST /v1/webhooks/resend/inbound`. The same webhook must also send `email.bounced`, `email.complained`, `email.suppressed` and `email.failed`, or no Mailbox pauses its new emails and no thread names a failed one, and `email.delivered`, or no email sent from the app shows Delivered, and `inbox.email.sent`, or emails sent in Resend show up to 10 minutes late and never count toward that pause, and `inbox.deleted`, or nobody is warned that a Mailbox lost its inbox and its page shows the old list for up to 10 minutes, and `inbox.updated`, or a Mailbox keeps its old name after a rename in Resend and nobody is warned that its inbox forwards mail. Separate from `RESEND_NEWSLETTER_WEBHOOK_SECRET`.
- `CUSO_EMAIL_FROM` — the bare address of Cuso's Resend Inbox, which members write to and Cuso replies from: `cuso@cmo.xyz` in production. Its domain must be verified for sending in the Resend account of `RESEND_API_KEY`.
- `CUSO_EMAIL_INBOX_ID` — the id of that inbox (`GET /inboxes`, or the inbox's page in Resend). The webhook names the inbox by id. Core routes this id to Cuso, even while `CUSO_EMAIL_FROM` is unset, so it never reaches a Mailbox. Still open: the owner compares the production value with the id of `cuso@cmo.xyz`.

`CUSO_EMAIL_REPLY_DOMAIN` and `CUSO_EMAIL_REPLY_SECRET` are gone (SOKD-735): Resend threads replies itself, so there is no Reply-To token. Remove them from Vercel where they are still set.

**Operations:**

- Production: `cmo.xyz` is a Resend domain verified for sending, with receiving on (Resend's MX). `cuso@` there is a Resend Inbox with `from_name` "Cuso"; its built-in agent stays off. Resend keeps every email and threads replies itself; Core keeps one row per thread and marks outcomes as labels on the thread (ADR 0094). `cuso@sandbox.cmo.xyz`, the inbox Cuso used before launch, still exists in Resend; Core ignores it.
- Previews have no inbox of their own for now, so leave the three unset there: Cuso email is off on previews. Local Core never uses production's webhook secret. A Resend webhook receives the events of every inbox of its Resend team, so Core hands events for any inbox other than `CUSO_EMAIL_INBOX_ID` to the Mailbox dispatcher, which handles a live Mailbox's inbox and drops every other.

**Mailboxes** ([ADR 0098](../adr/0098-mailboxes-are-resend-inboxes-with-a-core-roster.md)). Closed by default: while `MAILBOX_DOMAIN` is unset, every `/v1/mailboxes` route answers as if the feature did not exist, Web shows nothing, and `/v1/admin/mailboxes` answers 404, so `/admin/mailboxes` can neither create, connect, disconnect nor close one. `apps/core/scripts/mailbox-register.mts` refuses to run without `MAILBOX_DOMAIN`.

- `MAILBOX_DOMAIN` — the domain Mailbox addresses live on, `cmo.xyz` in production. Leave it unset on preview and preprod, which share the Resend team. Unsetting it is the rollback.
- `MAILBOX_COMPOSE_ENABLED` — `true` lets everyone who may reply from a Mailbox also write new emails to anyone, forward received ones, reply to all, and add people in Cc and Bcc. Off by default, and turning it off leaves reading and replying alone. Switch it on only after the [live check against real Resend](../features/mailboxes/spec.md#unverified-against-real-resend) and after `email.bounced`, `email.complained`, `email.suppressed` and `email.failed` are on the inbound webhook; without them new emails never pause.
- Creating a Mailbox at `/admin/mailboxes` makes a new Resend inbox with `RESEND_API_KEY`, which needs full access, and never takes over an existing one. If Resend does not confirm the inbox, the Mailbox stays `PROVISIONING`: nobody reads it, it holds its address and a place in the cap, and `/sync/mailboxes` warns every five minutes. Look the address up in Resend, release it with `mailbox-register.mts --reconcile <mailboxId> --reason "<why>"`, then connect the inbox if Resend has it, or create the Mailbox again.
- Closing a Mailbox at `/admin/mailboxes` deletes its Resend inbox with the same key, then Core's email rows and caches; its address stays taken. Resend keeps received mail for a period it does not document. If a step fails, the Mailbox stays `CLOSING`: nobody reads it, it holds its place in the cap, and `/sync/mailboxes` warns every five minutes until an admin finishes closing it on that page. Disconnecting keeps the inbox and its mail instead.
- Who gets in needs no setting. A verified Organization member reads a Mailbox when they are on its roster or it is shared with everyone. Owners and admins manage every Mailbox of their Organization, and read one only on the same terms.

## App-Specific Commands

| Command                                                 | Purpose                                                                                                                                                                      |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm core:dev`                                         | Start development server on `:8787`                                                                                                                                          |
| `pnpm portless:dev`                                     | Web + Core via portless (repo root; named `https://core.sokosumi.localhost`)                                                                                                 |
| `pnpm portless:core`                                    | Core only via portless (still injects Web's named URL)                                                                                                                       |
| `pnpm core:build`                                       | Build for production                                                                                                                                                         |
| `pnpm --filter @sokosumi/core vercel-build`             | Vercel: `prisma:generate`, build, the bundle check, the schema layout check (`scripts/check-network-layout.mts`), then the guarded deploy (`prisma:deploy:network`)          |
| `pnpm core:start`                                       | Run production build                                                                                                                                                         |
| `pnpm --filter core lint`                               | Lint core app                                                                                                                                                                |
| `pnpm --filter core write-openapi-snapshot`             | Builds Core's workspace dependencies through turbo, then writes `packages/core-client/openapi-core.snapshot.json` (gitignored) from the in-memory v1 router for `openapi-ts` |
| `pnpm --filter @sokosumi/core-client generate:snapshot` | Runs the snapshot script + regenerates `packages/core-client/src/generated` (no running Core server)                                                                         |
| `pnpm --filter @sokosumi/core-client generate`          | Regenerates the Core client from `http://localhost:8787/v1/openapi.json` (Core must be running)                                                                              |

## Hono CLI

`@hono/cli` is a Core dev dependency. It runs the app in process through `app.request()` and prints JSON, so it needs no server and no port. From `apps/core`:

```bash
pnpm hono routes scripts/hono-cli-app.ts
pnpm hono request /health scripts/hono-cli-app.ts
pnpm hono snapshot scripts/hono-cli-app.ts > /tmp/before.jsonl
pnpm hono batch - scripts/hono-cli-app.ts < /tmp/before.jsonl
```

- **Always pass `scripts/hono-cli-app.ts`.** `src/index.ts` only starts the Node server, and `src/api.ts` default-exports `{ fetch }` for Vercel, not the Hono app. Without the file argument the CLI fails with `INVALID_APP`.
- **Keep the `pnpm hono` script.** It adds `--import tsx`. The CLI bundles its file argument into one ESM module, and Core's CommonJS dependencies (`dotenv`, `@vercel/oidc`) fail in that bundle with `Dynamic require of "fs" is not supported`. The entry imports `src/api.ts` by a runtime path so tsx loads Core unbundled. Do not chase `-e <package>` externals instead.
- **It runs on test values only.** The entry clears the inherited environment down to process plumbing (`PATH`, `HOME`, `TMPDIR`, locale, terminal), sets `src/test/env-defaults.ts`, points `DOTENV_CONFIG_PATH` at `/dev/null` so no `.env` file loads, and pins the database to a closed loopback port. Add a variable Core needs to `envDefaults`, never to the inherited list: an inherited or `.env` service setting (Redis, Blob, Sentry DSN) would reach the real service. `src/test/hono-cli-app.test.ts` loads the entry under a hostile `.env` and environment and fails on any non-loopback connection. Database routes answer as they do without a database (401, 503), so use it for routing, auth, validation and error shapes, not data.
- **Logs share stdout.** evlog writes to stdout before the CLI's JSON. Read from the first line that starts with `{`.
- **Check numeric destinations at the socket boundary.** Node's `net.connect()` passes a normalized `[options, callback]` array to `Socket.prototype.connect`, and numeric IPs bypass DNS. Unwrap the options before checking the host. Exercise the guard through `net.connect()` with a reserved non-loopback IP and an invalid port so a broken guard still sends no traffic.
- **To check a dependency upgrade, snapshot and replay.** `hono diff` runs both sides on the same `node_modules`, so it cannot see a package bump. Run `hono snapshot` on one version, install the other, run `hono batch -` with the lines, and compare the step results after removing `meta.timestamp` and `meta.requestId`. Batch steps carry no response headers; check headers with `hono request -i --plain`. For the OpenAPI document, compare `packages/core-client/openapi-core.snapshot.json` from `generate:snapshot` before and after.

## Managed Google Ads

- Use a Zernio workspace enabled for managed Google Ads, with a billing administrator's all-profile `ZERNIO_API_KEY`. Keep that key in Core. Each project opens its own profile, business and USD Google customer in UTC. The [managed account guide](https://docs.zernio.com/products/ads/zernio-ad-accounts) covers the eligibility rules and excluded industries. The implementation uses [API v2](https://zernio.com/openapi-v2.json).
- Add one private monthly Polar product per monthly CMO tier in each environment. Use `kind=ad-plan`, copy `tier` and `credits`, and set `basePriceCents` to the tier's normal monthly USD price in cents. Use one exclusive-tax USD unit price, minimum one unit, with graduated pricing. The first unit costs the plan price. Each additional unit through 2,501 costs $1. Leave `refillUnitCents` unset for existing dollar products or set it to `100` on new ones. The previous cent products (`refillUnitCents=1`, 250,001 units) keep their exact rate. Never relabel a price. New purchases prefer the dollar product when both exist. Keep tier changes on the same unit size. Growth at $500 with a $375 budget uses 376 units for $875 before tax. With $274.75 left, the $100.25 shortfall rounds up to $101 for a $601 invoice. The full payment brings the balance to $375.75 and the monthly limit stays $375. A covered target needs one plan unit only. Leave Customer Portal unit changes off. Keep the product metadata and price immutable while in use. Restart Core after catalog changes.
- A customer can skip monthly ad purchases, enter $5 to $2,500 in whole dollars or stop them at renewal. The $5 minimum applies only to a new target. Refills can be as small as $1. Checkout pins the reviewed quantity. Converting a standard monthly plan first switches to its same-price one-unit equivalent, then records the selected refill target for the next renewal. Test both steps in sandbox, including no immediate invoice and no change to the billing date. If scheduling fails after conversion, the one-unit plan has no ad charge.
- CMO signup sells the plan alone. The monthly checkout API also supports a plan and budget together. Core marks those checkouts with `marketingRefill=true` to distinguish them from legacy fixed purchases. Annual plans, free months and codes stay separate. Schedule changes for the next renewal. Only a signed paid order grants the project's USD ad credits. They carry forward independently of AI credits and the calendar-month Google spending cap. Stopping monthly purchases leaves the existing cap and balance intact. Campaign activation remains a separate approval.
- For optional extra purchases set `CMO_AD_POLAR_PRODUCT_ID` in Core to a one-time Polar product with `kind=ad-credits`. Core supplies a fixed USD amount per checkout. Leave it unset to hide extra purchases. Use the existing raw Polar webhook and the token scopes in `apps/core/scripts/polar-setup.sh`, including checkout reads and writes, product, subscription and order reads, and subscription writes. Subscribe to `order.paid`, `order.refunded`, `dispute.created`, `dispute.updated` and the existing subscription events. Redirects grant nothing.
- Enable and monitor `/sync/cmo-ad-refills` every five minutes. Each paid marketing invoice schedules plan-only units for the following renewal. In the last hour the job recalculates the shortfall using the project balance, including held funds and one-time purchases. Late costs appear in a later refill. A lower target retains excess funds. If Polar is unavailable the last confirmed quantity can still bill. Check pending units before renewal and reconcile unexpected charges against the signed order.
- Before enabling production, test a full renewal, zero spend, fractional-dollar refill, decrease, stop, extra purchase and reversal in Polar sandbox. Match each signed order ID against `cmo_ad_payment.polarOrderId`. For a payment alert check the organization, product, tax, discounts, amount, order and checkout before correcting and redelivering or refunding. A refund or dispute stops delivery and holds the project for review, including partial refunds. Reconcile settled spend and unspent credits before releasing a hold. A dispute win alone does not restart campaigns.
- Fund Zernio's shared USD workspace balance separately and configure provider auto-recharge if desired. Core never charges the company's card. Unconfirmed funds, a billing transition, unverified advertiser, changed provider fee or insufficient shared balance block launch. The project limit applies to ad spend. A campaign reserves up to twice its average daily budget per funded day, ends by month end UTC and does not renew itself. Pausing keeps the reservation. After the reporting window, actual spend determines the balance carried forward.
- Before transition, review existing Google campaigns with owners. CMO cannot pause ads in the old external account. Do not copy its credentials or reassign a managed customer. Keep payment and campaign history for reconciliation. The shared schema restricts hard deletion of projects with payment attempts or reservations. Resolve reversals, unused funds, reservations and provider account closure before archival.
- Verify with a test advertiser before release. Check email and document requests, account ownership, payment and webhook replay, cap readback, paused creation, owner launch, spend statements and a refund stop. Never run these checks against a paying customer.
