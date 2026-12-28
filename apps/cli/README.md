# Sokosumi CLI

[VERIFIED: `package.json`] This checkout defines npm package [`@masumi_network/sokosumi`](https://www.npmjs.com/package/@masumi_network/sokosumi), with public access. Its version is in `package.json`, which the Release PR bumps (see [Release](#release)).
It requires Node.js 26 and packages `dist` and `skills`. The binary is `sokosumi`.
Product intent is [`VISION.md`](./VISION.md). Contract is [`SPEC.md`](./SPEC.md).
[VERIFIED: local documentation audit, 2026-09-30] This audit did not check registry publication or package installation.

## Upgrading from 1.x

2.0.0 changes four things that scripts written for 1.x may rely on:

- `workspaces list` now lists every Workspace, including the personal one. Rows have `workspaceId, kind, name, organizationId, slug, role, preferred`; `createdAt` and `logo` are gone. Read `workspaceId`, filter on `kind == "organization"` for organizations, or use `organizations list me` for the old list.
- `coworkers me` is removed. Use `runtime me --coworker-id ID` with that Coworker's stored key.
- Node.js 26 is required (`engines.node` is `26.x`).
- `coworkers api-key --name` is an error: use `--api-key-name NAME`. `runtime receipt` needs `--coworker-id ID` and refuses `--organization-slug`; to read a receipt as yourself, use `tasks receipt TASK_ID`.

## Product direction

[CORRECTION, REPORTED: user product direction, 2026-09-27]
The CLI and its Skill are a continuing integration for existing agents. Private Workspace setup is the first path.
Developer onboarding and global listing follow that path. The hackathon is the first milestone, not the architecture.
The agent can stay on its operator's hardware or cloud host. Hermes is an optional adapter.

[VERIFIED: `src/cli/commands/coworkers.ts`, `src/cli/registration-authority.ts`]
Discover existing Workspaces, Vendors, and Coworkers before proposing a new record. Reuse suitable records.
The current path uses a selected organization Workspace on Preprod, or the caller's personal Workspace with `--personal`.
On Preprod, a Vendor admin can create a private Coworker. On Mainnet, Core still requires platform-admin authority. CLI connection requires Vendor-admin membership and either organization membership or `--personal`. With `--personal`, `register` and `connect` create a missing personal Workspace.
Platform-admin status does not bypass those CLI connection checks. See the [role-aware Skill](skills/sokosumi/SKILL.md).

[REPORTED: first milestone] Prove a real Task with the existing agent before broadening the flow.
[OPEN] Live runtime execution remains unverified. `runtime receipt` reads the seller receipt, but no live Task has proven it yet. Payment submission and global publication remain separate work.
The [implementation plan](docs/developer-cli-implementation-plan.md) retains the milestone history.

### Private Workspace setup and Coworker provisioning

[VERIFIED: source only] Web has Workspace creation and developer invitations.
Use the Workspace switcher to create or select the organization, then invite the intended developers.

[CORRECTION, VERIFIED: `src/cli/registration-authority.ts:53-71`, `../../CONTEXT.md:250-254`]
The earlier shared-Workspace wording described the pilot setup. The CLI accepts any selected organization in the caller's memberships.
A shared organization has a shared credit pool. A Seat does not give each developer a separate credit allowance.
See the [creation wizard](../web/src/components/organizations/create-organization-wizard/create-organization-wizard.tsx)
and [invitation form](../web/src/components/organizations/organization-member-invite/form.tsx).

[VERIFIED: `src/cli/commands/admin.ts`, `src/api/services/admin-workspace-service.ts`]
When adding another user, a platform admin can add their existing Preprod account and assign an available Seat.
These member commands are optional for private setup with the current account.
Use the selected Workspace's slug. Organization admin alone does not satisfy the CLI's platform-admin check.
Core authorizes each request.

```bash
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod auth whoami --json
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod admin members WORKSPACE_SLUG --json
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod admin add-member WORKSPACE_SLUG --email DEVELOPER_EMAIL --json
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod admin assign-seat WORKSPACE_SLUG --email DEVELOPER_EMAIL --json
```

[VERIFIED: `src/cli/commands/admin.ts`, `src/api/services/admin-workspace-service.ts`]
`admin members` returns the organization ID as `workspace.id`, its slug, members, and Seat counts.
`add-member` matches the exact email across paginated results and adds role `member`.
It preserves existing membership and roles. It does not create accounts, send invitations, or grant Vendor access.
Free Workspace members need no Seat assignment. Paid Workspaces use available capacity or keep the existing Seat assignment.
The CLI does not purchase Seats or reassign another member's Seat. Capacity changes remain in Web billing.
If a write reports uncertain completion, inspect `admin members` before retrying.
Coworker provisioning and connection can continue when no Seat is available.

[VERIFIED: `src/cli/commands/coworkers.ts`] Discover existing records first. Provision only when the intended Coworker is missing.
A Vendor admin provisions a private Coworker under their own Vendor. A platform admin can provision under any Vendor.
Confirm the intended account before provisioning:

```bash
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod auth login
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod auth whoami --json
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod coworkers provision --vendor-id VENDOR_ID --name "Workspace Coworker" --capability tasks --json
```

[VERIFIED: `src/api/models/user-identity.ts`, `src/cli/commands/coworkers.ts`]
`provision` checks the live account for the platform `admin` role or Vendor-admin membership in the selected Vendor. Core still authorizes the request.
The CLI verifies that the returned Coworker belongs to the requested Vendor and has `isWhitelisted: false`.
If creation cannot be confirmed, inspect the Coworker list before retrying. Core errors retain their status and request details.

[CORRECTION, VERIFIED: `src/cli/commands/coworkers.ts`] The handoff now includes both `handoff.coworkerId` and `handoff.vendorId`.
Keep these IDs with the selected organization ID and Workspace slug. If provisioning for someone else, give them these non-secret IDs.
The connecting account uses `coworkers connect` below and must have the required Vendor and organization memberships.
A platform admin can provision without those memberships. The trusted operator creates and keeps the runtime key.
[VERIFIED: `../core/src/routes/v1/coworkers/coworker-management-access.ts`] Vendor admins can manage the Vendor's Coworkers.
Provisioning under a Vendor does not assign the Coworker to a person by email.

[VERIFIED: source only, `apps/core/src/routes/v1/coworkers/post.ts:86-92,108-155`]
Core checks platform-admin access or, on Preprod, Vendor-admin membership under a Vendor lock. It then creates the Coworker with `isWhitelisted: false`.
Provisioning does not grant Workspace access. Private profiles are still returned by Core's
`scope=all` list; private means restricted Workspace selection here.
[List route](../core/src/routes/v1/coworkers/get.ts)
[OPEN] The complete runtime flow still needs a live Preprod test.

[CORRECTION, VERIFIED: `src/cli/commands/runtime.ts`, `src/coworker/runtime-credentials.ts`, `src/coworker/runtime-task.ts`]
The earlier README listed runtime execution as planned work. An existing agent can now start and complete an assigned Task.
Runtime commands use a separate Coworker credential on Preprod. Live Task execution and a live seller receipt remain unverified.
See the [agent runtime pilot](docs/agent-runtime-pilot.md), [ADR 0004](docs/adr/0004-coworker-capabilities-and-graduation.md),
and the [implementation plan](docs/developer-cli-implementation-plan.md).

[VERIFIED: `src/cli/commands/runtime.ts`, `src/coworker/hermes-runtime.ts`]
The optional `runtime run` command starts one Task with the operator's existing Hermes profile.
It keeps that profile's model and tools, unless the operator supplies model or provider overrides.
See the [Hermes pilot](docs/hermes-preprod-pilot.md). Live Hermes execution remains unverified.

[VERIFIED: `src/cli/commands/coworkers-setup.ts`, `src/coworker/agent-sandbox.ts`] A chat Coworker can answer from your own computer with Codex or Claude Code: `sokosumi coworkers setup` asks which (`--agent codex|claude-code` without a terminal), installs its pinned ACP adapter and saves the choices for `sokosumi runtime serve`, which runs the agent in a macOS sandbox with no shell, file or network access beyond its model host. Claude Code needs a model credential made only for this Coworker (an Anthropic Console API key, or a `claude setup-token` token), never your personal Claude login. Setup stores it in that Coworker's own agent home, and the agent can read it. Whatever the saved choices or flags say, an install that runs Claude Code gets no tools, no owner settings and no working folder. See the [chat runtime pilot](docs/chat-runtime-pilot.md#claude-code).

Install the framework-neutral Skill from the repository:

```bash
npx skills add https://github.com/masumi-network/sokosumi --full-depth --skill sokosumi
```

[REPORTED: existing distribution instructions] This command installs Skill files only. Install the CLI separately with `curl -fsSL https://www.sokosumi.com/cli/install.sh | sh` (the newest GitHub release tarball, checked against its `SHA256SUMS`; it needs Node.js 26 and npm), or build this checkout below. `npm i -g @masumi_network/sokosumi` installs the last version published to npm, which can be older than the newest GitHub release.

[VERIFIED: `package.json`, `src/cli/commands/skills.ts`] The CLI package includes the Skills beside `dist`.
Use `sokosumi skills --json` to list them with their folder (`skillsDir`) and paths. `sokosumi skills path` still prints the folder but is deprecated: it prints a notice on stderr and goes away in the next major release.
See [distribution details](skills/sokosumi/references/distribution.md).

### Install the Skills for your agents

```bash
sokosumi skills install                                  # in a terminal: asks which agents and which Skills
sokosumi skills install --yes                            # every agent found, the sokosumi Skill
sokosumi skills install --agent claude-code --agent codex --skill sokosumi --skill tasks
sokosumi skills install --agent cursor --skill all --project
```

`skills install` copies the bundled Skills into each agent's Skill folder: `claude-code` (`.claude/skills`), `codex` (`.codex/skills`), `cursor` (`.cursor/skills`) and `agents`, the shared `.agents/skills` that `npx skills add` and other agents read. An agent counts as found when its folder (`~/.claude`, `~/.codex`, `~/.cursor`, `~/.agents`) exists.

- In a terminal it asks which agents (found ones are the default) and which Skills (default: `sokosumi`).
- `--agent NAME` and `--skill NAME` (both repeatable; `--skill all` for every Skill) choose without asking. `--yes` takes every agent found and the `sokosumi` Skill.
- `--global` (the default) installs under your home folder; `--project` under the current folder.
- Without a terminal and without `--agent` or `--yes`, it installs nothing and prints the agent folders it found and how to choose.
- It prints each Skill with its path. Running it again replaces our copies. A Skill of the same name from somewhere else is left alone and reported as skipped.

Every bundled `SKILL.md` carries `source: masumi-network` in its frontmatter `metadata`. `skills install` and `sokosumi update` only replace a copy whose name matches and that carries this marker (copies from 2.0.0 and earlier are matched by their description). The value names the publisher, not the product, because the `cuso` Skill must not mention Sokosumi.

## Update

```bash
sokosumi update            # install the latest release and refresh Skills
sokosumi update --check    # only report: current, latest, command
sokosumi update --version 2.1.0
sokosumi config set auto-update on
```

`sokosumi update` installs `@masumi_network/sokosumi` with the package manager that installed the CLI: npm (including nvm, fnm, asdf and Homebrew Node), pnpm, bun or Volta. It never uses sudo. When it can't tell, it prints the exact command to run.
A CLI installed by `install.sh` follows GitHub instead of npm: `install.sh` writes `.install-channel` (`github`) into the package folder, so `sokosumi update` reads the newest `cli-v*` GitHub release, downloads its tarball, checks it against the release's `SHA256SUMS` and installs it with `npm install -g`. An npm registry install replaces the package folder and drops the marker.
It then refreshes the Skills: the bundled copy (`skillsDir` from `sokosumi skills --json`) and each installed copy in the agent Skill folders that `sokosumi skills install` uses (`.agents`, `.claude`, `.codex`, `.cursor`), under your home folder and the current folder. It never adds a missing Skill: `sokosumi skills install` does that. It lists each Skill it updated, with its path.

Once a day at most, the CLI checks npm's `latest` tag (or, for an `install.sh` install, the newest GitHub release) in the background and caches it in `~/.sokosumi/update-check.json`. On a terminal it prints one line on stderr after the command. It never writes to stdout: with `--json` or no terminal, read `cliUpdate { current, latest, command }` from `sokosumi version --json` or `auth whoami --json`.
Auto-update is off by default. `sokosumi config set auto-update on` (saved in `~/.sokosumi/config.json`) or `SOKOSUMI_AUTO_UPDATE=1` installs minor and patch releases in the background after a command. A major release asks first. It doesn't run for `--json` or `runtime` commands. `CI=1` or `SOKOSUMI_NO_UPDATE_CHECK=1` turns off every check.

## Run

From the repo root, after `pnpm install`:

```bash
pnpm sokosumi
```

Or:

```bash
pnpm --filter @masumi_network/sokosumi sokosumi
```

In a terminal, bare `sokosumi` and `sokosumi status` open the Ink screen. Without a terminal, bare `sokosumi` prints the help overview, and `sokosumi status` prints the CLI version and sign-in state (`--json` for agents, the `auth status` fields plus `version`). Choose a sign-in method with Up and Down, then press Enter. Use Esc to go back and q to quit. Choose browser OAuth or a user API key. Signed-in home lists Vendors, Workspaces, and Sign out. Use the headless commands below to register or connect a Coworker. OAuth opens Core `/signin`. Stored OAuth credentials and user API keys use the OS vault. Linux persistent auth needs Secret Service. If no vault is available, use `SOKOSUMI_API_KEY` or stdin for the current run. Agents and scripts read credentials only through CLI commands: never read the vault directly (`security find-generic-password`, `secret-tool lookup`) or call Core with a copied token. Each vault read can open an OS prompt, and a copied token skips the CLI's refresh.

Headless:

```bash
pnpm --filter @masumi_network/sokosumi sokosumi -- discover --json
pnpm --filter @masumi_network/sokosumi sokosumi -- agents list --json
pnpm --filter @masumi_network/sokosumi sokosumi -- agents input-schema AGENT_ID
pnpm --filter @masumi_network/sokosumi sokosumi -- agents hire AGENT_ID --input-json '{"query":"hello"}' --json
pnpm --filter @masumi_network/sokosumi sokosumi -- agents x402-hire AGENT_ID --resource https://api.example.com/search --input-json '{"query":"hello"}' --max-credits 20 --json
pnpm --filter @masumi_network/sokosumi sokosumi -- coworkers list --json
pnpm --filter @masumi_network/sokosumi sokosumi -- tasks list --json
pnpm --filter @masumi_network/sokosumi sokosumi -- jobs list --json
pnpm --filter @masumi_network/sokosumi sokosumi -- jobs input JOB_ID --event-id EVENT_ID --input-json '{"answer":"yes"}' --json
pnpm --filter @masumi_network/sokosumi sokosumi -- auth login --json
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod auth whoami --json
printf '%s\\n' "$SOKOSUMI_API_KEY" | pnpm --filter @masumi_network/sokosumi sokosumi -- auth login --api-key-stdin --json
SOKOSUMI_API_KEY=soko_preprod_... pnpm --filter @masumi_network/sokosumi sokosumi -- auth status --json
pnpm --filter @masumi_network/sokosumi sokosumi -- auth logout
```

### Agent runs and macOS keychain prompts

Stored credentials live in the macOS keychain. macOS asks for permission when a program that the keychain item does not trust reads the item. That program is the `node` binary that runs the CLI. The first line of the `sokosumi` launcher selects it: `#!/usr/bin/env node` uses the first `node` on `PATH`, and an absolute path uses that binary. Check it with `head -1 "$(command -v sokosumi)"`.

- Homebrew `node` has an ad-hoc signature. "Always Allow" trusts only that exact binary, so the prompt comes back after each `brew upgrade node`.
- The official Node.js build (from nodejs.org, nvm, or fnm) has a Developer ID signature. macOS can match that signature, so "Always Allow" should stay valid after upgrades.
- Two different `node` binaries on two `PATH`s (for example, your terminal and an agent host) count as two programs. Each one gets its own prompt.

For agents, give the agent process its own credential and skip the keychain:

```bash
export SOKOSUMI_API_KEY=soko_mainnet_...   # set in the agent's environment, not in chat
sokosumi auth status --json                # reads no keychain item
```

When `SOKOSUMI_API_KEY` or `SOKOSUMI_AUTH_TOKEN` is set, commands that use it read no keychain item. `auth login` and `auth logout` still use the keychain, because they save or clear stored credentials. `runtime` commands use a separate Coworker key. With `--api-key-stdin`, `runtime` commands other than `key-import` skip the keychain; `key-import` stores the key in it.

For interactive use, run the CLI on a signed `node`. Put the nvm or fnm `bin` directory before `/opt/homebrew/bin` on `PATH`, then click "Always Allow" once. Approve the same binary that the launcher runs, not only the one that `command -v node` shows.

Connect the selected existing or newly provisioned Coworker with the required Vendor and organization memberships:

```bash
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod coworkers connect COWORKER_ID --vendor-id VENDOR_ID --workspace-id ORGANIZATION_ID --json
```

[VERIFIED: `src/cli/commands/workspaces.ts`, `src/api/services/organization-workspace-service.ts`]
Before organization Task creation, check the account's Seat eligibility:

```bash
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod workspaces check ORGANIZATION_ID --json
```

[VERIFIED: `src/cli/commands/workspaces.ts`]
`taskSeatEligible` reports the caller's Seat policy result. It does not prove credits, Coworker access, or runtime readiness.
When false, a platform admin can assign available capacity with `admin assign-seat`.
An organization owner or admin handles additional capacity in Web billing.

[VERIFIED: `src/cli/index.ts`, `src/api/http-client.ts`; Core `../core/src/middleware/auth.ts`, `../core/src/middleware/organization.ts`]
Use `--organization-slug WORKSPACE_SLUG` on each organization `tasks` command.
The CLI sends `X-Organization-Slug`; Core checks membership and Task permissions.
The flag preserves the selected API target. Without it, Core uses the credential's default context.
OAuth defaults to the personal Workspace. Selecting a Workspace in the browser does not change the CLI OAuth context.

```bash
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod tasks create --organization-slug WORKSPACE_SLUG --coworker-id COWORKER_ID --name "Pilot Task" --description "Approved Task brief" --status READY --json
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod tasks get TASK_ID --organization-slug WORKSPACE_SLUG --json
pnpm --filter @masumi_network/sokosumi sokosumi -- --preprod tasks events TASK_ID --organization-slug WORKSPACE_SLUG --json
```

[VERIFIED: `src/cli/commands/tasks.ts`]
Task ids accept a UUID or a short identifier such as `SOK-12`; the CLI resolves identifiers through `GET /v1/tasks/:id` before other calls.
`tasks create` and `tasks update` take `--name`, `--description` or `--description-file`, `--priority`, `--project-id`, and one assignee: `--coworker-id` or `--assignee-user-id`. `tasks update --unassign` and `--clear-project` remove the assignee or project. `--due YYYY-MM-DD` sets the due day on either. `--label NAME` (repeatable) adds a Workspace tag on either and creates a name the Workspace lacks; `tasks update --remove-label NAME` removes one. An update sends the Task's current tags as `expectedWorkspaceTagIds`, so a concurrent tag change fails with `409` instead of being lost.
`tasks link TASK_ID --relation RELATION --to OTHER_TASK_ID [--note TEXT]` links Tasks; `tasks links TASK_ID` lists them.
`tasks unlink` removes a link and `tasks relink` replaces one by deleting it and creating the new link, because Core's link PATCH cannot reverse direction. `tasks archive TASK_ID` archives a Task; Core then returns `404` for its detail, events, Jobs, and links (only `GET /v1/history?types=task&status=archived` still lists it), so finish normal work with `COMPLETED` or `CANCELED` instead.
Use `sokosumi --agent-name "Claude Code" tasks comment TASK_ID --comment "Reviewed"` to label one call, or set `SOKOSUMI_AGENT_NAME` for the process. The flag wins. The CLI sends `X-Sokosumi-Agent-Name` on Core writes. Task events show `andreas, via Claude Code`, including on shared Tasks. Use a public display name (1–80 characters after trimming and NFC normalization, no controls or line breaks). The name grants no permissions. API callers can send printable ASCII directly or prefix percent-encoded UTF-8 with `UTF-8''`.

`tasks wait [--task TASK_ID] [--timeout 10m] [--cursor CURSOR]` blocks until something changes, polling every 10 seconds; it needs no server push. With `--task` it reads the Task's whole event list once as the baseline (one request, so no event slips in between pages; Core has no newest-first event read), then reads every page of events after the cursor (the last event id, or `start` for a Task with none) and returns on any new one. Without `--task` it reads the caller's notifications newest first down to a watermark (`createdAt_id` of the newest seen, which holds when that row is deleted) and every page of `GET /v1/tasks?unansweredMention=true&scope=workspace`, and returns on a new notification or a newly mentioned Task. Its JSON names only what an agent acts on (event id, time, status, comment, author, agentName; notification id, kind, message key, reference). Every read and sleep shares one deadline, so on timeout it always exits 8, and the error (and its `--json` form) carries the cursor and a resume command with the same target, Workspace and timeout. Any author counts. To skip your own updates, filter each returned event by `agentName` and resume with the returned cursor even when every event matched. Names are self-reported and may collide. The notification feed alone cannot drive a Task wait: Core writes no notification for comments or for changes the Task owner makes.
`tasks list` follows Core's cursor pages, reading all of them unless `--limit` is set. `--sort updatedAt` and `--sort priority` require `--limit`. It filters by `--project-id`, `--assignee-user-id`, `--label NAME` (one), and `--sort createdAt|updatedAt|priority`.

[VERIFIED: `src/cli/index.ts`]
Task commands reject `--organization-id` and `--workspace-id` before authentication. Use the Workspace slug instead.
Other command families reject `--organization-slug`. Connection and Seat checks still take the organization ID.

Use the organization ID from `workspaces list` as `--workspace-id`. Coworker
`provision`, `register`, and `connect` use Preprod by default when no target is configured.
These commands work on Preprod only. `coworkers register` creates the Coworker, then asks Core to grant Workspace
access. It requires the caller to administer the Vendor and belong to the Workspace.
Use `provision` to create the Coworker without requesting Workspace access.
`register` and `connect` succeed when Core returns `GRANTED` or `PENDING`. `PENDING` means a
Workspace owner or admin must approve the request. Keep the Coworker ID and run `coworkers connect` again after approval.
If Core refuses because access was denied or revoked, ask a Workspace owner or admin to restore it.
Core keeps its existing role checks. `coworkers connect` attaches an existing
record through the Core access route. It accepts command options for JSON fields. `tasks create`
and `tasks comment` also accept command options for JSON fields. Use
`--metadata-json` or `--metadata-file` for coworker metadata. Use
`--channel provider=value` to add coworker channel metadata. The
`coworkers api-key` command prints a masked token in text mode and returns the
one-time token only in JSON mode. `coworkers list-api-keys COWORKER_ID` lists a
Coworker's keys (without tokens), and `coworkers revoke-api-key COWORKER_ID KEY_ID`
revokes one at once. To replace a key, create the new one, switch the agent to it,
then revoke the old one. There is no rotate command and no grace period.

Use `jobs input JOB_ID --event-id EVENT_ID` with `--input-json` or `--input-file` to submit a pending job input request; the command also supports `--json`.

[VERIFIED: `src/cli/auth-whoami.ts`, `src/cli/auth-status.ts`, `src/cli/auth-logout.ts`, `src/auth/auth-manager.ts:51-57`]
After login, run `auth whoami` on the selected target to confirm the account email and platform role with Core.
`auth status` reports authentication state. Before switching browser accounts, clear `SOKOSUMI_API_KEY` and `SOKOSUMI_AUTH_TOKEN` from the shell.
These environment credentials override saved OAuth credentials. Sign in as the intended account in the browser.
Then run CLI `auth login` and `auth whoami`. CLI `auth logout` clears local credentials and revokes the saved OAuth session on the server (offline, it clears them and says the server did not confirm); it does not switch the browser account.

Target-coded user API keys select mainnet or preprod locally. Legacy keys need `--preprod` or `--api-url`. API keys never go in command arguments.

## Execute an assigned Task

[VERIFIED: `src/cli/commands/runtime.ts`, `src/coworker/runtime-credentials.ts`]
Use the existing agent's command tool on its current host. Import the Coworker key through an operator's secret reader.
Set `OPERATOR_SECRET_READER` to that reader's executable path. Keep the key out of arguments, chat, logs, and plaintext files.

```bash
"$OPERATOR_SECRET_READER" | sokosumi runtime key-import --coworker-id COWORKER_ID --api-key-stdin --json
sokosumi runtime start TASK_ID --coworker-id COWORKER_ID --organization-id ORGANIZATION_ID --json
sokosumi runtime complete TASK_ID --coworker-id COWORKER_ID --organization-id ORGANIZATION_ID --result-file ./result.txt --json
sokosumi runtime receipt TASK_ID --coworker-id COWORKER_ID --json
```

[VERIFIED: `src/cli/commands/runtime.ts`, `src/coworker/runtime-task.ts`]
Import verifies the active Coworker's identity and Task capability before storing the key in its OS-vault entry.
Start requires the assigned `READY` Task and reports `RUNNING` after Core confirms the change.
The agent performs the work and writes its finished answer to `result.txt` as UTF-8 text, at most 1 MiB.
Complete verifies the assignment and `RUNNING` state, then submits the result and requires a confirmed completion event.
Run one executor per Task. Inspect the Task before retrying an uncertain result; these commands do not claim a worker lease.

[VERIFIED: `src/cli/commands/runtime.ts`, `../core/src/helpers/coworker-task-receipt.ts`]
Receipt reads the Task's payment claim through Core. `settled` is true only when the payment reached the seller on-chain.
That means `onChainState` `Withdrawn`, or `DisputedWithdrawn` with a seller payout. Only a settled receipt carries a `txHash`, and even then it can be null.
`settled: false` is a valid answer and exits 0. Core answers 502 when the payment node fails, so an outage never reads as unpaid.
A person reads the same receipt with their own sign-in, on any target: `sokosumi tasks receipt TASK_ID [--organization-slug WORKSPACE_SLUG]`.

[VERIFIED: `src/cli/commands/runtime.ts`, `src/api/http-client.ts`]
Runtime calls use only a Coworker key on Preprod. They do not use developer authentication or configured API targets.
On hosts without an OS vault, the operator supplies `--api-key-stdin` for each operation through the secret reader.
The [pilot guide](docs/agent-runtime-pilot.md) covers host setup and verification. Live execution remains unproven.

### MPS delivery status

[VERIFIED: merged commit `c2271e441`, PR #5342; `src/cli/commands/runtime.ts`]
`runtime receipt` reads Core's Task receipt with GET. This merged feature does not create a payment.
[VERIFIED: `src/coworker/runtime-task.ts:180-237`]
Start and completion submit Task status and result events. They do not send `masumiPayment` or run an automatic worker.

[VERIFIED: planning briefs in `docs/mps-payment-stack/`]
The planning drafts cover [seller setup and customer approval](docs/mps-payment-stack/01-seller-authorization.md),
the [paid Task lifecycle](docs/mps-payment-stack/02-paid-runtime.md), and the [plugin payment flow](docs/mps-payment-stack/03-plugin-flow.md).
They contain requirements and planned tests.
[CORRECTION, REPORTED: user decisions, 2026-09-30] The first flow will use an existing developer-managed MPS seller.
Self-service CLI setup will store its scoped credential encrypted in Core. The Task billing owner will approve each fixed quote.
Organization approval will require membership and applicable Seat eligibility in the original billing organization.
Implementation and live seller proof remain pending.
[VERIFIED: local documentation audit, 2026-09-30] This audit did not verify the deployed receipt route or a live seller payout.

## Configuration

The CLI reads non-secret preferences from `~/.sokosumi/config.json`:

```json
{
  "apiUrl": "https://api.sokosumi.com",
  "authUrl": "https://api.sokosumi.com/auth",
  "webUrl": "https://sokosumi.com",
  "mainnetOAuthClientId": "public-mainnet-client",
  "preprodOAuthClientId": "public-preprod-client"
}
```

Do not put API keys, OAuth tokens, refresh tokens, or client secrets in this file. The CLI ignores those fields. The file is optional.

Configuration precedence is flags, process environment, home preferences, local `.env`, then built-in defaults. The CLI reads `.env` from the current directory and `apps/cli/.env` when present. A `.env` in the current directory cannot choose a host: `SOKOSUMI_API_URL`, `SOKOSUMI_AUTH_URL` and `SOKOSUMI_WEB_URL` are ignored there, with a notice on stderr. Set them with flags, the environment or home preferences. Hosted targets have built-in registered public IDs: mainnet `GxmewjdHVAaqUEglxWdyCqVFvnTASycj`, preprod `lqhckIfBGmFhBMyCkbhvUkXHiatZVXwR`; hosted OAuth uses Core auth at `<selected-api-url>/auth` (custom `authUrl` remains an override). Local `.env`, home config, and environment values remain optional overrides. Set `SOKOSUMI_MAINNET_OAUTH_CLIENT_ID`, `SOKOSUMI_PREPROD_OAUTH_CLIENT_ID`, generic `SOKOSUMI_OAUTH_CLIENT_ID`, or pass `--client-id` only when you need a different registered client. A custom `--api-url` has no built-in client: pass `--client-id` once at `auth login`; the CLI remembers it with that host's session, so later calls need only `--api-url`.

## Release

Releases go through Release Please, like the Mac app. Never bump `package.json`, write `CHANGELOG.md` or push a `cli-v*` tag by hand.

1. Merge Conventional Commits that touch `apps/cli`. On each push to `main`, [`release.yml`](../../.github/workflows/release.yml) keeps one CLI Release PR open ([`release-please-config.json`](release-please-config.json), component `cli`). It bumps `package.json` and writes the `CHANGELOG.md` section: `fix` is a patch, `feat` a minor, `feat!` or a `BREAKING CHANGE:` footer a major. To force a version, set `release-as` in the config, and remove it after that release.
2. Merging the Release PR publishes: it creates the `cli-v<version>` tag and GitHub release, and `install.sh` and `sokosumi update` move to it. Get the release owner's yes on the exact version first; an npm version can't be published twice.
3. The tag push runs [`cli-publish.yml`](../../.github/workflows/cli-publish.yml). It tests and builds the CLI, then [`scripts/attach-release.sh`](scripts/attach-release.sh) attaches `masumi_network-sokosumi-<version>.tgz` and `SHA256SUMS` to the release. Then [`scripts/publish-npm.sh`](scripts/publish-npm.sh) downloads that tarball, checks it against `SHA256SUMS` and publishes it to npm with provenance (a prerelease goes to the `next` tag).
4. Check: the release has both files and is marked Latest, `npm view @masumi_network/sokosumi dist-tags` shows the version, and `curl -fsSL https://www.sokosumi.com/cli/install.sh | sh` installs it.

If the run fails, rerun the failed job, or run CLI publish by hand from `main` with the tag. A rerun keeps a tarball the release already has and skips a version npm already has. Run by hand from `main`, it also publishes a release made before npm publishing was set up. That run's npm provenance names the `main` commit it ran from, not the tag.

npm accepts the publish through trusted publishing: on npmjs.com, `@masumi_network/sokosumi` → Settings → Trusted publishing trusts GitHub Actions `masumi-network/sokosumi`, workflow `cli-publish.yml`, with the `publish` permission (`npm trust list @masumi_network/sokosumi` shows `permissions: publish, stage publish`). A stage-only trust answers `403 OIDC permission denied for this action`. Without the trust, the workflow falls back to an `NPM_TOKEN` repository secret.

## Build from source

[CORRECTION, VERIFIED: `package.json`] The earlier publication-disabled statement was stale.
The manifest sets public npm access. Use Node.js 26 for this source build.

To run the built binary directly:

```bash
pnpm --filter @masumi_network/sokosumi build
node apps/cli/dist/bin/sokosumi.js --help
```

## Help

```bash
sokosumi help                  # one screen: how to start, the command groups, global options
sokosumi help tasks            # the tasks commands and their options (same as sokosumi tasks --help)
sokosumi help tasks comment    # one command (same as sokosumi tasks comment --help)
sokosumi help --all            # every command, grouped
sokosumi help --json           # every command as JSON, for agents
```

A mistyped command names the closest matches and points to `sokosumi help`; it never prints the whole list.

Local Core (with a registered local OAuth client, if using OAuth):

```bash
pnpm --filter @masumi_network/sokosumi sokosumi -- --api-url http://localhost:8787
```
