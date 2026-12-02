# Skill and domain routing

Required when the matching trigger in [AGENTS.md](../../AGENTS.md) applies.
Commands and backticked paths are relative to the repository root unless stated otherwise.

## Agent skills

First-party sources in `skills/` are only `linear-requirement` (retired here — use Sokosumi Tasks), `steward`, and `translations`. `.agents/skills/<name>` is a symlink to that tree for those three, and `.agents/skills/sokosumi` links to the CLI's bundled [`apps/cli/skills/sokosumi/`](../../apps/cli/skills/sokosumi/) (each `.claude/skills/<name>` is a symlink to `.agents/skills/<name>`, so a new skill needs its own link). Other named flows live under `.agents/skills/`. For app work, resolve `apps/<app>/.agents/skills/<name>/` first, then `.agents/skills/<name>/`, then `skills/<name>/`. Read an app skill by path when it is absent from a root-started session’s catalog. Personal style plugins (`ponytail`, `i-have-adhd`) are installed at user scope rather than declared at project scope. Third-party skills (including the 27 promoted `mattpocock/skills`) live only under `.agents/skills/` — at the repo root for shared skills, or under `apps/<app>/.agents/skills/` (with `apps/<app>/skills-lock.json` beside it) when the skill is scoped to one app, mirroring `apps/core/.agents/skills/`. Web UI implement/review: follow [`apps/web/AGENTS.md`](../../apps/web/AGENTS.md) and the Jakub skills under [`apps/web/.agents/skills/better-ui/`](../../apps/web/.agents/skills/better-ui/) (and siblings `better-typography`, `better-colors`, `better-accessibility`, `better-layout`, `better-writing`, `better-interface`, `interface-review`, `explain-interface`, `variant`, `break`), plus the root [`modern-web-guidance`](../../.agents/skills/modern-web-guidance/SKILL.md) for current HTML, CSS, and client-side platform APIs. Adding a shadcn component or block: [`shadcn-add`](../../apps/web/.agents/skills/shadcn-add/SKILL.md).

### Manage installations with the skills CLI

Use `npx skills` to install, remove, update, or change the scope of managed skills.
Run it from the owning directory: the repository root for shared skills,
`apps/web` for Web skills, or the corresponding app/package directory. Let the CLI
write skill files, agent links, and `skills-lock.json`; do not move managed skill
folders or edit their lock entries by hand. For a scope change, install through
the CLI in the destination, verify its listing, then remove the old registration
through the CLI in the source scope.

For the Web UI skills, run from `apps/web`:

```bash
npx skills add jakubkrehel/skills --skill better-ui better-typography better-colors better-accessibility better-layout better-writing better-interface interface-review explain-interface variant break --agent codex claude-code --yes
npx skills list
```

Use `npx skills update --project` from that same directory to manage updates.

### Next.js (apps/web only)

App Router skills live under `apps/web/.agents/skills/`. They register only once a file under `apps/web/` is open, so name them yourself rather than waiting for them to appear. `next-partial-prefetching-adoption` owns the instant-navigation sweep — the `instant` route export, `instant-shell-url-data`, `blocking-prerender-*`. `next-cache-components-adoption` and `next-cache-components-optimizer` own `cacheComponents`, `use cache` and static shells. `next-dev-loop` verifies a change against a running `next dev`; reach for it before hand-rolling curl against the dev log, which names the route but not the cause. File conventions, RSC boundaries, and upgrade guides are the generated Next.js block in [`apps/web/AGENTS.md`](../../apps/web/AGENTS.md) and `node_modules/next/dist/docs/` (resolved from that app). `next-best-practices`, `next-cache-components`, and `next-upgrade` no longer ship as skills (`vercel-labs/next-skills`); do not reinstall them. Also `better-auth-best-practices`, `vercel-react-best-practices`, `vercel-composition-patterns`, `vercel-react-view-transitions`, `web-design-guidelines`.

### Evlog (Core only)

Core HTTP logging uses evlog. Conventions live in [`apps/core/AGENTS.md`](../../apps/core/AGENTS.md) (the `<!-- evlog:start -->` block plus Sokosumi constraints). Skills are under `apps/core/.agents/skills/` (`review-logging-patterns`, `build-audit-logs`, `analyze-logs`). Do not add `evlog/next` to Web. Do not run `evlog agents` at the repo root.

### Sentry (errors)

Web (`@sentry/nextjs`, `apps/web/sentry.*.config.ts`) and Core (`apps/core/src/lib/sentry.ts`, plus evlog's Sentry Logs drain) report to Sentry org `masumi`; Web's project is `sokosumi`. Query it through the Sentry MCP connector when the session has one, otherwise [`.agents/skills/sentry-cli/`](../../.agents/skills/sentry-cli/). Both stay silent without a DSN, so local and cloud-agent runs report nothing.

A reported Core `requestId` (it is in every error body's `meta`) is one query in Sentry Logs, region `https://de.sentry.io`: `requestId:<id>`. Its wide event carries `actor` (`user`, `coworker`, `sokoBot`, or none when authentication failed), `path` (the route template) and `tags[status,number]`, which together tell which credential made the call and how it ended. Filter across requests by `path` and `actor`; `user.id` is not a searchable attribute.

### Polar (CMO plans)

CMO sells its plans and Project top-ups through Polar ([ADR 0068](../adr/0068-cmo-sells-its-plans-through-polar.md)). Core already owns checkout, webhooks, the customer portal, and `apps/core/scripts/polar-setup.sh`. When changing that billing, load [`polar-integration`](../../.agents/skills/polar-integration/), [`polar-testing`](../../.agents/skills/polar-testing/), [`polar-migration`](../../.agents/skills/polar-migration/), and [`setup-polar`](../../.agents/skills/setup-polar/). Extend those Core routes.

### Ably (realtime)

Chat, typing, presence, and notification push use Ably. Core signs client tokens at `POST /v1/realtime/ably-token`; Web proxies that at `POST /api/ably/auth`. Channel and key rules: [ADR 0022](../adr/0022-channel-based-push-delivery.md), [ADR 0033](../adr/0033-typing-rides-its-own-ephemeral-channel.md), [ADR 0055](../adr/0055-realtime-channels-are-scoped-outside-production.md). Load [`using-ably`](../../.agents/skills/using-ably/) when changing that integration, and [`debugging-with-ably-cli`](../../.agents/skills/debugging-with-ably-cli/) when a message, presence update, or token auth fails. Placeholder keys locally: [local development](./local-development.md).

### Apple (apps/apple only)

Native SwiftUI work uses `swiftui-expert-skill` (from `avdlee/swiftui-agent-skill`), installed app-scoped under `apps/apple/.agents/skills/` — never the repo root. Load it when writing, reviewing, or refactoring SwiftUI for macOS/iOS. Install or update with `apps/apple` as cwd: `npx skills add https://github.com/avdlee/swiftui-agent-skill -s swiftui-expert-skill -y`. The repo's second skill, `update-swiftui-apis`, is intentionally not installed (skill maintenance; requires Sosumi MCP).

Parity rows run one per fresh session: the user types `/apple-parity-next`, optionally with a row id such as `/apple-parity-next 24h` (user-invoked, [`.agents/skills/apple-parity-next/`](../../.agents/skills/apple-parity-next/)), which carries the next `apps/apple/PARITY.md` row from dispatch to a merged PR.

### New in Sokosumi

The user types `/create-new-in-sokosumi` with a PR, a description or screenshots (user-invoked, [`.agents/skills/create-new-in-sokosumi/`](../../.agents/skills/create-new-in-sokosumi/)). It renders a release announcement image from the design-system template and shows it in the reply.

### Ask Matt

Main engineering flow. Use the `ask-matt` skill ([`.agents/skills/ask-matt/`](../../.agents/skills/ask-matt/)) when choosing how to grill, spec, ticket, or implement.

### Steward

When watching a pull request, fixing its CI, or merging `main` into it, read [`.agents/skills/steward/`](../../.agents/skills/steward/). Commit, check, and preview rules stay in [`delivery.md`](./delivery.md).

### I have ADHD

When the i-have-adhd skill is present, follow it for all replies. Off: "stop adhd mode" / "normal mode". Provided by the `i-have-adhd` plugin.

### Ponytail

Always-on for coding work. Default **full**. Off: "stop ponytail" / "normal mode". Switch: `/ponytail lite|full|ultra`. I have ADHD owns replies; ponytail owns what gets built. Provided by the `ponytail` plugin. On-demand: `ponytail-review`, `ponytail-audit`, `ponytail-debt`, `ponytail-gain`, `ponytail-help`.

### Sokosumi Task implementation

Inside that flow, ship a Sokosumi Task that already has its spec in `description` with `/to-spec` then `/implement`. Draft PR, merged through the merge queue. Bugs and refactors without a written Task description skip `/to-spec`.

Do **not** invent or file Tasks during implement work. Filing a new requirement is a separate, explicit ask: load [`.agents/skills/sokosumi/`](../../.agents/skills/sokosumi/) and create the Task after approval (see [`issue-tracker.md`](../../docs/agents/issue-tracker.md)). The legacy [`linear-requirement`](../../.agents/skills/linear-requirement/) skill is retired for this repo (`disable-model-invocation`); do not publish new work to Linear.

### Translations

When deleting or changing `useTranslations()` / `getTranslations()` usage or `apps/web/messages/*.json` keys, follow [`.agents/skills/translations/`](../../.agents/skills/translations/).

### Sokosumi Tasks and CLI

To create, update, link, or move Sokosumi Tasks, read a Task spec, or drive the `sokosumi` CLI, load [`.agents/skills/sokosumi/`](../../.agents/skills/sokosumi/). Its "Track work as Tasks" section covers tickets, specs, priority, links, and status events. Spec reviews and `/implement` fetch the Task through that skill on **mainnet** (`--api-url https://api.sokosumi.com` for legacy keys) — never `--preprod` for this repo's `SOK*` / `SOKD*` tickets, and never through Linear.

### Verify Sokosumi

End-to-end launch, doctor, and browser proof for web + Core. First-party skill lives at [`.cursor/skills/verify-sokosumi/`](../../.cursor/skills/verify-sokosumi/) (not under `skills/`). Use `verify-sokosumi launch` / `doctor` / `sign-in` instead of inventing a local stack. Codex and Claude Code see it through `.agents/skills/verify-sokosumi` and `.claude/skills/verify-sokosumi` (symlinks). Quickest proof on any machine: `bin/local-stack up`, then `node bin/drive.mjs <journey>` for screenshots and a video.

### Issue tracker

Issues and specs live as Sokosumi Tasks. Load [`.agents/skills/sokosumi/`](../../.agents/skills/sokosumi/), then follow [`docs/agents/issue-tracker.md`](../../docs/agents/issue-tracker.md) for fetch/publish/wayfinding. Do not use Linear CLI or Linear MCP for this repo's tickets.

### Triage labels

Task status mapping for needs-triage / ready-for-agent / wontfix and related roles. See [`docs/agents/triage-labels.md`](../../docs/agents/triage-labels.md).

### Domain docs

Single-context: live `GLOSSARY.md` + `docs/adr/` at the repo root. See [`docs/agents/domain.md`](./domain.md).

**Cloud agent database:** [`docs/agents/agent-database.md`](../../docs/agents/agent-database.md) — ephemeral Neon branch per agent run via `DATABASE_URL`, provision/teardown, 72h idle TTL.

**Coworker integrators:** [`docs/coworker/vendor-workspace-grants-api.md`](../../docs/coworker/vendor-workspace-grants-api.md) — vendor workspace grants, `GRANT_PENDING`, Core API error kinds. [`docs/coworker/coworker-workspace-access-api.md`](../../docs/coworker/coworker-workspace-access-api.md) — coworker early access (per-workspace pilot, not VendorGrant).

**Soko Bot:** contracts in [`packages/soko-bot`](../../packages/soko-bot) (`@sokosumi/soko-bot`). Core is the control plane (`apps/core/src/lib/soko-bot/`); each turn's loop runs in a per-bot Vercel Sandbox (`apps/core/src/soko-bot-runner`). The runner calls Core at `/v1/soko-bot-runtime` (`apps/core/src/routes/v1/soko-bot-runtime`). In-process is the evaluation adapter. See [`docs/adr/0043-soko-bot-runs-in-per-bot-sandboxes.md`](../../docs/adr/0043-soko-bot-runs-in-per-bot-sandboxes.md) (amends [`0007`](../../docs/adr/0007-soko-bot-eve-runtime.md)). There is no `apps/soko-bot` deployable.

**Project image studio:** eve agent at [`apps/web/agents/image-studio/`](../../apps/web/agents/image-studio/). `withEve()` in `apps/web/next.config.ts` serves it at `/eve/image-studio/v1/*`. See [`apps/web/AGENTS.md`](../../apps/web/AGENTS.md) and [`docs/image-studio/deployment.md`](../../docs/image-studio/deployment.md).
