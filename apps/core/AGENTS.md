# Sokosumi Core API Agent Guidelines

Core is the Hono API (Node.js runtime) that owns all data access. Monorepo rules: [`../../AGENTS.md`](../../AGENTS.md). This file holds what every Core change needs; topic detail sits behind the pointers in [Where to look](#where-to-look).

## Layout

The live tree is `apps/core/src/`.

| Area                                                 | Role                                                                                        |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `routes/v1/`                                         | Versioned HTTP handlers (one file per method)                                               |
| `routes/auth/`, `routes/sync/`, `routes/well-known/` | Auth, cron/sync, discovery                                                                  |
| `routes/health/`                                     | Liveness `GET /health` (no DB call); readiness `GET /health/ready`; unauthenticated         |
| `routes/mcp/`, `lib/sokosumi-mcp/`                   | MCP server at `/mcp`: token check, tool registry, tool calls run through `/v1` in process   |
| `routes/image-studio-agent/`                         | Grant-authenticated surface the image-studio agent calls; no browser session                |
| `routes/webhooks/fal/`                               | fal completion callback for image jobs; ED25519 signature, not a session                    |
| `schemas/`                                           | Zod / OpenAPI                                                                               |
| `helpers/`                                           | Domain logic used by routes                                                                 |
| `lib/`                                               | Auth, Prisma (`lib/db/prisma.ts`), Hono, blob, Sentry, evlog                                |
| `lib/soko-bot/`                                      | Soko Bot control plane (sandbox + in-process adapters; contracts from `@sokosumi/soko-bot`) |
| `soko-bot-runner/`                                   | Agent loop bundled into each bot's Vercel Sandbox (calls Core `/v1/soko-bot-runtime`)       |
| `clients/`                                           | External HTTP clients                                                                       |
| `services/`                                          | Longer-lived / legacy service modules                                                       |
| `middleware/`                                        | Auth, org, workspace, coworker context                                                      |

Path alias: `@/*` maps to `src/*` (`tsconfig.json`), so `@/helpers/x` is `src/helpers/x`.

Shared packages:

- `@sokosumi/database` - Database layer with Prisma client, helpers, and (legacy) repositories. Consumed as TypeScript source and inlined by Core's `tsup` ([ADR 0035](../../docs/adr/0035-database-consumed-from-source.md)); it has no build, so Prisma's real types reach Core and JSON-column writes are checked. Writing `null` into a `Json?` column needs `Prisma.DbNull`.
- `@sokosumi/masumi` - Masumi protocol utilities (hash, agent client, schemas)
- `@sokosumi/soko-bot` - Soko Bot contracts (capabilities, persona, memory, tools). Core owns the control plane (`src/lib/soko-bot/`); the loop runs in a per-bot Vercel Sandbox (`src/soko-bot-runner`). The runner calls Core at `/v1/soko-bot-runtime` (`src/routes/v1/soko-bot-runtime`). In-process is the evaluation adapter. There is no `apps/soko-bot` deployable.

Email rendering lives in `@sokosumi/email`, not under Core `lib/email` or `locales/`.

## Where to look

Use the sections relevant to the change:

- **Routes**: adding, changing, or removing a `/v1` or `/sync` cron route; writing a response, an error, a datetime field, or a `GET` a Web page renders → [Core route patterns](../../docs/agents/core-route-patterns.md)
- **Data access**: opening a transaction, touching a Network model, or writing raw SQL → [Core data access](../../docs/agents/core-data-access.md)
- **Credits and agent pricing**: converting, charging, refunding, writing off, or granting credits; reading agent prices, availability, or payment-rail readiness → [Core credits](../../docs/agents/core-credits.md)
- **Tests**: writing, fixing, or debugging a Core test → [Core tests](../../docs/agents/core-testing.md)
- **Shared middleware or helpers**: changing a module every route loads (middleware `OpenAPIHonoWithAuth` mounts, shared `@/helpers`) → [keep heavy imports out](../../docs/agents/core-testing.md#keep-heavy-imports-out-of-every-request-modules)
- **Logging**: adding or changing a log, warning, error event, or cron event → [Core logging](../../docs/agents/core-logging.md)
- **Environment**: adding an environment variable, setting up a Core Vercel project, or running a Core script → [Core environment and commands](../../docs/agents/core-environment.md)
- **Hono CLI**: checking what a route answers, or comparing behaviour before and after a change or a Hono upgrade, without a server → `pnpm hono … scripts/hono-cli-app.ts` ([Hono CLI](../../docs/agents/core-environment.md#hono-cli))
- **Files and external services**: returning job or user files (`INPUT` / `OUTPUT` URLs), reading Blob files, calling Composio tools, or passing a caller's id to Stripe → [Core external services](../../docs/agents/core-external-services.md)
- **Auth**: Better Auth hooks, OAuth clients, CORS, `trustedOrigins`, rate limits, or Better Auth ID generation (schema changes to its tables) → [Auth](../../docs/agents/auth.md); OAuth provider / first-party sign-up (CMO, `prompt=create`, signed authorize query, user-create hooks): ADRs 0045, 0046, 0052 and the header of `lib/auth-sign-up-conversion.ts`
- **Soko Bot turns**: reviewing, debugging, or changing turn startup, cancellation, reconciliation, runtime fences, or watchdog recovery → [the lifecycle reference](docs/soko-bot-turn-lifecycle.md)
- **Coworkers**: vendor grants or early access → [Coworker integrators](#coworker-integrators)

## Hard rules

- **Latency target before code.** A new or changed `/v1` or `/auth` route targets the [latency target](../../docs/agents/read-performance.md).
- **Auth comes from the class.** Build routers with `OpenAPIHonoWithAuth` from `@/lib/hono`; it applies `authMiddleware` (`src/middleware/auth.ts`) itself, so never add it again with `app.use`.
- **Responses go through the helpers.** Never call `c.json()`. Return `ok` / `created` / `empty` from `@/helpers/response`; `throw` the `HTTPException` an error helper from `@/helpers/error` returns (a bare call does nothing). Success is `data` + `meta`, errors are `error` + `message` + `meta`, with clear, user-facing messages. A failed Zod schema answers **422**, not 400.
- **Direct Prisma, Network models through a scope.** New Core data access uses direct Prisma, written in a service module rather than a route file ([Database access](../../docs/agents/architecture.md#database-access); CI refuses it under `routes/`); Network models are reached only through a [Network scope](#network-scope). Shared models use the Core singleton (`import prisma from "@/lib/db/prisma"`) with type-safe includes and flatten helpers. Do not import a default `prisma` from `@sokosumi/database/client` in routes — that module exports `createPrismaClient` (used by `src/lib/db/prisma.ts`, tests, and scripts). Repositories may still appear in legacy services — do not introduce new repository usage in routes.
- **Transactions.** Default: no interactive `prisma.$transaction(async (tx) => …)` on a read-only GET; pass the default `prisma` (it holds a pool connection and causes **P2028**). When a path does need one: [Core data access](../../docs/agents/core-data-access.md#interactive-transactions-avoid-on-read-only-gets). Never `Promise.all` queries inside an interactive transaction (#2559). Flows that need `Serializable` use `serializableTransaction()` from `@/lib/db/transaction` and declare the 409.
- **Credits are BigInt cents (base 10^10).** Never expose cents in a request, response, or query parameter; convert at the boundary with `convertCentsToCredits()` / `convertCreditsToCents()` from `@sokosumi/utils`. Debits, refunds, write-offs, and grants each have one entry point ([Core credits](../../docs/agents/core-credits.md)).
- **Logs go through evlog.** Production code never calls `console` (Biome's `noConsole`); warnings and errors go on the request's wide event or a standalone event ([Core logging](../../docs/agents/core-logging.md)).
- **Tests set env in `src/test/setup.ts`** and fail on undeclared `console.error` / `console.warn` or warning and error logs ([Core tests](../../docs/agents/core-testing.md)).

**CMO Projects are read-only** ([ADR 0066](../../docs/adr/0066-cmo-projects-are-read-only-in-sokosumi.md)): a new Project-scoped write route outside `/v1/cmo/**` applies the lock (a path the matcher in `routes/v1/projects/cmo-project-lock.ts` covers, or a direct `requireNotCmoProject` call listed in `DIRECT_LOCKED` in `routes/v1/cmo-lock-responses.openapi.test.ts`) and declares the 409 `cmo_project_read_only` in its OpenAPI. That test checks only the routes it knows, so a route missing from both passes green while CMO Projects stay writable through it. Cuso has the same lock on `/soko-bots/{sokoBotId}/**` (`CUSO_WRITE_PATTERNS` in `routes/v1/soko-bots/cuso-lock.ts`); `cuso-lock.test.ts` lists every by-id write (any route whose first segment is a parameter, whether it is named `sokoBotId` or `id`) in `LOCKED`, `OPEN` or `GUARDED_IN_ROUTE` and fails on a new one until it is placed in one of them. An open route that can also reach CMO-managed work calls `requireNotCuso` on the authorized row, with the row's own workspace and `isMemberAskedSokoBotTurn` (never `requestedByUserId`: CMO assigns runners), and is listed in `DIRECT_LOCKED`. Admin routes under `/v1/admin/soko-bots/{sokoBotId}` that delete Cuso or change his look pass `refuseLiveCuso` to the service, which checks inside its write transaction (row lock or serializable) and before any billing effect; operator actions stay open.

## Handler actor menu (user-scoped auth)

Middleware authenticates the actor and may **attach** coworker
`X-Context-*` headers (`coworkerContextMiddleware`). Handlers must **not**
re-check actors with ad-hoc `if (actor === "coworker")` branches. Pick one
helper at the top of the handler:

| Helper                         | Import                                    | Use when                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requireUserContext`           | `@/middleware/auth`                       | Task/job grant-gated flows only. Coworker context may be **unbound** (no vendor grant yet) so delegated create can park as `GRANT_PENDING`.                                                                                                                                                                                                                                           |
| `requireAuthorizedUserContext` | `@/helpers/coworker-user-context-binding` | **Default** for user-scoped routes (profile, credits, projects, org metadata, …). Coworker must pass binding: DENIED/REVOKED → reject; GRANTED → allow; else baseline assignee/sibling task; else reject. A route that binds through it, directly or through a helper, wraps its route in `withCoworkerContextHeaderParameters` (`src/lib/hono-openapi-headers.test.ts` enforces it). |
| `requireOwnerUserContext`      | `@/middleware/auth`                       | Human/owner-only surfaces (notifications, history, billing, member lists, …). Interactive user session only; no coworker.                                                                                                                                                                                                                                                             |
| `requireUserAuthContext`       | `@/middleware/auth`                       | Must be the real interactive session user (admin role, consent). Rejects coworker.                                                                                                                                                                                                                                                                                                    |
| `resolveUserContext`           | `@/middleware/auth`                       | Task-collaboration routes that accept standalone coworker keys but still apply user-scoped gates (organization seat, Calendar beta). Returns the effective user, or `null` for a standalone coworker key.                                                                                                                                                                             |

**Data from other workspaces.** The binding authorizes the context workspace
only. An agent-callable route that returns data from the user's other
workspaces (organization lists, per-organization reads) passes those
organizations through `filterAuthorizedOrganizationIds`, so a vendor sees only
workspaces that granted it or hold its baseline task. Review checks this for
every route on the agent allowlist.

Policy details and decision order: `src/helpers/coworker-user-context-binding.ts`
and the `UserContext` JSDoc in `src/middleware/auth.ts`. Vendor grant semantics
for tasks: [`docs/coworker/vendor-workspace-grants-api.md`](../../docs/coworker/vendor-workspace-grants-api.md).

`authMiddleware` sets `c.var.authContext` (`AuthenticationContext` in `src/middleware/auth.ts`). It is a union on `actor`: `"user"`, `"coworker"`, or `"sokoBot"`. Do not branch on `actor` in a handler, and do not read `c.var.authContext` directly: pick one helper from the menu above. `authMiddleware` lists the credentials it accepts.

## Network scope

Mainnet and Preprod get one schema each beside `shared`; a Network model is one listed under `network` in `packages/database/prisma/network-tables.json`. New code reaches a Network model only through a Network scope ([ADR 0081](../../docs/adr/0081-network-models-are-reached-through-a-network-scope.md)); code that touches only shared models keeps the default `prisma`. Where the scope comes from, its two sides, transactions, cron writes and tests: [Core data access](../../docs/agents/core-data-access.md#network-scope).

## Raw SQL

Raw SQL names the schema of every table and enum type it uses with `sharedTable`, `netTable`, `sharedType` and `netType` from `@sokosumi/database/sql-tables`. Typing, the CI prepare step and its limits: [Core data access](../../docs/agents/core-data-access.md#raw-sql).

## Soko Bot turns

- A bot runs one foreground turn at a time: starting another while one runs throws `SokoBotTurnInProgressError` (`soko-bot-control-plane.service.ts`). Work that must follow a turn, such as a plan after research, cannot start inside it; start it when the turn settles.

## Coworker integrators

Vendor workspace grants gate coworker access beyond assignee/vendor-sibling
baseline. **`GRANT_PENDING`** parks delegated creates until a human approves.

**Read first:** [`docs/coworker/vendor-workspace-grants-api.md`](../../docs/coworker/vendor-workspace-grants-api.md)

Coworker **early access** (human pick/use of non-whitelisted coworkers in a
workspace) is a separate axis — see
[`docs/coworker/coworker-workspace-access-api.md`](../../docs/coworker/coworker-workspace-access-api.md).

Key implementation files:

- `src/helpers/vendor-grants.ts` — grant request, unpark, error kinds
- `src/helpers/access-control.ts` — coworker read/collaboration/comment gates; human workspace usability
- `src/helpers/coworker-workspace-access.ts` — propose / approve / deny / revoke early access
- `src/routes/v1/tasks/*` — list, create, mutations
- `src/schemas/task.schema.ts` — OpenAPI task fields (`grantResumeStatus`, `pendingVendorGrantId`)
- `src/schemas/coworker-workspace-access.schema.ts` — early-access DTO

## Additional Rules

- [Avoid re-exports](../../.cursor/rules/avoid-re-exports.mdc) – import from the canonical package; no passthrough re-export modules
- [Utils vs database helpers](../../.cursor/rules/utils-vs-database.mdc) – shared pure helpers in `@sokosumi/utils`; Prisma-backed logic in `@sokosumi/database`
- In PostgreSQL suites, mock a shared module by spreading `importOriginal` and stubbing only what the test keeps out (delivery, providers). A full replacement breaks in the merge queue when `main` or your branch adds an export the code now calls.

## References

- [Hono Documentation](https://hono.dev/)
- [Hono Node.js Server](https://hono.dev/getting-started/nodejs)
- [Better Auth Hono Integration](https://www.better-auth.com/docs/integrations/hono#middleware)
