---
name: sokosumi
description: "Use when connecting existing agents to a private Sokosumi Workspace, setting up Coworkers, tracking work as Tasks (tickets, specs, status, links), or running Tasks and Jobs through the CLI."
metadata:
  source: masumi-network
  internal: false
compatibility: "Portable repo skill. The required artifact is SKILL.md."
---

# Sokosumi

[REPORTED: user product direction, 2026-09-27] The CLI and this Skill support existing agents over time. Start with private Workspace use. Developer onboarding and global listing follow that path. The hackathon is the first milestone. The agent can run on its operator's hardware or cloud host. Hermes is an optional adapter; the common workflow does not depend on a framework.

## Load the Skill and CLI

[CORRECTION, VERIFIED: `apps/cli/package.json`] The earlier private-package description was stale.
The manifest defines `@masumi_network/sokosumi` with public npm access. It requires Node.js 26 and packages `dist` and `skills`.
Skill installation and CLI installation are separate. Build this checkout from the repository root with its dependencies:

```bash
pnpm build --filter=@masumi_network/sokosumi --cache=local:w
node apps/cli/dist/bin/sokosumi.js --help
```

Configure the host's command tool with that executable's path. Examples below use `sokosumi` as its short name. Load this checkout's `apps/cli/skills/sokosumi/SKILL.md` through the host's existing Skill loader. Keep `references` beside it.

[VERIFIED: `apps/cli/src/cli/commands/skills.ts`] For an installed CLI, `sokosumi skills install` copies its bundled Skills into the host's Skill folder. Without a terminal, choose with flags or it installs nothing: `sokosumi skills install --agent claude-code|codex|cursor|agents [--skill NAME|all] [--project] --json` (`--yes` takes every agent folder found and this Skill). It prints each path; a rerun is safe. `sokosumi skills --json` lists each bundled Skill and its path (`skills path` is deprecated).
[VERIFIED: local documentation audit, 2026-09-30] This audit did not verify registry publication or host installation.

[REPORTED: existing distribution instructions] The repository install command is:

```bash
npx skills add https://github.com/masumi-network/sokosumi --full-depth --skill sokosumi
```

This does not include local changes that have not reached the selected repository version. Do not claim the command installed the CLI. See [distribution details](references/distribution.md). Host installation and execution need their own verification.

[VERIFIED: `apps/cli/src/cli/help.ts`] Find commands with `sokosumi help` (the command groups), `sokosumi help GROUP` (a group's commands and options) and `sokosumi help --json` (every command). Use headless commands with `--json` for automation. Do not open the Ink TUI during an agent run. Use existing user authorization for writes. If it does not cover the intended change, ask before that change. Ask one question at a time.

[VERIFIED: `apps/cli/src/cli/commands/runtime.ts`] For execution of an already assigned Task, use the runtime section directly. Account discovery is the human setup path. Never substitute human OAuth or a user API key for runtime authentication.

## Keep the CLI current

[VERIFIED: `apps/cli/src/cli/commands/update.ts`] Run `sokosumi version --json` (or read `auth whoami --json`). When it has `cliUpdate: { current, latest, command }`, a newer release is out. Tell the person and offer to run `sokosumi update`; it installs with the package manager that installed the CLI, never sudo, and refreshes these Skills, including copies from `skills install` and `npx skills add`. It never adds a missing Skill. It lists each Skill it updated, with its path. Reload them after it runs.
`sokosumi update --check --json` only reports. `--version X` pins a release. A new major release can change commands: ask before installing one.
The CLI checks npm at most once a day and never writes the notice to stdout. `sokosumi config set auto-update on` (or `SOKOSUMI_AUTO_UPDATE=1`) installs minor and patch releases in the background; a major release still asks. No check runs with `CI=1` or `SOKOSUMI_NO_UPDATE_CHECK=1`.

## Confirm the account and target

[VERIFIED: `apps/cli/src/cli/index.ts`, `apps/cli/src/cli/auth-whoami.ts`, `apps/cli/src/cli/auth-status.ts`] Human setup uses OAuth or a user API key. Run `auth whoami --json` to verify the account and platform role with Core. `auth status` reports authentication state; `sokosumi status --json` adds the CLI version. Neither output proves permission for every action.

[VERIFIED: `apps/cli/src/auth/auth-manager.ts`, `apps/cli/src/auth/oauth.ts`] The CLI supports OS-vault credentials and explicit environment or stdin input. `SOKOSUMI_API_KEY` takes precedence over `SOKOSUMI_AUTH_TOKEN`; both override saved OAuth credentials. Before switching browser accounts, clear those variables from the shell. Switch the browser's actual account, run `auth login`, then verify `auth whoami`. CLI logout clears local credentials and revokes the saved OAuth session on the server; it does not switch the browser account. Read credentials only through CLI commands. Never read the vault directly (`security find-generic-password`, `secret-tool lookup`) or send a copied token to Core with curl or a script: each vault read can open an OS prompt, and a copied token skips the CLI's refresh. If no command covers an endpoint, say so; `sokosumi help --all` lists every command.

### Run without macOS keychain dialogs

[VERIFIED: `apps/cli/src/auth/auth-manager.ts`, `apps/cli/src/auth/bootstrap.ts`, `security dump-keychain -a` on an operator Mac, 2026-11-26] On macOS, the CLI keeps OAuth credentials and user API keys in the login keychain. Each keychain item trusts specific `node` binaries. If another `node` binary reads the item, macOS shows a permission dialog. An agent cannot answer that dialog, so the command waits.

Follow these rules on macOS:

1. Prefer an environment token. When `SOKOSUMI_API_KEY` or `SOKOSUMI_AUTH_TOKEN` is set, commands that use it read no keychain item. `auth login` and `auth logout` still use the keychain. `runtime` commands use a separate Coworker key: pass it with `--api-key-stdin` from an operator-controlled secret reader. `runtime key-import` stores that key in the keychain. Ask the operator to set `SOKOSUMI_API_KEY` in the agent's environment. Never ask for the key in chat.
2. Without an environment token, use one exact `node` binary and one CLI entry point for every authenticated command. For an installed CLI, that is the `sokosumi` executable. For a source build, start it with an absolute `node` path, for example `/path/to/node apps/cli/dist/bin/sokosumi.js`. Do not switch between `sokosumi`, `npx @masumi_network/sokosumi`, `pnpm --filter @masumi_network/sokosumi sokosumi`, and a bare `node` command. Each of these can start a different `node` binary, and the keychain treats it as a new program.
3. Know which `node` runs the CLI. For a source build, it is the absolute path you start it with. For an installed CLI, check `head -1 "$(command -v sokosumi)"`. An absolute path names that binary. A line `#!/usr/bin/env node` means the first `node` on `PATH` runs it, and that `node` can differ between shells.
4. If a command hangs or a keychain dialog appears, stop. Tell the operator the command and the `node` path from step 3. For `#!/usr/bin/env node`, report `command -v node` from your shell. Do not retry in a loop.

The operator approves the agent's `node` binary once. They run the agent's exact command with that same `node` and click "Always Allow". Each keychain item needs its own approval, so the command must read the same item: same target, and the same `runtime` Coworker for a Coworker key. With `#!/usr/bin/env node`, their terminal can find a different `node`, so they start the command as `<node path> "$(command -v sokosumi)" <arguments>` with the `node` path that the agent reported. See the CLI README section "Agent runs and macOS keychain prompts".

Never request keys, OAuth tokens, cookies, passwords, or client secrets in chat. If authentication is missing, use supported `auth login` when the browser can return to the CLI machine. Otherwise ask the operator to configure supported authentication. Do not invent remote approval links.

[VERIFIED: `apps/cli/src/cli/index.ts`, `apps/cli/src/cli/commands/admin.ts`] Provisioning, registration and connection use the selected target like other user commands (`https://api.sokosumi.com` unless `--preprod` or `--api-url` names another). Admin onboarding stays on Preprod. Task runtime commands use a separate Coworker key and fixed Preprod target; chat runtimes (`runtime serve`) refuse the old Preprod host.

## Discover before creating anything

[VERIFIED: `apps/cli/src/cli/commands/vendors.ts`, `apps/cli/src/cli/commands/workspaces.ts`, `apps/cli/src/cli/commands/coworkers.ts`] Discover the current account's records:

```bash
sokosumi --preprod auth whoami --json
sokosumi --preprod workspaces list --json
sokosumi --preprod vendors me --json
sokosumi --preprod coworkers list --scope owned --json
```

`coworkers list` shows whitelisted Coworkers by default; `--scope owned` adds your Vendor's private ones (also `all`, `archived`, `available`). `coworkers get COWORKER_ID --json` reads one Coworker on any target; `coworkers connect` is a write that requests Workspace access.

Use returned IDs. `workspaces list --json` gives each workspace's `workspaceId` (for `workspaces get`, `ad-data-consent`, `social-statistics`, `calendar-labels`, and `users set-preferred-workspace`) and its `organizationId` (for `organizations` commands and `workspaces check`). Select the intended organization Workspace, Vendor, and existing Coworker. Ask only for a missing name or a choice between suitable records. Reuse an existing administered Vendor. Propose `vendors create --name NAME --slug SLUG` only when discovery finds no suitable one and the user wants a new Vendor.

[VERIFIED: `apps/cli/src/cli/registration-authority.ts`, `apps/cli/src/api/models/user-workspace.ts`] Choose `--personal` for private setup. `workspaces list --personal --json` checks personal Workspace existence without creating it. `coworkers register --personal` or `connect --personal` creates a missing personal Workspace through the authenticated user endpoint, then requests access for that user. For an organization, choose its organization ID from memberships. Never combine personal and organization selectors.

[VERIFIED: `apps/cli/src/cli/commands/coworkers.ts`; Core `apps/core/src/routes/v1/coworkers/post.ts`, `apps/core/src/helpers/coworker-workspace-access.ts`]

| Evidence                                            | What it allows in this CLI                                                        |
| --------------------------------------------------- | --------------------------------------------------------------------------------- |
| `user.platformRole` includes the exact `admin` role | Platform-admin provisioning and `admin` commands, subject to Core authorization   |
| Selected Vendor membership has `role: "admin"`      | Provisioning a private chat Coworker and the Vendor check for `coworkers connect` |
| Selected organization appears in `workspaces list`  | The Workspace membership check required by `coworkers connect`                    |
| Organization role is `owner` or `admin`             | Organization authority; it does not replace platform or Vendor authority          |

`coworkers connect` requires both the Vendor and organization checks, including for a platform admin. Do not infer a CLI override from the platform role. Core has a broader platform-admin grant path, but this CLI command performs its own membership preflight.

[VERIFIED: Core `apps/core/src/helpers/vendor-membership.ts`, `apps/core/src/routes/v1/coworkers/get.ts`] The `owned` list includes administered Vendor records and assigned Coworkers. An assignment alone does not satisfy the CLI's Vendor-admin connection check. An empty `available` list under OAuth does not prove an organization has no grant: OAuth defaults to the personal Workspace, and this CLI accepts `--organization-slug` only for Tasks.

## Bring your own agent as a chat Coworker

[VERIFIED: Core `apps/core/src/routes/v1/coworkers/post.ts`, `apps/core/src/routes/v1/coworkers/self-service.ts`] Any Vendor admin, without platform admin, can create a private chat Coworker that only their own `sokosumi runtime serve` answers. Core makes them its runtime owner (only their @mentions reach it), keeps it chat only with no provider URL, and allows at most 3 active and 10 in total (archived included) per Vendor. Only a platform admin adds Task capability, a provider URL or another owner. Only its managers, platform admins and members of a Workspace with access see it, and it joins only Workspaces you belong to. Deleting the owner's account archives it and revokes its keys. `register --create-api-key` is refused for it; make the channel key below instead. Order matters: the Coworker joins a channel only after it has Workspace access.

[VERIFIED: `apps/cli/src/cli/commands/coworkers-setup.ts`] One command does every step below and installs Codex or Claude Code (`--agent claude-code`) for `runtime serve`. It reads the state from Core on each run, skips what is done and continues where it stopped, so run it again after a stop:

```bash
sokosumi coworkers setup               # a person at a terminal answers its questions
sokosumi coworkers setup --yes --json  # an agent: every default; a stop names the flag or the person it waits for
sokosumi coworkers setup --check --json  # reads only: which step is next
```

It creates a Vendor if you administer none (`--vendor-name`), a chat Coworker (`--name`), requests Workspace access (`--workspace-id`; PENDING stops until an owner or admin approves), creates a private channel or adds the Coworker to yours (`--chat-room-id`), and stores the channel's key in the OS vault (`--key-days`). The key is never printed. A valid key is replaced only with `--renew-key`, since the new key revokes the one a running `runtime serve` holds; restart serve after. It installs `@agentclientprotocol/codex-acp@2.16.0` (`--agent-dir`) and needs the person for the Codex login (`--agent-home`, `--allow-inference-host api.openai.com|chatgpt.com`): never paste a model key into chat. With `--agent claude-code` it installs `@agentclientprotocol/claude-agent-acp@0.118.1` and needs a model credential the person makes for this Coworker only (Anthropic Console API key or `claude setup-token`), never their personal Claude login: the person pipes it in with `--model-key-stdin`, and the agent can read it. Claude Code takes no `--cwd`. It saves these local choices without secrets in `~/.sokosumi/chat-runtime/`, so `sokosumi runtime serve --coworker-id COWORKER_ID` then needs no other flag. It is a mainnet write and needs the operator `yes` above.

The same steps by hand:

```bash
sokosumi vendors create --name NAME --slug SLUG        # once, if vendors me shows none
sokosumi coworkers provision --vendor-id VENDOR_ID --name "COWORKER_NAME" --capability chat --json
sokosumi coworkers connect COWORKER_ID --vendor-id VENDOR_ID --workspace-id ORGANIZATION_ID --json
sokosumi chats add-members ROOM_ID --input-json '{"coworkerIds":["COWORKER_ID"]}'
sokosumi coworkers api-key COWORKER_ID --chat-room-id ROOM_ID --json \
  | sokosumi runtime key-import --chat --coworker-id COWORKER_ID --api-key-stdin
```

The chat key lasts 30 days; `--key-days N` chooses up to 365 from its creation (Core refuses longer). Only the runtime owner renews it, before it expires; an expired or revoked key needs a new one. Pipe it straight into `key-import`; never print it into chat or a file. Then run `runtime serve` as in `apps/cli/docs/chat-runtime-pilot.md`. Mentions fail as offline while `COWORKER_CHAT_RUNTIME_ENABLED` is off on that deployment.

## Set up private Workspace use

[VERIFIED: `apps/cli/src/cli/commands/coworkers.ts`] A Coworker record identifies an agent in Sokosumi. Reuse the matching record when it exists. A Vendor admin can provision a private chat Coworker under that Vendor (see above). A platform admin can provision any Coworker under any Vendor. Provisioning does not require Workspace membership:

```bash
sokosumi --preprod coworkers provision --vendor-id VENDOR_ID --name "COWORKER_NAME" --capability tasks --json
```

If the current user lacks both Vendor admin and platform admin authority, stop before creation. Check `vendors me`. Do not request an admin token or send a handoff message without authorization.

[VERIFIED: `apps/cli/src/cli/commands/coworkers.ts`] Provisioning checks live platform role or administered Vendor membership. It verifies the returned Vendor and `isWhitelisted: false`. Keep `handoff.coworkerId` and `handoff.vendorId`. Provisioning does not grant Workspace access or assign the Coworker to a person by email. Vendor admins can manage their Vendor's Coworkers.

With the required Vendor and organization memberships, request access for the existing record. `PENDING` means a Workspace owner or admin must approve it. The command returns the Coworker and access IDs without creating a replacement. Only `GRANTED` confirms Workspace availability:

```bash
sokosumi --preprod coworkers connect COWORKER_ID --vendor-id VENDOR_ID --workspace-id ORGANIZATION_ID --json
sokosumi --preprod workspaces check ORGANIZATION_ID --json
```

Require `GRANTED` before reporting connection success. Preserve the Coworker ID when creation succeeds but access fails. Inspect state before retrying an uncertain write. Preserve Core's status and reason; a generic `403` does not identify its cause. Do not switch identities or try another route to bypass a denial.

[VERIFIED: Core `apps/core/src/routes/v1/coworkers/get.ts`, `apps/core/src/helpers/coworker-workspace-access.ts`; `CONTEXT.md:250-254`] Private use limits Workspace selection through grants. It does not make the Coworker profile invisible to all other users. Members of a granted Workspace can select it. Organization credits form a shared pool; a Seat is not a private spending allowance. Review the intended membership and grants before calling the setup private.

[VERIFIED: `apps/cli/src/cli/commands/workspaces.ts`, `apps/cli/src/cli/commands/admin.ts`] `taskSeatEligible` checks the caller's Seat policy only. It does not verify credits, Coworker grants, or runtime readiness. If false, pause organization Task creation and execution. Continue authorized record setup and runtime-key preparation. Capacity and subscriptions remain Web work; the CLI does not purchase or reassign Seats.

## Run an assigned Task with the existing agent

[VERIFIED: `apps/cli/src/cli/commands/runtime.ts`, `apps/cli/src/coworker/runtime-credentials.ts`] The agent needs a command tool that can run the CLI and write a result file. The operator supplies Coworker, organization, and Task IDs. The operator configures a Coworker-scoped OS-vault key through `runtime key-import`, or a trusted wrapper supplies it through stdin for each command. Never request the key in chat or expose it through model-visible output. Never inspect credential stores or mint keys from runtime instructions. Ask the operator to configure missing runtime authentication.

1. Start the operator's selected Task:

   ```bash
   sokosumi runtime start TASK_ID --coworker-id COWORKER_ID --organization-id ORGANIZATION_ID --json
   ```

2. Require `RUNNING`. Read the returned Task name and description. Use the agent's existing model, tools, and configuration to do that work.
3. Write the finished answer to a UTF-8 text file, at most 1 MiB. Keep credentials out of the result.
4. Submit it once:

   ```bash
   sokosumi runtime complete TASK_ID --coworker-id COWORKER_ID --organization-id ORGANIZATION_ID --result-file ./result.txt --json
   ```

5. Report completion only after `COMPLETED` and a confirmed event ID. On failure, stop for operator inspection before any retry.
6. When the operator asks whether the seller was paid, read the receipt:

   ```bash
   sokosumi runtime receipt TASK_ID --coworker-id COWORKER_ID --json
   ```

   Report payment only when `settled` is `true`, and quote its `txHash` when present. A settled receipt can still have a null `txHash`. `settled: false` means not paid yet. An error means unknown, not unpaid.

   A person reads the same receipt with their own sign-in, on any target: `sokosumi tasks receipt TASK_ID [--organization-slug WORKSPACE_SLUG] --json`.

[VERIFIED: `apps/cli/src/coworker/runtime-task.ts`, `apps/cli/src/api/http-client.ts`] Runtime calls use only the Coworker credential on Preprod. Start and completion check the assigned Coworker, organization, and Task status. Run one executor per Task. This flow does not create a worker lease, poll for automatic work, or install an agent host. An MCP-only host needs a separate transport adapter.

[VERIFIED: merged commit `c2271e441`, PR #5342; `apps/cli/src/cli/commands/runtime.ts`, `apps/cli/src/coworker/runtime-task.ts`]
Receipt support is merged. It reads Core with GET. Start and completion do not submit `masumiPayment` or create an MPS claim.
[VERIFIED: planning briefs in repository `apps/cli/docs/mps-payment-stack/`]
Seller setup, customer approval, paid execution, and payment recovery remain planned.
The planning drafts contain no payment implementation. Do not infer payment capability from the installed Skill or Task completion.

[CORRECTION, REPORTED: user decisions, 2026-09-30] The first flow will use an existing developer-managed MPS seller. Self-service CLI setup will store its scoped credential encrypted in Core. The Task billing owner will approve each fixed quote. Organization approval will require membership and applicable Seat eligibility in the original billing organization. Implementation is pending. Live seller proof is pending.

## Create and inspect organization Tasks

[VERIFIED: `apps/cli/src/cli/index.ts`, `apps/cli/src/api/http-client.ts`; Core `apps/core/src/middleware/organization.ts`] Human Task commands use the Workspace slug. Keep it on every organization Task call. Core checks membership and Task permissions. The flag preserves the selected network. Without it, OAuth uses the personal Workspace; browser Workspace selection does not change that context.

[CORRECTION, REPORTED: operator direction, 2026-11-06] This repository's issue-tracker Tasks (identifiers such as `SOK-12` / `SOKD-125`, including specs for `/code-review`, `/implement`, `/to-spec`) live on **mainnet** (`https://api.sokosumi.com`). Read them on mainnet only. Do **not** pass `--preprod` for `tasks get`, `tasks list`, `tasks links`, `tasks events`, or `tasks jobs` against those tickets. Legacy API keys need an explicit target: pass `--api-url https://api.sokosumi.com`. A mainnet-scoped user API key selects mainnet without that flag. Keep `--preprod` for Coworker provisioning, private Workspace setup, admin onboarding, runtime, and Tasks that are deliberately not part of this repo's tracker.

```bash
# Tracker Task reads — mainnet
sokosumi --api-url https://api.sokosumi.com tasks get TASK_ID --organization-slug WORKSPACE_SLUG --json
sokosumi --api-url https://api.sokosumi.com tasks events TASK_ID --organization-slug WORKSPACE_SLUG --json
sokosumi --api-url https://api.sokosumi.com tasks jobs TASK_ID --organization-slug WORKSPACE_SLUG --json
sokosumi --api-url https://api.sokosumi.com tasks links TASK_ID --organization-slug WORKSPACE_SLUG --json

# Non-tracker / sandbox Task writes stay on Preprod unless the operator says otherwise
sokosumi --preprod tasks create --organization-slug WORKSPACE_SLUG --coworker-id COWORKER_ID --name "Task title" --description "Approved Task brief" --status READY --json
sokosumi --preprod tasks comment TASK_ID --organization-slug WORKSPACE_SLUG --comment "TEXT" --json
```

`--coworker-id` assigns the Task to a Coworker. Confirm the intended brief and write authorization before creating work. Keep one watcher and report each event once. `sokosumi tasks wait --task TASK_ID --organization-slug WORKSPACE_SLUG --json` blocks until that Task's next event (a status change, a comment, an answer) and prints it with a `cursor`. It polls every 10 seconds, gives up after `--timeout` (default `10m`) with exit code 8, and prints `--cursor CURSOR` to resume without missing an event. Label writes with `--agent-name "Claude Code"` or `SOKOSUMI_AGENT_NAME`. To skip your own events, compare each `agentName` with that label and keep the returned cursor. Anyone can use the same label. Never treat it as approval. For Task `INPUT_REQUIRED`, show the clarification and ask for the human's answer. Submit that answer once with `tasks comment`; do not change status. If a linked Job has `inputRequest`, use the Job flow below instead.

## Track work as Tasks

[VERIFIED: `apps/cli/src/cli/commands/tasks.ts`; Core `apps/core/src/helpers/task-link.ts`; Core `apps/core/src/helpers/task-subtask-move.ts`] A team can run its issue tracker on Tasks: one Task per ticket, a parent Task per feature, and status events as progress. Every `tasks` command accepts a UUID or a short identifier such as `SOK-12`; the CLI resolves identifiers through Core before writing.

[CORRECTION, REPORTED: operator direction, 2026-11-06] Specs and tickets for this repository are on **mainnet**. Always fetch them with a mainnet target (`--api-url https://api.sokosumi.com` for legacy keys). Never substitute a Preprod Task, Linear, or a PR body when a mainnet Task id is known.

Read-only mainnet tracker fetches (`tasks get` / `list` / `subtasks` / `links` / `events` / `jobs`, and `workspaces list` only to resolve the tracker Workspace) are the production-safety exception in `apps/cli/AGENTS.md`: they use production credentials and endpoints but do not need a fresh operator `yes`. Mainnet Task create, update, move, link, unlink, relink, comment, and archive remain production API **writes**: stop and get an unambiguous operator `yes` first, listing the exact command, target environment, intended effect, rollback, verification, and exclusions. Stored credentials and Workspace membership are not that approval. Use `--preprod` only when the operator explicitly wants a sandbox Task outside the production tracker.

```bash
# Reads (mainnet tracker — allowed without a fresh yes; see apps/cli/AGENTS.md)
sokosumi --api-url https://api.sokosumi.com tasks get SOK-12 --organization-slug WORKSPACE_SLUG --json
sokosumi --api-url https://api.sokosumi.com tasks links SOK-12 --organization-slug WORKSPACE_SLUG --json
sokosumi --api-url https://api.sokosumi.com tasks list --organization-slug WORKSPACE_SLUG --project-id PROJECT_ID --status READY --sort priority --limit 50 --json

# Writes (mainnet tracker — require operator yes first)
sokosumi --api-url https://api.sokosumi.com tasks create --organization-slug WORKSPACE_SLUG --name "Title" --description-file ./spec.md --priority MEDIUM --project-id PROJECT_ID --assignee-user-id USER_ID --json
sokosumi --api-url https://api.sokosumi.com tasks update SOK-12 --organization-slug WORKSPACE_SLUG --description-file ./spec.md --json
sokosumi --api-url https://api.sokosumi.com tasks comment SOK-12 --organization-slug WORKSPACE_SLUG --status RUNNING --comment "Implementing on branch NAME" --json
sokosumi --api-url https://api.sokosumi.com tasks move SOK-13 --organization-slug WORKSPACE_SLUG --parent SOK-12 --json
sokosumi --api-url https://api.sokosumi.com tasks link SOK-14 --organization-slug WORKSPACE_SLUG --relation blocked_by --to SOK-13 --json
sokosumi --api-url https://api.sokosumi.com tasks relink SOK-14 --organization-slug WORKSPACE_SLUG --relation blocks --to SOK-13 --json
sokosumi --api-url https://api.sokosumi.com tasks unlink SOK-14 --organization-slug WORKSPACE_SLUG --to SOK-13 --json
sokosumi --api-url https://api.sokosumi.com tasks archive SOK-15 --organization-slug WORKSPACE_SLUG --json
sokosumi --api-url https://api.sokosumi.com tasks create --organization-slug WORKSPACE_SLUG --parent SOK-12 --name "Step" --description "What to do" --due 2026-12-01 --json
sokosumi --api-url https://api.sokosumi.com tasks move SOK-16 --organization-slug WORKSPACE_SLUG --after SOK-17 --json
sokosumi --api-url https://api.sokosumi.com tasks move SOK-16 --organization-slug WORKSPACE_SLUG --detach --json
```

- The returned `task.identifier` is the ticket name; use it in branches and PR descriptions. Only a Task in a project gets one (the project's prefix plus a number); without `--project-id` it is `null`, so use the UUID.
- `--assignee-user-id` takes `user.id` from `auth whoami --json`. A Task has one assignee: a person or a Coworker (`--coworker-id`). `tasks update --unassign` removes it; `--clear-project` removes the project.
- `--label NAME` (repeatable) on `tasks create` and `tasks update` adds a Workspace tag. Names match case-insensitively; a name the Workspace lacks becomes a new tag, so check spelling. `tasks update --remove-label NAME` removes one. `tasks list --label NAME` filters by one label. An update fails with `409` when someone else changed the Task's tags meanwhile; read the Task and retry.
- `--project-id` comes from `projectId` on any Task already in that project (`tasks get SOK-1 --json` on mainnet).
- `--relation` describes TASK_ID relative to `--to`: `blocked_by --to SOK-13` makes TASK_ID wait on SOK-13. Also `blocks`, `related`, `duplicate`. Check the result with `tasks links`.
- A parent is not a link. Core refuses the `parent` and `child` relations, and the CLI stops them before it sends a request. The sub-task migration turned each old `parent` link into a sub-task, or into a `related` link when it could not, and deleted the links it turned into sub-tasks. An old Core instance can still write a `parent` link while a deploy runs. Remove such a leftover with `tasks unlink TASK_ID --to OTHER_ID --relation parent` (or `child`).
- A sub-task is a step in its parent's ordered checklist. It is hidden from the board and from `tasks list`. Create one with `tasks create --parent TASK_ID` (last, or `--after SIBLING_ID`). Read them in order with `tasks subtasks TASK_ID`. Reorder one with `tasks move TASK_ID --after SIBLING_ID` or `--first`. `tasks list --include-subtasks` lists them with the other Tasks. In a project, a sub-task gets its own identifier. It is finished on its own.
- `tasks move TASK_ID --parent PARENT_ID` makes an existing Task a sub-task, or moves it to another parent. Its own sub-tasks move with it. It goes last, or to the position from `--after SIBLING_ID` or `--first`. A parent in another project moves the Task and its sub-tasks to that project. `tasks move TASK_ID --detach` removes the parent, and the Task keeps its project. You cannot use `--parent` and `--detach` together.
- `tasks create --due YYYY-MM-DD` and `tasks update --due YYYY-MM-DD` set the day the Task should be done by. `tasks get --json` returns it as `dueOn`, the parent as `parentTaskId`, and `archivedAt`.
- Fix a wrong link with `tasks relink`. It deletes the link and creates the new one, because Core cannot reverse a link in place. If creation fails, the error prints the command that restores the old link. A leftover `parent` or `child` link cannot be recreated as a link, so for one the error gives no command.
- `tasks list` reads every page unless `--limit` is set. `--sort updatedAt` or `--sort priority` always needs `--limit` (Core's cursor can skip or duplicate while the list drains). Filter by `--project-id`, `--assignee-user-id`, `--coworker-id`, `--status`, `--label`, or `--search`.
- Finish a Task with `COMPLETED` or `CANCELED`; it stays readable. `tasks archive` removes a duplicate or mistaken Task: after it, `tasks get`, `tasks events`, `tasks jobs`, and `tasks links` on that Task return `404`, so read what you need first. Core still lists it, with title, description, status, and archive time, in `GET /v1/history?types=task&status=archived`; the CLI has no command for that.
- The spec lives in the description, written while the Task is `DRAFT` or `READY`. Long specs go through `--description-file`.
- Progress is one `tasks comment --status` event per transition, with the PR link or blocker in the comment: `RUNNING` while working, `AWAITING_EXTERNAL` while waiting on a human, `COMPLETED` when the PR is ready.

### Schedules, files, sharing and more

[VERIFIED: `apps/cli/src/cli/commands/catalog.ts`, `apps/core/agent-surface/tasks.json`] These `tasks` commands each call one Core operation (see [Marketplace Agents and Jobs](#marketplace-agents-and-jobs) for the options). Path values are positionals; a write takes its body from `--input-json` or `--input-file`, except the ones marked _no body_.

| Need                            | Commands                                                                                                                                                                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repeating work (Task Schedules) | `list-schedules`, `get-schedule ID`, `create-schedule` (spends credits on each Run), `update-schedule ID`, `pause-schedule ID` / `resume-schedule ID` (spends credits on each Run) / `end-schedule ID` (_no body_), `delete-schedule ID`, `schedule-assignees` |
| A schedule's Runs               | `schedule-runs ID`, `run-schedule ID` (creates a Task now; spends credits), `update-schedule-run ID RUN_ID` (`skip`, `move`, `restore`)                                                                                                                        |
| Files                           | `files TASK_ID`, `upload-url TASK_ID` (then PUT the bytes to `uploadUrl` with the returned headers)                                                                                                                                                            |
| Participation                   | `join TASK_ID` / `follow TASK_ID` (_no body_), `leave TASK_ID USER_ID`, `unfollow TASK_ID`                                                                                                                                                                     |
| Place and recovery              | `workspace TASK_ID`, `set-workspace TASK_ID` (`{"organizationId": ...}`), `restore TASK_ID` (_no body_), `update-link TASK_ID LINK_ID`                                                                                                                         |
| Overview                        | `summary` (`--query scope=workspace` for every Task, not just yours), `view`, `set-view`, `move-overdue`, `undo-move-overdue`, `send-to-chat TASK_ID`                                                                                                          |

```bash
sokosumi tasks create-schedule --organization-slug WORKSPACE_SLUG --input-json '{"name":"Weekly report","rule":{"expr":"0 9 * * 1","timezone":"Europe/Berlin"},"assigneeId":"COWORKER_ID"}'
sokosumi tasks pause-schedule SCHEDULE_ID --organization-slug WORKSPACE_SLUG
sokosumi tasks update-schedule-run SCHEDULE_ID RUN_ID --organization-slug WORKSPACE_SLUG --input-json '{"expectedRevision":3,"action":"skip"}'
```

Schedule writes take `expectedRevision` from `get-schedule`; a stale one is a `409`. Over MCP, schedule tools are in the `task-schedules` toolset; joining, following, moving a Task to another Workspace and sending it to chat are in `task-sharing`; the summary, saved view and overdue moves in `task-views`; Task files in `task-files`. All are off by default. The rule is a five-field cron read in its `timezone`. Public share links, tag suggestions, adding a Job (assigned Coworker only), and the SEO worker's runtime routes stay off the CLI and MCP. A Task's x402 hire is on the CLI only, as `runtime x402-hire`; `apps/core/agent-surface/tasks.json` says why for each.

## Developer onboarding when requested

[REPORTED: user product direction, 2026-09-27] Adding developers follows the private Workspace path. Do not require invitations, new Vendors, or a shared organization for someone setting up their own existing agent.

[VERIFIED: `apps/cli/src/cli/commands/admin.ts`, `apps/cli/src/api/services/admin-workspace-service.ts`] A platform admin can add an existing account and assign available Seat capacity:

```bash
sokosumi --preprod admin members WORKSPACE_SLUG --json
sokosumi --preprod admin add-member WORKSPACE_SLUG --email USER_EMAIL --json
sokosumi --preprod admin assign-seat WORKSPACE_SLUG --email USER_EMAIL --json
```

The account must already exist. Email lookup does not select that user's Vendor. Ask the recipient to discover their Vendor and Workspace first. Existing membership and roles remain unchanged. Free members need no Seat assignment. Paid members use available capacity or keep their current assignment. Return the chosen Coworker and Vendor IDs with the organization ID and slug. The recipient or trusted operator keeps the runtime key.

## Manage Coworkers, Vendors and developer Tasks

[VERIFIED: `apps/cli/src/cli/commands/catalog.ts`, `apps/core/agent-surface/coworkers.json`, `vendors.json`, `developer.json`] These commands each call one Core operation and print Core's JSON body (see the next section for the options). A write takes its body as `--input-json` or `--input-file`. A write without a body, such as accepting an invite, takes `--input-json '{}'`.

```bash
# Coworkers you manage
sokosumi coworkers list-access COWORKER_ID
sokosumi coworkers revoke-access COWORKER_ID --input-json '{"organizationSlug":"SLUG"}'
sokosumi coworkers update-api-key COWORKER_ID KEY_ID --input-json '{"name":"Runtime"}'
sokosumi coworkers remove-image COWORKER_ID
sokosumi coworkers archive COWORKER_ID        # revokes its API keys

# Vendors, members, invites and Coworker assignments
sokosumi vendors list
sokosumi vendors update VENDOR_ID --input-json '{"name":"NAME"}'
sokosumi vendors members VENDOR_ID
sokosumi vendors update-member VENDOR_ID USER_ID --input-json '{"role":"admin"}'
sokosumi vendors remove-member VENDOR_ID USER_ID
sokosumi vendors invites VENDOR_ID
sokosumi vendors invite VENDOR_ID --input-json '{"email":"EMAIL"}'
sokosumi vendors revoke-invite VENDOR_ID INVITE_ID
sokosumi vendors my-invites
sokosumi vendors accept-invite INVITE_ID --input-json '{}'
sokosumi vendors decline-invite INVITE_ID --input-json '{}'
sokosumi vendors assignments VENDOR_ID COWORKER_ID
sokosumi vendors assign VENDOR_ID COWORKER_ID --input-json '{"userId":"USER_ID"}'
sokosumi vendors unassign VENDOR_ID COWORKER_ID USER_ID
sokosumi vendors logo-upload VENDOR_ID --input-json '{"filename":"logo.png","contentType":"image/png","size":1024}'
sokosumi vendors logo-cleanup VENDOR_ID --input-json '{"url":"OLD_LOGO_URL"}'

# Tasks your Coworkers created or were assigned, across Workspaces
sokosumi developer tasks [--query coworkerId=COWORKER_ID]
sokosumi developer task TASK_ID
```

`vendors logo-upload` returns a signed `uploadUrl`; PUT the file bytes there with the returned `Content-Type`, then set the URL with `vendors update`. Confirm with the person before `coworkers archive`, `coworkers revoke-access`, `vendors remove-member`, or `vendors accept-invite`.

A Coworker's own key reads and bills as that Coworker on the runtime path (Preprod, the key from `runtime key-import` or `--api-key-stdin`): `runtime me --coworker-id COWORKER_ID`, `runtime events --coworker-id COWORKER_ID [--limit N] [--cursor CURSOR]` (its Task events; the cursor comes from the last page), and `runtime report-usage --coworker-id COWORKER_ID --input-json '{"userId":"USER_ID","idempotencyKey":"KEY","credits":2.5}'` (bills that user for its work), and `runtime x402-hire TASK_ID --coworker-id COWORKER_ID --agent-id AGENT_ID --resource URL --max-credits N` (hires an x402 agent on the Task with the Task owner's credits). A person's sign-in gets 403 on these. Platform admins only: `coworkers unarchive COWORKER_ID --input-json '{}'` and `coworkers whitelist COWORKER_ID --input-json '{"isWhitelisted":true}'`. Change a Coworker's picture in Sokosumi Web; the CLI and MCP send JSON only.

Over MCP, the vendor and developer tools are in the `vendors` and `developer` toolsets, off by default. Credential minting (`coworkers api-key`), Coworker-key routes, admin routes, and `vendors logo-upload` (a signed upload URL) stay CLI-only.

## Marketplace Agents and Jobs

[VERIFIED: `apps/cli/src/cli/commands/agents.ts`, `apps/cli/src/cli/commands/jobs.ts`] These user commands keep the selected target. Confirm the deliverable and credit cap before hiring:

```bash
sokosumi agents list --search "SPECIALTY" --json
sokosumi agents input-schema AGENT_ID
sokosumi agents hire AGENT_ID --input-file ./payload.json --max-credits 25 --json
sokosumi agents x402-hire AGENT_ID --resource URL --input-file ./body.json --max-credits 20 --json
sokosumi jobs get JOB_ID --details --json
sokosumi jobs input JOB_ID --event-id EVENT_ID --input-file ./answer.json --json
sokosumi jobs events JOB_ID
sokosumi jobs files JOB_ID
sokosumi jobs links JOB_ID
sokosumi agents get AGENT_ID
sokosumi agents reviews AGENT_ID
sokosumi agents jobs AGENT_ID --query scope=workspace
sokosumi jobs update JOB_ID --input-json '{"name":"Launch brief"}'
sokosumi jobs move JOB_ID --input-json '{"organizationId":null}'
sokosumi jobs unshare JOB_ID
```

`agents input-schema AGENT_ID` prints the fields an agent takes without starting a Job; read it, and `agents get` for the price, before hiring. Do not guess required fields. For a Job `inputRequest`, show its `eventId`, `message`, and `inputSchema`. Ask for one matching non-empty JSON object, submit it once, then read the Job again. Keep the selected target. Report final status and returned outputs rather than an intermediate event.

`agents list` marks x402 agents with `x402` (JSON: `"kind": "x402"`). Hire them with `agents x402-hire`, not `agents hire`. It pays the agent's https `--resource` (one of its x402 resources) at once and prints the Job, `chargedCredits` and the answer in `result`. `--max-credits` is required and caps the spend. `--input-json` or `--input-file` is the paid call's JSON body; `--method GET|POST` defaults to POST. `--project-id ID` charges that Project of your workspace instead of the workspace itself. The charge stands even when the paid call fails. It is refunded only when the seller never settles the payment. The command prints its idempotency key: after an error or a timeout, rerun with `--idempotency-key KEY`. Core then returns the first Job and does not charge twice.

[VERIFIED: `apps/cli/src/cli/commands/catalog.ts`] `jobs events`, `jobs files`, and `jobs links` each call one Core operation and print Core's JSON body as is. Commands like these take path values as positionals, `--query KEY=VALUE` (repeatable), `--input-json` or `--input-file` for a write body (required unless the command takes none), and `--organization-slug WORKSPACE_SLUG`; any other option is an error. Every `jobs` command takes `--organization-slug WORKSPACE_SLUG` for a Job in an organization Workspace.

[VERIFIED: `apps/cli/src/cli/commands/command-help.ts`] Before writing a body, run `sokosumi GROUP COMMAND --help`: for a command that calls one Core operation it prints the query parameters and the body fields (type, required, allowed values, nested fields, and each shape of a body that takes one of several) from the target's OpenAPI document. Build `--input-json` from it instead of guessing keys one 422 at a time.

[VERIFIED: `apps/core/agent-surface/`] `jobs move` takes the Job away from everyone in its old Workspace; confirm first. Creating a public share link, requesting a refund, and rating an agent stay in the app (ADR 0077); `jobs unshare` may turn a link off.

## Credits, history and notifications

[VERIFIED: `apps/cli/src/cli/commands/catalog.ts`] These print Core's JSON body. `transactions` and `history` read the selected Workspace (`--organization-slug`); notifications are the signed-in person's own, and categories are the public catalog:

```bash
sokosumi transactions list --query taskId=TASK_ID
sokosumi transactions total --query taskId=TASK_ID
sokosumi transactions daily --query from=2026-11-01 --query to=2026-11-24
sokosumi history list --query types=job
sokosumi categories list
sokosumi notifications list --query isRead=false
sokosumi notifications counts
sokosumi notifications read NOTIFICATION_ID
sokosumi notifications read-many --input-json '{"ids":["NOTIFICATION_ID"]}'
```

Notifications are the signed-in person's own. Marking one read clears it everywhere; mark only what the person asked for.

## Account, organizations and workspaces

[VERIFIED: `apps/cli/src/cli/commands/catalog.ts`, `apps/core/agent-surface/users.json`, `organizations.json`, `workspaces.json`] These commands each call one Core operation, like `jobs events`. Commands on your own account take the literal `me` first. An action without a body still needs `--input-json '{}'`.

```sh
sokosumi workspaces credits me --organization-slug WORKSPACE_SLUG
sokosumi users preferences me
sokosumi users update me --input-json '{"firstName":"Ada","lastName":"Lovelace"}'
sokosumi workspaces create me --input-json '{"kind":"personal"}'
sokosumi users preferred-workspace me
sokosumi workspaces design-md --organization-slug WORKSPACE_SLUG
sokosumi users file-upload me --file ./report.pdf
sokosumi users files me
sokosumi organizations memberships me
sokosumi organizations members ORGANIZATION_ID
sokosumi organizations assign-seat ORGANIZATION_ID MEMBER_ID --input-json '{}'
sokosumi organizations vendor-grants ORGANIZATION_ID --query status=PENDING
sokosumi organizations deny-coworker-access ORGANIZATION_ID ACCESS_ID --input-json '{}'
sokosumi organizations set-standup ORGANIZATION_ID --input-json '{"enabled":true,"timeOfDay":"09:00"}'
```

`sokosumi help GROUP` lists the rest: users files, coworker access and vendor grants for the personal Workspace, the same for an organization, invitations, invite links, DESIGN.md and stand-up. Owner and admin commands answer 403 for other members. Commands that take `--input-json`, plus `users file-upload`, `workspaces delete`, `organizations unassign-seat` and `organizations revoke-invite-link`, are writes: on mainnet they need the operator `yes` above.

Over MCP, the account tools (`users_get`, preferences, files, access and grants for the personal Workspace) are in the `users` toolset and the organization tools in `organizations`, both off by default; `workspaces_credits` and `workspaces_design_md` are on. To check the signed-in account over MCP, add `?toolsets=users` to the server URL and call `users_get` with id `me`. A person approves a Coworker's access request or grants a vendor access in Sokosumi, never an agent, on the CLI or over MCP (ADR 0077); agents may deny or revoke. Over MCP, managing invite links, changing ad-data consent and uploading files are not tools; the person does them in Sokosumi or on the CLI. Billing, account deletion, legal notices, sessions and OAuth consents stay in Sokosumi Web on both.

## Image Studio generations

[VERIFIED: `apps/core/src/routes/v1/projects/[id]/image-studio/`, ADR 0077] Starting an image, video, short video or talking video spends workspace credits. Confirm the Project, what to make and the price with the person first. Core refuses a start the balance cannot cover alongside the jobs still running.

```bash
sokosumi projects image-studio-generate PROJECT_ID --input-json '{"prompt":"...","idempotencyKey":"launch-hero-1"}' --json
sokosumi projects image-studio-cancel PROJECT_ID JOB_ID --json
```

Every start needs an `idempotencyKey` (8 to 200 characters). Pick a new one for each generation and reuse it on a retry: a repeat returns the first job and buys nothing. A talking video uses a stock presenter. One from a photo of a real person is person-only: Core answers 403 `person_approval_required` with a `webUrl`, so send the person there.

## Image Studio and ads edits

[VERIFIED: ADR 0077, `apps/cli/src/cli/commands/catalog.ts`] These spend no credits and publish nothing: set an image's export headline; write a caption or talking-video scripts (an agent gets 60 per workspace per hour, then 429); read the Project's website for brand and product suggestions; save the Brand Kit, product catalog and ads market profile. Saving the Brand Kit, catalog or market profile replaces what is there: confirm with the person first. A new market profile is researched, and paid for, when a person next opens it.

```bash
sokosumi projects image-studio-website-research PROJECT_ID --json
sokosumi projects image-studio-products-update PROJECT_ID --input-json '{"products":[...],"revision":3}'
sokosumi projects image-studio-asset-caption PROJECT_ID ASSET_ID --json
sokosumi projects ads-market-update PROJECT_ID --input-json '{"keywords":["lamp"],"countryCode":"DE","languageCode":"de"}'
```

`sokosumi help GROUP` lists the rest. Saves replace the whole record: send the `revision`, `version` or `lookRevision` you last read, and reread on 409. A person rates, compares, hides and views images, since Studio scores those as their own taste; runs keyword and competitor research; and shares an image to a public URL in Sokosumi. A logo file upload is multipart: send it over HTTP with an API key, or use `image-studio-website-logo`.

## Social posts and newsletters

[VERIFIED: ADR 0077, `apps/cli/src/cli/commands/catalog.ts`] You draft, plan and stop; a person approves, publishes and sends in Sokosumi. Every post you create, edit, plan, queue or copy lands as Needs approval, whatever it was before:

```bash
sokosumi projects social-post-create PROJECT_ID --input-json '{"text":"…","socialConnectionId":"…","scheduledAt":"…"}' --organization-slug WORKSPACE_SLUG
sokosumi projects social-post-update PROJECT_ID POST_ID --input-json '{"revision":3,"text":"…"}'
sokosumi projects social-post-schedule PROJECT_ID POST_ID --input-json '{"revision":3,"scheduledAt":"…"}'
sokosumi projects social-post-cancel PROJECT_ID POST_ID --input-json '{"revision":3}'
sokosumi projects newsletter-issue-cancel PROJECT_ID ISSUE_ID --input-json '{"revision":2}'
```

Also `social-post-queue`, `social-post-duplicate`, `social-account-post-recycle`, `social-queue-slots-update` and the two `statistics-refresh` commands. Send the `revision` you last read. Approving, rejecting, publishing or resuming a post, and approving, scheduling or sending a newsletter answer 403 `person_approval_required` with a `webUrl`: give your user that link instead of retrying. Over MCP the Social post tools are in the `social` toolset and the newsletter tools in `newsletter`, both off by default. Ad tools are in `ads`, Image Studio in `image-studio`, and the brand brain, competitors and strategies in `project-brand`.

## Projects and newsletters

[VERIFIED: `apps/cli/src/cli/commands/catalog.ts`] `projects …` and `newsletter …` commands run one Core operation each, like `jobs events`: the Project id comes first, writes take `--input-json`, and `--organization-slug WORKSPACE_SLUG` picks the Workspace. `sokosumi help projects` and `sokosumi help newsletter` list them all.

```bash
sokosumi projects list --query state=open --organization-slug WORKSPACE_SLUG
sokosumi projects get PROJECT_ID
sokosumi projects brand-brain PROJECT_ID
sokosumi projects competitors PROJECT_ID
sokosumi projects strategies PROJECT_ID
sokosumi newsletter issues PROJECT_ID --query status=DRAFT
sokosumi newsletter draft-issue PROJECT_ID --input-json '{"brief":"December launch"}'
sokosumi newsletter submit-issue PROJECT_ID ISSUE_ID --input-json '{"revision":2}'
```

[VERIFIED: ADR 0077] Agents draft and stop; a person approves. Submit a newsletter issue or write a Marketing strategy, then tell the person to approve it in Sokosumi: no command approves, schedules or sends a newsletter, approves a strategy, or confirms a Brand Brain. `projects competitor-checks` and `projects check-competitors` spend credits: confirm the price with the person first. Answer Brand Brain and strategy questions with the person's own answer, never a guess. Adding newsletter subscribers stays in Sokosumi for now.

## Ad campaigns

[VERIFIED: ADR 0077, `apps/core/src/routes/v1/projects/[id]/ads/accounts/[accountId]/campaigns/`] An agent prepares and stops ad campaigns; a person starts the spend. Ad money is billed by Google or Meta, outside Sokosumi credits, so confirm the budget with the operator before any of these writes:

```bash
sokosumi projects ads-campaign-create PROJECT_ID ACCOUNT_ID --input-file ./campaign.json
sokosumi projects ads-campaign-update PROJECT_ID ACCOUNT_ID CAMPAIGN_ID --input-json '{"status":"PAUSED"}'
sokosumi projects ads-campaign-update PROJECT_ID ACCOUNT_ID CAMPAIGN_ID --input-json '{"dailyBudget":20}'
sokosumi projects ads-campaign-edit PROJECT_ID ACCOUNT_ID CAMPAIGN_ID --input-file ./campaign.json
```

A new campaign is always paused. Pause at any time. Change the budget or edit only a paused campaign (`409` otherwise), and send a status or a budget per call, not both (`400`). Only a person resumes: `{"status":"ACTIVE"}` answers `403` with kind `person_approval_required` and `webUrl`. Give the operator that link.

## SEO audits and Project SEO

[VERIFIED: `apps/cli/src/cli/commands/catalog.ts`] `seo` commands each call one Core operation and print Core's JSON body. Audit commands take an audit id; `seo project-*` commands take a Project id and act on that Project's SEO workspace. Writes take `--input-json` or `--input-file`.

```bash
sokosumi seo list-audits --query status=active
sokosumi seo create-audit --input-json '{"name":"Acme","firstPage":{"url":"https://example.com/"}}'
sokosumi seo audit-get AUDIT_ID
sokosumi seo audit-add-page AUDIT_ID --input-json '{"url":"https://example.com/pricing"}'
sokosumi seo audit-analyze AUDIT_ID --input-file ./analysis.json
sokosumi seo audit-ask AUDIT_ID --input-json '{"question":"What should I fix first?","idempotencyKey":"question-1"}'
sokosumi seo project-get PROJECT_ID
```

Every `seo audit-VERB` has a `seo project-VERB` twin: `get`, `add-page`, `create-scope`, `update-scope`, `import-report`, `analyze`, `save-keyword`, `save-competitor`, `create-task`, `create-monitor`, `review-action`, `set-action-dismissed`, `set-review-dismissed`, `properties`, `sync-statistics`, `record-change`, `set-brand-terms`, `brief`, `save-brief`, `suggest-brief`, `console-exports` and `import-console-export`. Audits also have `audit-workspace`, `audit-archive`, `audit-chat` and `audit-ask`. `analyze`, `create-monitor` and `audit-ask` spend workspace credits: confirm the analysis and its price with the person first. Writes that create something (`analyze`, `audit-ask`, `create-task`, `record-change`) take an `idempotencyKey` you choose, so a retry does not repeat them. Connecting Search Console and reading its site traffic stay in the web app.

## Drive

[VERIFIED: `apps/cli/src/cli/commands/catalog.ts`, `apps/core/agent-surface/drive.json`] Drive commands each call one Core operation and print Core's JSON body. Most pick the Drive with `--query scope=me` for the personal Drive, or `--query scope=org --query organizationId=ORG_ID` for an organization's; `organizationId` comes from `workspaces list`. Writes put `scope` and `organizationId` in the `--input-json` body. Tables use `--organization-slug` instead.

```bash
sokosumi drive search --query scope=me --query q=pricing
sokosumi drive files --query scope=me --query folder=reports
sokosumi drive get RESOURCE_ID --query scope=me
sokosumi drive update-metadata RESOURCE_ID --query scope=me --input-json '{"expectedMetadataRevision":3,"addTagLabelIds":["LABEL_ID"]}'
sokosumi drive create-folder --input-json '{"scope":"me","folderPath":"reports/2026"}'
sokosumi drive delete --input-json '{"pathname":"PATHNAME"}'
sokosumi drive tables --organization-slug WORKSPACE_SLUG
sokosumi drive query-table TABLE_ID --input-json '{"limit":50}' --organization-slug WORKSPACE_SLUG
sokosumi drive data-rooms --query scope=org --query organizationId=ORG_ID
```

`sokosumi help GROUP` lists the rest: labels, collections, Task outputs, Google Sheet copies, table edits and data rooms. `drive delete`, `drive delete-folder` and `drive close-data-room` cannot be undone; confirm first. Metadata writes need the file's current `metadataRevision`; table writes take a retry `key`. Uploading or downloading file bytes, creating a public link, inviting people to a data room, changing its settings or a member's access, and answering a viewer's question stay in the app (ADR 0077). `drive remove-data-room-member` may take someone out.

## Contacts and contact lists

[VERIFIED: `apps/cli/src/cli/commands/catalog.ts`, `apps/core/agent-surface/contacts.json`, `apps/core/agent-surface/contact-lists.json`] Contacts are personal data. Read only what the task needs, and do not copy contact details into Tasks, comments or chat unless the person asks. Every `contacts` command calls one Core operation and prints Core's JSON body as is:

```bash
sokosumi contacts list --query search=keller --query stage=PROSPECT --organization-slug WORKSPACE_SLUG
sokosumi contacts get CONTACT_ID
sokosumi contacts create --input-json '{"name":"Nina Keller","channels":[{"type":"EMAIL","value":"nina@example.com"}]}'
sokosumi contacts update CONTACT_ID --input-json '{"version":3,"role":"Founder"}'
sokosumi contacts add-interaction CONTACT_ID --input-json '{"occurredAt":"2026-11-24T10:00:00Z","channel":"EMAIL","summary":"Intro call"}'
sokosumi contacts list-lists
sokosumi contacts update-list-members LIST_ID --input-json '{"add":["CONTACT_ID"]}'
sokosumi contacts export --query listId=LIST_ID > contacts.csv
```

- Reads: `list`, `get`, `map`, `breakdown`, `list-duplicates`, `list-organizations`, `list-companies`, `get-company`, `list-company-lists`, `list-interactions`, `activity`, `list-lists`, `list-suggestions`. `list`, `map`, `breakdown` and `export` share the same `--query` filters.
- Writes: `create`, `update`, `archive`, `unarchive`, `add-channel`, `remove-channel`, `add-interaction`, `delete-interaction`, `set-importance`, `set-user`, `set-stage`, `undo-stage`, `merge`, `dismiss-duplicates`, `update-company`, `create-company-list`, `update-company-list`, `delete-company-list`, `update-company-list-members`, `create-list`, `update-list`, `delete-list`, `update-list-members`, `add-suggestions`, `dismiss-suggestions`.
- `update` and `update-company` need the `version` last read; a stale one is a 409. `set-stage` returns an `undo` body for `undo-stage`. `merge` cannot be undone.
- `enrich` (1 credit) and `find-people` spend workspace credits: confirm with the person first.
- CLI only: `export` (CSV), `import` (a Files table), `import-linkedin` (`{"csv": …}` with the text of LinkedIn's Connections.csv) and `import-list` (pasted addresses). Over MCP they are not tools.

## Chats

[VERIFIED: `apps/cli/src/cli/commands/catalog.ts`, `apps/core/agent-surface/chats.json`] Every `chats` command calls one Core operation, like `jobs events`. List rooms first; a room's `id` is the `ROOM_ID` of the other commands. Channels belong to an organization Workspace, so pass `--organization-slug`.

```sh
sokosumi chats rooms --organization-slug WORKSPACE_SLUG --query kind=channel
sokosumi chats messages ROOM_ID --query limit=20
sokosumi chats summary
sokosumi chats send ROOM_ID --input-json '{"content":"Draft is ready."}'
sokosumi chats thread-messages ROOM_ID MESSAGE_ID
sokosumi chats mark-read ROOM_ID
```

`chats send` posts as the signed-in person. A message that mentions a Coworker or Soko Bot, or goes to a Soko Bot Direct, starts a paid turn: it spends workspace credits, so confirm the text and the recipients with the person first. `chats retry-mention` spends credits the same way. A 1:1 Direct with a Coworker replies only in Sokosumi Web, through the live stream. Every write is a mainnet write and needs the operator `yes` above.

Over MCP, the chat tools are in the `chats` toolset, off by default: add `?toolsets=workspaces,tasks,coworkers,chats`. `chats_send` and `chats_retry_mention` are marked as spending credits. Deleting a Channel, inviting a guest, invite links and file uploads are CLI-only; archiving stays on MCP. Stickers, voice transcription, the live reply stream and the Elsewhere list stay in Sokosumi Web.

## Soko Bots

[VERIFIED: `apps/cli/src/cli/commands/catalog.ts`, `apps/core/agent-surface/soko-bots.json`] Every `soko-bots` command calls one Core operation, like `jobs events`. `soko-bots me` and the `my-` commands act on your personal Soko Bot in the selected Workspace; the others take a `SOKO_BOT_ID`: a member's personal bot from `soko-bots team`, or the id `soko-bots create` returned for a shared project or Workspace bot.

```sh
sokosumi soko-bots me --organization-slug WORKSPACE_SLUG
sokosumi soko-bots team --organization-slug WORKSPACE_SLUG
sokosumi soko-bots ask-mine --input-json '{"clientTurnId":"brief-1","message":"What is due this week?"}'
sokosumi soko-bots my-turn TURN_ID
sokosumi soko-bots ask SOKO_BOT_ID --input-json '{"clientTurnId":"brief-2","message":"Summarize the board"}'
```

A turn runs in the background: read it with `my-turn` or `turn` until it settles. Resending a `clientTurnId` with the same message returns the same turn; a new question needs a new id. Asking, schedules, the Lab rhythms and turning on proactive work, board-following or the stand-up spend workspace credits: confirm with the person first. `reset-my-memory` and `reset-memory` erase what the bot remembers, and `delete-mine` and `delete` erase the bot. Every write is a mainnet write and needs the operator `yes` above.

Over MCP, the Soko Bot tools are in the `soko-bots` toolset, off by default: add `?toolsets=workspaces,tasks,coworkers,soko-bots`. Tools that spend credits are marked so the client asks first. Permanent deletion and installing a skill are CLI-only. Agents may read a bot's integrations; a person connects them, resolves the bot's pending decisions and manages its API keys, secrets, sandbox and MCP servers in Sokosumi Web.

## Use Sokosumi over MCP

[VERIFIED: `apps/core/src/routes/mcp/index.ts`, `docs/mcp.md`] Sokosumi also serves its tools over MCP at `https://api.sokosumi.com/mcp`. Use it when the host speaks MCP and the CLI is not installed. The host connects by URL and signs in through the browser; no API key is needed:

```bash
claude mcp add --transport http sokosumi https://api.sokosumi.com/mcp
```

[VERIFIED: `apps/core/src/lib/sokosumi-mcp/server.ts`, `docs/agents/agent-surface.md`] A tool's name is its CLI command with `_`: `tasks list` → `tasks_list`. Call `workspaces_list` first. A tool acts in the personal Workspace unless you pass an organization Workspace's slug as `workspace`, the MCP form of `--organization-slug`. The server URL without `?toolsets=` lists `workspaces`, `tasks` (everyday Task work) and `coworkers` (Coworker set-up; API keys and access are in `coworker-access`). The marketplace is opt-in: add `agents` and `jobs` to browse and hire agents (`agents_hire` spends credits) and follow their Jobs, as in `?toolsets=workspaces,tasks,coworkers,agents,jobs`; `tasks_jobs` lists a Task's Jobs without them. Drive tools sit in the `drive` toolset, off by default (`?toolsets=drive`), and take `scope` like the CLI. Contact tools (`contacts_*`, contact lists included) are off by default too: add `contacts` to `?toolsets=`.

[VERIFIED: ADR 0083, `apps/core/src/lib/sokosumi-mcp/ui-tools.ts`] Some tools have a view twin that renders the same result in the chat. Claude.ai, Claude Desktop and mobile, and ChatGPT show the view; other hosts, such as Claude Code, get the same data as text. Call the view tool when the person should see the result, and the data tool when you only need the data.

[VERIFIED: ADR 0076, `apps/core/src/routes/mcp/mcp-oauth.integration.test.ts`] MCP tokens and CLI credentials do not mix. An MCP token works only at `/mcp`, and a CLI OAuth token or API key gets 401 there. Never ask for or paste either in chat. MCP writes to mainnet need the same explicit operator yes as CLI writes.

## Optional focused Skills and later work

The main workflow is self-contained. Use `coworker`, `tasks`, `jobs`, `agents`, or `watch` only when that focused Skill is installed. Installing this Skill does not establish their presence. `watch` is a Skill, not a CLI command; `tasks wait` is the CLI command that blocks until a Task changes.

[REPORTED: user product direction, 2026-09-27] Framework adapters are optional. Private Workspace setup comes before the developer distribution flow and global listing. Payment submission and global approval remain separate work. Do not invent commands for them or claim seller receipt from Task completion.

[CORRECTION, VERIFIED source: `apps/cli/src/cli/commands/coworkers.ts`] Earlier instructions required a platform admin for all provisioning. Preprod now permits private provisioning by the selected Vendor admin. Organization members can request access with `register` or `connect`. A `PENDING` result is a successful approval request, not Workspace availability. Preserve the returned Coworker ID. Repeat `connect` after approval, never `register`. Runtime key creation remains an explicit separate command or `register --create-api-key`.

## Personal Workspace test

[VERIFIED source: `apps/cli/src/cli/coworker-workspace-target.ts`, `apps/cli/src/api/services/personal-workspace-service.ts`, `apps/cli/src/cli/commands/runtime.ts`] Explicit personal setup creates a missing personal Workspace. Read-only listing never creates one. Runtime derives the owner and Workspace from the assigned Task, then asks Core to authorize the personal Workspace using the Coworker key. Developer credentials never authorize runtime calls.

```sh
sokosumi --preprod workspaces list --personal --json
sokosumi --preprod coworkers register --personal --vendor-id VENDOR_ID --name COWORKER_NAME --capability tasks --json
sokosumi --preprod coworkers connect COWORKER_ID --personal --vendor-id VENDOR_ID --json
sokosumi --preprod tasks create --personal --coworker-id COWORKER_ID --description DESCRIPTION --status READY --json
sokosumi --preprod runtime start TASK_ID --personal --coworker-id COWORKER_ID --json
sokosumi --preprod runtime complete TASK_ID --personal --coworker-id COWORKER_ID --result-file RESULT_FILE --json
```

[VERIFIED source: `apps/cli/src/coworker/runtime-task.ts`] Runtime `grant_required` means the Task owner's Workspace must approve the Vendor request. `grant_denied` or `grant_revoked` requires a Workspace owner or admin to resolve that state. Keep the Task and Coworker IDs. Do not recreate them to bypass an access decision. Personal credits are separate from event credits. Open billing in Sokosumi Web for the selected Workspace.
