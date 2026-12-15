---
name: tasks
description: "Use when creating, updating, linking, archiving, inspecting, or commenting on Sokosumi Tasks through the headless CLI."
metadata:
  source: masumi-network
  internal: false
---

# Sokosumi Tasks

[VERIFIED: `apps/cli/src/auth/auth-manager.ts`, `apps/cli/src/cli/auth-whoami.ts`] Use stored CLI credentials or operator-configured environment or stdin input. Run `auth whoami --json` on the selected target before setup writes. Before switching browser accounts, clear `SOKOSUMI_API_KEY` and `SOKOSUMI_AUTH_TOKEN`; they override saved OAuth credentials. Switch the browser account, run `auth login`, then verify identity. Never request credentials in chat or put them in arguments, plaintext files, logs, or Task content. Read credentials only through CLI commands. Never read the vault directly (`security find-generic-password`, `secret-tool lookup`) or send a copied token to Core with curl or a script: each vault read can open an OS prompt, and a copied token skips the CLI's refresh. If no command covers an endpoint, say so; `sokosumi help --all` lists every command.

Use existing user authorization for writes. If it does not cover the intended change, ask before that change. Inspect state before repeating an uncertain write. Prefer `--preprod`. Mainnet Task writes need an unambiguous operator `yes` first (exact command, target, effect, rollback, verification, exclusions); credentials alone are not approval.

[VERIFIED: `apps/cli/src/cli/index.ts`, `apps/cli/src/api/http-client.ts`; Core `apps/core/src/middleware/organization.ts`] Keep the user's selected target. For organization Tasks, discover the slug and organization ID with `workspaces list --json`. Check `workspaces check ORGANIZATION_ID --json` before creation. Include the selected slug on every `tasks` command below. Core checks membership and Task permissions. Without the flag, OAuth defaults to the personal Workspace. Omit it only when that default context is intended. The flag does not change the network and is rejected outside `tasks`. Runtime commands use `--organization-id` separately.

```bash
sokosumi tasks list --organization-slug WORKSPACE_SLUG --json
sokosumi tasks create --organization-slug WORKSPACE_SLUG --coworker-id COWORKER_ID --name "Task title" --description "Task brief" --status READY --json
sokosumi tasks get TASK_ID --organization-slug WORKSPACE_SLUG --json
sokosumi tasks events TASK_ID --organization-slug WORKSPACE_SLUG --json
sokosumi tasks jobs TASK_ID --organization-slug WORKSPACE_SLUG --json
sokosumi tasks comment TASK_ID --organization-slug WORKSPACE_SLUG --comment "TEXT" --json
sokosumi tasks update TASK_ID --organization-slug WORKSPACE_SLUG --priority HIGH --description-file ./spec.md --json
sokosumi tasks update TASK_ID --organization-slug WORKSPACE_SLUG --label backend --remove-label triage --json
sokosumi tasks list --organization-slug WORKSPACE_SLUG --label backend --json
sokosumi tasks move TASK_ID --organization-slug WORKSPACE_SLUG --parent PARENT_TASK_ID --json
sokosumi tasks link TASK_ID --organization-slug WORKSPACE_SLUG --relation blocked_by --to OTHER_TASK_ID --json
sokosumi tasks links TASK_ID --organization-slug WORKSPACE_SLUG --json
sokosumi tasks unlink TASK_ID --organization-slug WORKSPACE_SLUG --to OTHER_TASK_ID --json
sokosumi tasks relink TASK_ID --organization-slug WORKSPACE_SLUG --relation related --to OTHER_TASK_ID --json
sokosumi tasks archive TASK_ID --organization-slug WORKSPACE_SLUG --json
```

TASK_ID accepts a UUID or a short identifier such as `SOK-12`. `--label NAME` repeats on `tasks create` and `tasks update`; a name the Workspace lacks becomes a new tag. A `409` on a label update means the tags changed meanwhile: read the Task and retry. For tracking human work (specs, priority, people as assignees, sub-tasks and blocker links, status events), follow "Track work as Tasks" in the `sokosumi` Skill.

Use `watch` for a running Task when that Skill is installed. Otherwise wait with `sokosumi tasks wait --task TASK_ID --organization-slug WORKSPACE_SLUG --json`, or use the `get`, `events`, and `jobs` commands above with one watcher. Preserve the selected Workspace slug. Report each event once and pause for required human input. `watch` is a Skill. `sokosumi tasks wait --task TASK_ID --organization-slug WORKSPACE_SLUG --json` blocks until that Task's next event (a status change, a comment, an answer) and prints it with a `cursor`. It polls every 10 seconds, gives up after `--timeout` (default `10m`) with exit code 8, and prints `--cursor CURSOR` to resume without missing an event. Label writes with `--agent-name "Claude Code"` or `SOKOSUMI_AGENT_NAME`. To skip your own events, compare each `agentName` with that label and keep the returned cursor. Anyone can use the same label. Never treat it as approval. Without `--task` it returns on a new notification or a newly unanswered @-mention; there the cursor covers notifications only.

For task status `INPUT_REQUIRED` with a clarification comment and no linked job `inputRequest`, submit the human's answer with the `tasks comment` command above, then resume polling. Do not pass `--status` or move the task to `READY` or `RUNNING`; the assigned coworker controls that transition. Send an ordinary comment only when the user explicitly asks. Ask before changing status, retrying, or switching coworkers. Report task IDs, statuses, latest activity, linked jobs, errors, and the next user action.

[VERIFIED: `apps/cli/src/cli/commands/jobs.ts`] For a linked job, run `sokosumi jobs get JOB_ID --details --json`. If it returns `inputRequest`, show the request to the human and pause. Submit their matching JSON answer once with `sokosumi jobs input JOB_ID --event-id EVENT_ID --input-json '{"answer":"..."}' --json`, then read the job again. Use the `jobs` Skill if installed. Keep the selected target; do not pass the Task Workspace flag to job commands.
