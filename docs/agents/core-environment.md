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

- Schema for free credits (`FREE` reference type, `credit_bucket.referenceNote`) is applied automatically by Core’s Vercel build (`pnpm vercel-build` → `prisma migrate deploy` after a successful app build). Ensure pending migrations are committed before deploying Core.

**Cuso email** ([ADR 0093](../adr/0093-cuso-answers-email-through-his-chat-room.md), [ADR 0094](../adr/0094-cuso-email-threads-live-in-resend-inboxes.md)). All optional. The email channel needs all three; leave them unset to keep it off.

- `RESEND_INBOUND_WEBHOOK_SECRET` — signing secret (`whsec_…`) of the Resend webhook that sends `inbox.email.received` to `POST /v1/webhooks/resend/inbound`. Separate from `RESEND_NEWSLETTER_WEBHOOK_SECRET`.
- `CUSO_EMAIL_FROM` — the bare address of Cuso's Resend Inbox, which members write to and Cuso replies from: `cuso@sandbox.cmo.xyz` in production (later `cuso@cmo.xyz`, SOKD-719). Its domain must be verified for sending in the Resend account of `RESEND_API_KEY`.
- `CUSO_EMAIL_INBOX_ID` — the id of that inbox (`GET /inboxes`, or the inbox's page in Resend). The webhook names the inbox by id, and Core handles only events for this one.

[ADR 0094](../adr/0094-cuso-email-threads-live-in-resend-inboxes.md) moves Email threads into Cuso's Resend Inbox. SOKD-735 adds `CUSO_EMAIL_INBOX_ID`, the inbox's Resend id, and SOKD-736 removes `CUSO_EMAIL_REPLY_DOMAIN` and `CUSO_EMAIL_REPLY_SECRET`: Resend threads replies itself, so there is no Reply-To token.

**Operations:**

- Production: `sandbox.cmo.xyz` is a Resend domain verified for sending, with receiving on (Resend's MX). `cuso@` there is a Resend Inbox with `from_name` "Cuso"; its built-in agent stays off. Resend keeps every email and threads replies itself; Core keeps one row per thread and marks outcomes as labels on the thread (ADR 0094).
- Previews have no inbox of their own for now, so leave the three unset there: Cuso email is off on previews. Local Core never uses production's webhook secret. A Resend webhook receives the events of every inbox of its Resend team, so Core ignores events for any inbox other than `CUSO_EMAIL_INBOX_ID`.

## App-Specific Commands

| Command                                                 | Purpose                                                                                                                                                                      |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm core:dev`                                         | Start development server on `:8787`                                                                                                                                          |
| `pnpm portless:dev`                                     | Web + Core via portless (repo root; named `https://core.sokosumi.localhost`)                                                                                                 |
| `pnpm portless:core`                                    | Core only via portless (still injects Web's named URL)                                                                                                                       |
| `pnpm core:build`                                       | Build for production                                                                                                                                                         |
| `pnpm --filter @sokosumi/core vercel-build`             | Vercel: `prisma:generate`, build, the bundle check, the schema layout check (`scripts/check-network-layout.mts`), then `prisma migrate deploy`                               |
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
