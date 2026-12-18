# Sokosumi Monorepo

Sokosumi is a marketplace platform. This monorepo is the web app, the Core API, native Apple apps, the developer CLI, and shared packages.

Sokosumi Social supports connecting, scheduling, and publishing on X, YouTube, LinkedIn, Instagram, and Facebook in every workspace. TikTok is on for every workspace when Core has a Zernio key, and stays Coming soon without one. Other platforms remain Coming soon. Ads is open in every workspace. See the [Social API notes](docs/coworker/social-posts-api.md) for publishing rules and access.

## Project Structure

```
sokosumi/
├── apps/
│   ├── web/         # Next.js 16 web app (TypeScript, Tailwind, Shadcn UI)
│   ├── core/        # Hono API — owns all Postgres/Prisma access
│   ├── cmo/         # Next.js 16 CMO app at app.cmo.xyz (Sign in with Sokosumi; no database)
│   ├── apple/       # Native macOS — Xcode (outside turbo and Biome)
│   └── cli/         # Developer CLI — Ink TUI and headless commands (SPEC + VISION)
├── packages/
│   ├── database/    # @sokosumi/database — Prisma schema, client, helpers
│   ├── core-client/ # @sokosumi/core-client — generated TypeScript client for Core's /v1 API
│   ├── masumi/      # @sokosumi/masumi — protocol clients, hash, schemas
│   ├── utils/       # @sokosumi/utils — client-safe helpers
│   ├── net/         # @sokosumi/net — SSRF-safe fetch and outbound webhook transport
│   ├── email/       # @sokosumi/email — renderers and locales
│   ├── ai-provider/ # @sokosumi/ai-provider — Sokosumi AI SDK provider
│   └── soko-bot/    # @sokosumi/soko-bot — Soko Bot contracts (loop runs in per-bot Vercel Sandboxes; Core is the control plane)
├── docs/            # Agent, domain, coworker, and design docs
├── scripts/         # local-env, agent-db, CI helpers
├── skills/          # First-party agent skill sources
├── biome.jsonc      # Root Biome configuration
├── turbo.json       # Turborepo task graph
├── package.json     # Monorepo root config
└── pnpm-workspace.yaml
```

- **apps/web/**: User-facing web application (Next.js 16, React 19.3, Tailwind CSS, Shadcn UI, next-intl). Reaches data only through the Core API — it does not use Prisma.
- **apps/core/**: Hono API on Node.js. All database reads and writes live here.
- **apps/cmo/**: CMO at app.cmo.xyz (Next.js 16). A separate product that signs in with Sokosumi through Core's OAuth provider; it has no database.

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) 26.x
- [pnpm](https://pnpm.io/) 12 (monorepo package manager; pin is `packageManager` in the root `package.json`)

### Clone and Install

```bash
git clone https://github.com/masumi-network/sokosumi.git
cd sokosumi
pnpm install
```

### Setup Environment

```bash
pnpm env:bootstrap
```

Copies `apps/web/.env.example` and `apps/core/.env.example` to `.env` when missing, replaces Zod-breaking placeholders, and comments production `BETTER_AUTH_COOKIE_DOMAIN` in `.env` (portless injects `sokosumi.localhost` at runtime). Grok copies (`.git/grok-worktree-source`) and linked git worktrees reuse the primary checkout `.env` so `BETTER_AUTH_SECRET` / `DATABASE_URL` match — unless the worktree already has a unique secret.

One-time on a machine, start the portless HTTPS proxy (port 443, may prompt for sudo) and trust the local CA if `portless doctor` says it is untrusted:

```bash
pnpm exec portless trust    # once, if CA is not trusted
pnpm portless:proxy         # HTTPS on 443
```

## Development

Named local URLs (worktree-safe). Linked worktrees get a branch prefix (`https://<branch>.web.sokosumi.localhost`):

```bash
pnpm portless:dev     # web + core
pnpm portless:web     # web only (still prints and injects both named URLs)
pnpm portless:core    # core only
pnpm portless:cmo     # CMO only
```

- Web: `https://web.sokosumi.localhost` (`pnpm portless:url web`)
- Core: `https://core.sokosumi.localhost` (`pnpm portless:url core`) — OpenAPI at `/v1/openapi.json`
- CMO: `https://cmo.sokosumi.localhost` (`pnpm portless:url cmo`)

Grok/Cursor copies under `.grok/worktrees/` are not git worktrees, so portless cannot prefix the branch. `pnpm portless:dev` prefixes the directory basename (`https://3877.web.sokosumi.localhost`) and uses `--force` so a leftover process cannot keep Core from starting. Restarting kills the previous process for that name. Linked `git worktree add` checkouts (including `.worktrees/`) keep Portless's branch prefix only — do not stack a second basename. Always print URLs with `pnpm portless:url web` / `core` (bare `portless get web.sokosumi` skips the Grok basename).

`portless:web` and `portless:core` still wire `WEB_APP_BASE_URL` / `BETTER_AUTH_URL` / `CORE_APP_BASE_URL` from those named URLs; `portless:cmo` passes none of them. Start the other named host separately; classic `:3000` / `:8787` is not in play.

Classic single-checkout ports still work:

```bash
pnpm web:dev    # http://localhost:3000
pnpm core:dev   # http://localhost:8787
```

Agents should use `verify-sokosumi launch` (see [AGENTS.md](./AGENTS.md)) so `.env`, the 443 proxy, and named URLs stay in sync.

Other available scripts:

- `pnpm build` — TypeScript build
- `pnpm check` — Biome check
- `pnpm effects:check` — Direct-effect baseline check for Web and CMO
- `pnpm typecheck` — workspace typecheck
- `pnpm format` — Write Biome formatting (not the gate)

The husky hook runs `pnpm precommit` (`pnpm check && pnpm effects:check && pnpm typecheck`). CI gates `Biome` (which runs `biome check .` and the full `no-direct-effects` suite against the base SHA) and `Typecheck`.

## Testing

- The monorepo uses Vitest for unit tests.
- Name tests `*.test.ts(x)` and place them next to the source they cover (`foo.test.ts` beside `foo.ts`). Use `__tests__/` only when a test does not map 1:1 to a single source file.
- Run all workspace tests from the repo root with `pnpm test`.
- Run a single workspace with `pnpm --filter web test`, `pnpm --filter core test`, or `pnpm --filter @sokosumi/<package> test`.

## Deployment

- **Production:** A push to `main` production-deploys web and core on both mainnet and preprod, CMO on mainnet, and the CMO.XYZ website (`apps/cmo-website`, project `cmo-website`, www.cmo.xyz), through Vercel Git (`git.deploymentEnabled` allows `main` only). The two old Preprod projects are frozen: `scripts/ci/vercel-ignore.mjs` skips every build there, by project id or `NETWORK=Preprod`. Each other project skips a push that changed neither its app nor a workspace package it depends on: `ignoreCommand` runs `scripts/ci/vercel-ignore.mjs`, which asks `turbo query affected`. Keep the Vercel project setting "Skip deployments when there are no changes to the root directory or its dependencies" off; it adds a Skipped row per project to every PR's Vercel comment. There is no GitHub Actions or GitHub Release production path for web, core, CMO, or the CMO.XYZ website. The Mac app DMG ships from GitHub Actions.
- **Production redeploys:** The ignore step always builds the last successfully deployed commit. To force a build of an older or previously canceled production deployment, uncheck **Use project's Ignore Build Step** in Vercel's [Redeploy dialog](https://vercel.com/docs/project-configuration/project-settings#ignore-build-step-on-redeploy); the SHA comparison cannot distinguish that redeploy from its original push.
- **Preview:** Only a comment from someone with repository write access on an open PR can deploy. On a PR from a fork, the comment must also name the full 40-character head commit SHA (`/deploy mainnet <sha>`): the commenter approves that reviewed commit, which then builds with preview secrets and a Neon copy of production data. A different or missing SHA is refused, and later pushes to the fork never deploy or renew on their own. Vercel does not comment on a fork PR, so after a successful deploy the workflow posts each project's branch-alias URL, state, and approved SHA in one comment, edited in place on later deploys. `/deploy` shows help; `/deploy mainnet` deploys the preview, and `/deploy all` does the same. **Preprod previews are gone:** the old Preprod is frozen, so a command that names `preprod` replies that nothing was deployed and deploys nothing (`/deploy all` and `/deploy mainnet preprod` still deploy Mainnet and say Preprod was skipped). Mainnet also deploys CMO, which signs in against the PR's mainnet Core preview, and the CMO.XYZ website when the PR changes `apps/cmo-website/`. Opening, updating, or reopening a PR creates nothing. Commands must start the first line. A PR that changes nothing under `apps/web/`, `apps/core/`, `apps/cmo/`, `apps/cmo-website/`, or `packages/` (docs only, or an empty commit) is skipped; `/deploy mainnet --force` deploys it anyway with the same apps as a plain `/deploy` and says so in a reply. `--force` is refused on fork PRs.
- **Preview database:** Actions creates or reuses `preview/gh-<repo-id>-pr-<number>` in the mainnet Neon project, branching from its default production branch. It writes pooled `DATABASE_URL` and direct `DATABASE_URL_UNPOOLED` as encrypted, Git-branch-scoped Preview variables on Core only. Both build and runtime receive them. A copy of production after the Network switch also gets the three `DATABASE_SCHEMA_*` names, `NETWORK_PREPROD_ENABLED=false` and its parent's endpoint digest, and Core's build rebinds the copy to the preview before it migrates. Production usually runs ahead of a PR branch, so a preview copy may hold Network migrations the PR does not have yet: the deploy counts them as up to date (`status=up-to-date newer=<n>`). A PR with its own new migration in that schema is refused (`ledger=L-MISMATCH`) until `main` is merged into the PR; production deploys refuse any newer migration (`ledger=L-AHEAD`). Redeployment preserves preview data and renews its 24-hour expiry. Each new commit to the PR also renews existing preview databases for 24 hours, without deploying or creating databases. Fork PRs get neither renewal nor a variable scoped to their fork branch. Vercel refused variables scoped to `refs/pull/<number>/head`, so each approved `/deploy` points `preview-fork/pr-<number>` here at the approved SHA, and the preview builds and scopes its variables to that branch. GitHub starts no workflow run for that push (`GITHUB_TOKEN` writes it), and later fork pushes never move it. A fork PR that changes a Vercel config file (`vercel.json`) gets no preview: Vercel reads it from that branch. `preview-fork/` is reserved; `/deploy` refuses a same-repo PR from it. Their database expires 24 hours after the last approved `/deploy`. Expiry deletes preview-only data; `/deploy mainnet` recreates an expired database from its parent.
- **Cleanup:** Closing or merging the PR deletes its tagged Vercel deployments, owned Core environment variables, and managed Neon branches. Daily reconciliation at 03:17 UTC (also available through **Run workflow**) retries missed closes, and is the only cleanup for fork PRs; it also deletes their `preview-fork/pr-<number>` branch. Deploy, reset, commit renewal, and cleanup share a per-PR queue and recheck PR state. Protected/default databases, production deployments, legacy `preview/<git-branch>` databases, and cloud-agent databases are excluded. Native Neon expiry bounds database cost even if GitHub cleanup fails. An open PR whose database expires needs another `/deploy mainnet` before its preview works again. Cleanup touches Mainnet resources only and makes no call to the frozen Preprod. Preview deployments and branch env vars that already exist in the two frozen Preprod Vercel projects are no longer removed by CI; they go when the owner deletes those projects. An old Preprod Neon branch is no longer renewed and expires 24 hours after its last successful provision or renewal.
- **Preview database reset:** `/reset-db mainnet` (or `/reset-db all`, the same; `preprod` resets nothing) replaces an existing managed preview with a new copy of its parent whose Stripe ids are cleared, then redeploys Core. `/deploy mainnet --reset-db` resets, then deploys like `/deploy` without the CMO.XYZ website (it has no database); without a network it shows help. The flag must be on the first line. Preview-only data is lost. Use this after renaming a migration already applied in the preview. A Core build log with `deployment destination refused` means the preview database was copied before the Network switch: comment `/deploy mainnet --reset-db`. Not available on fork PRs: the reset redeploys the current head, which nobody approved.
- **Database migrations:** Core's Vercel build runs the guarded deploy (`prisma:deploy:network`) after a successful app build and before activation; it applies the two Network histories ([`packages/database/AGENTS.md`](./packages/database/AGENTS.md#migrations)). Preview builds require `DATABASE_URL_UNPOOLED`; production continues using the integration's URLs. Web never receives database credentials or runs migrations. See [Core deployment](./apps/core/README.md#deployment-vercel).

## Contributing

- We use [GitHub Flow](https://docs.github.com/en/get-started/using-github/github-flow) for branching and pull requests.
- Follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for commit messages and PR titles.
- See code style and contribution guidelines in the respective package folders.

## License

This project is licensed under the [MIT License](./LICENSE)
