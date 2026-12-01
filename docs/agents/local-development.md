# Local development and browser verification

Required when the matching trigger in [AGENTS.md](../../AGENTS.md) applies.
Commands and backticked paths are relative to the repository root unless stated otherwise.

## Environment & Tooling

### Dependencies

- **Pin exact versions** for all external npm packages in workspace `package.json` files (no `^`, `~`, `>=`, or `*` ranges). Use `workspace:*` only for monorepo-internal packages. See [Pinned dependencies](../../.cursor/rules/pinned-dependencies.mdc).

### Prerequisites

- Node.js 26.x
- pnpm package manager

### Setup

1. Run `pnpm install` at repo root
2. `pnpm env:bootstrap` — copies `.env.example` → `.env` (web + core) and sanitizes placeholders / the `BETTER_AUTH_COOKIE_DOMAIN` trap. Grok/git worktrees reuse the primary checkout `.env` (`BETTER_AUTH_SECRET`, `DATABASE_URL`) unless the worktree already has a unique secret. Do not leave `<…>` values; optional URL keys must be omitted, not set to `dummy`
3. One-time per machine: `pnpm exec portless trust` if `portless doctor` reports an untrusted CA, then `pnpm portless:proxy` (HTTPS **443**, may sudo). Fail if the URL is `:1355` / `http://` — do not drive the fallback
4. Bootstrap database: `pnpm prisma:migrate:dev`, or with a Neon key `pnpm db:up` for a branch of production per worktree ([`agent-database.md`](./agent-database.md)). Prisma loads `.env` only from `packages/database`, and `env:bootstrap` does not write one. Without it or an exported `DATABASE_URL`, `prisma:migrate:*` targets the placeholder URL in `prisma.config.ts` and fails with `P1010`, which looks like a permissions error
5. Generate Prisma clients: `pnpm prisma:generate`

A fresh git worktree has no `node_modules`. Until steps 1 and 5 have run there, Core tests fail with `Failed to resolve entry for package "@sokosumi/database"` and the husky hook exits 127; both read like a broken package, not a missing setup step. Web tests need the install but not Prisma generation, because they alias the source.

## Commands

Full list is in root `package.json`. Agents typically need:

| Command                                  | Purpose                                                                                        |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `pnpm portless:dev`                      | Web + Core via portless (worktree-safe named URLs)                                             |
| `pnpm portless:web` / `core`             | One app via portless (still injects both named URLs)                                           |
| `pnpm portless:cmo`                      | CMO via portless (`cmo.sokosumi`)                                                              |
| `pnpm portless:proxy`                    | Start portless HTTPS proxy on 443                                                              |
| `pnpm portless:url web` / `core` / `cmo` | Print this checkout's named HTTPS URL                                                          |
| `pnpm check`                             | Repo-wide Biome (`biome check .`)                                                              |
| `pnpm typecheck`                         | Turbo typecheck                                                                                |
| `pnpm test`                              | Turbo tests                                                                                    |
| `pnpm test:quick`                        | Vitest tests affected since their last run, via Turbo                                          |
| `pnpm test --force`                      | Full Turbo test run without replaying cached results                                           |
| `pnpm prisma:generate`                   | Generate Prisma clients                                                                        |
| `pnpm prisma:migrate:dev`                | Dev migrations                                                                                 |
| `pnpm prisma:migrate:deploy`             | Apply migrations                                                                               |
| `pnpm chatgpt-plan:login`                | Run local OpenAI calls on your own ChatGPT plan ([evals](./evals.md#on-your-own-chatgpt-plan)) |

Prefer the turbo entry points above over `pnpm --filter <workspace> <task>`. A filter-run invokes the package script directly and skips turbo's graph, so `prisma:generate` never fires. On a checkout where the client has not been generated that surfaces as a wall of `Module '"@sokosumi/database"' has no exported member 'Job'` — a missing client, not a broken change. Run `pnpm prisma:generate` first when you do need a filter-run.

### Running & known local gotchas

- Start services: **`pnpm portless:dev`** (or `.cursor/skills/verify-sokosumi/bin/verify-sokosumi launch`). URLs: `pnpm portless:url web` and `pnpm portless:url core` (git worktrees prefix the branch; Grok copies under `.grok/worktrees/` prefix the directory basename, e.g. `3877.web.sokosumi.localhost`). Do not use bare `portless get web.sokosumi` in Grok copies. Launch uses `--force` and stops the other app if Core/Web exits. Core OpenAPI at `$CORE_URL/v1/openapi.json`. Classic `pnpm core:dev` / `pnpm web:dev` still bind `:8787` / `:3000` when nothing else owns those ports. Cloud VM `start` may still wrap `pnpm dev`; local worktree agents must use portless so stacks do not collide.
- **Computer-use login (mandatory order — do not invent users):**
  1. Run `verify-sokosumi doctor` and read `verify_credentials_email=` / `verify_credentials_password=` (`set` | `unset`). Those come from environment secrets `VERIFY_SOKOSUMI_EMAIL` / `VERIFY_SOKOSUMI_PASSWORD` (aliases `login_email` / `login_pwd`).
  2. **Prefer** `.cursor/skills/verify-sokosumi/bin/verify-sokosumi sign-in` (agent-browser) for auth. The harness reads the password from the process env without the model needing to type a Runtime Secret. Only after a session exists should computer-use drive UI.
  3. If computer-use must type the form, follow the sign-in recipe in [verify-sokosumi](../../.cursor/skills/verify-sokosumi/SKILL.md) and [features/sign-in.md](../../.cursor/skills/verify-sokosumi/features/sign-in.md). Never print the password. **`VERIFY_SOKOSUMI_EMAIL` must be an Environment Variable** (not Runtime Secret) so the model can read which account to use — Runtime Secrets redact as `[REDACTED]` in tool output. A Runtime Secret password cannot be typed by computer-use; use the harness instead.
  4. **Never invent** random `/signup` users (`you-*@sokosumi.test`, timestamp emails, etc.) for general UI proof. If `verify_credentials_*=unset` and Alice fixtures fail (`fixture_auth=fail`), **stop and report missing secrets** — do not improvise an account. Signup is only for testing signup itself (see [`.cursor/skills/verify-sokosumi/features/sign-up.md`](../../.cursor/skills/verify-sokosumi/features/sign-up.md)).
  5. Cloud-agent fixture accounts and when they apply: [`agent-database.md`](./agent-database.md). Login recipe: [verify-sokosumi](../../.cursor/skills/verify-sokosumi/SKILL.md).
- **OAuth / email code:** Google and Microsoft do **not** work with placeholder credentials, and no email is sent. Sign-up needs the emailed code, with or without a password ([ADR 0050](../adr/0050-password-sign-up-proves-the-address.md)). In development Core also prints every code to its console as `[email code] <address>: <code>`, so `/signup` and code sign-in work locally — sign up only when testing signup itself.
- **Agents catalog:** on a Neon agent branch forked from production, catalog/billing data comes from the parent. On empty local Postgres, `GET /v1/agents` / `/v1/categories` may 500 until `credit_cost` has rows (admin `POST /v1/credit-costs` / `/admin` UI) — missing data, not a broken build.
- **Realtime (Ably) is unconfigured:** `POST /api/ably/auth` proxies Core `POST /v1/realtime/ably-token`; chat pages surface a "Something went wrong" modal when Core `ABLY_SUBSCRIBE_ONLY_KEY` / `ABLY_PUBLISH_ONLY_KEY` are placeholders. Optional; unrelated to setup.
- **Turnstile:** `pnpm env:bootstrap` fills in Cloudflare's always-pass test keys only where no key is set, so a `TURNSTILE_SECRET_KEY` reused from the primary checkout stays real and rejects test-key tokens. Set the pair together (keys in the two `.env.example` files; web `3x…FF` forces the interactive checkbox) and restart Core after editing its `.env`. The widget renders in a closed shadow root, so the DOM shows only its container and the hidden `cf-turnstile-response` input.
- **Open dev servers on `localhost`, not `127.0.0.1`.** Next dev blocks its resources for other origins (Web allows only `localhost` and `*.localhost`), so on `127.0.0.1` the CMO sign-in form posts twice and the OAuth hand-back fails with `state_mismatch`.
- **Next dev reloads in a loop with `conflicting effects for the same key`** after route renames, rebases or big merges: stop the dev server, delete that app's `.next/dev` (or `.next`), and start it again. The cache is stale, not the code.
- Lint (`pnpm check`), tests (`pnpm test`), and type checks do **not** need the DB or the servers running.

### Masumi services

Set all four variables for each Network whose Masumi services you use. Mainnet uses `MAINNET_PAYMENT_API_URL`, `MAINNET_PAYMENT_API_KEY`, `MAINNET_REGISTRY_API_URL`, and `MAINNET_REGISTRY_API_KEY`. Preprod uses `PREPROD_PAYMENT_API_URL`, `PREPROD_PAYMENT_API_KEY`, `PREPROD_REGISTRY_API_URL`, and `PREPROD_REGISTRY_API_KEY`. Local setup leaves these choices to the developer. A missing or incomplete set prevents calls to that Network.
