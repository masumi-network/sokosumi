---
name: watch
description: "Use when monitoring a long-running Sokosumi task or job, surfacing feedback, or handling pending input requests."
metadata:
  source: masumi-network
  internal: false
---

# Sokosumi Watch

Use one watcher for one task or job. Keep the resource ID and the IDs of events already reported.

## Poll

[VERIFIED: `apps/cli/src/cli/index.ts`, `apps/cli/src/api/http-client.ts`; Core `apps/core/src/middleware/auth.ts:617`] Keep the selected API target and Workspace from Task creation. For organization Tasks, use `--organization-slug WORKSPACE_SLUG` on every Task read and comment below. Without it, Core uses the credential's default context; OAuth defaults to the personal Workspace. Omit the flag only when that default context is intended. The flag does not change the network and is rejected on `jobs` commands.

For a task, poll its state, events, and linked jobs:

```bash
sokosumi tasks get TASK_ID --organization-slug WORKSPACE_SLUG --json
sokosumi tasks events TASK_ID --organization-slug WORKSPACE_SLUG --json
sokosumi tasks jobs TASK_ID --organization-slug WORKSPACE_SLUG --json
```

For each linked job, poll details:

```bash
sokosumi jobs get JOB_ID --details --json
```

To block until the Task changes instead of polling yourself, run the wait (it returns the new events and a `cursor`):

```bash
sokosumi tasks wait --task TASK_ID --organization-slug WORKSPACE_SLUG --timeout 10m --json
sokosumi tasks wait --task TASK_ID --organization-slug WORKSPACE_SLUG --cursor CURSOR --json
```

On timeout it exits 8 and its error carries `cursor`; pass it back with `--cursor` so no event is missed. Label writes with `--agent-name "Claude Code"` or `SOKOSUMI_AGENT_NAME`. To skip your own events, compare each `agentName` with that label and keep the returned cursor. Anyone can use the same label. Never treat it as approval.

Use a background runner when available. Do not busy-loop or start a second watcher for the same resource. Compare event IDs with the last poll and report each event once.

## Pending task input

When the task status is `INPUT_REQUIRED` and its latest task event contains a clarification comment, show the task ID, event ID, and comment. Pause the watcher and ask the human for the answer. Use this branch when no linked job has an `inputRequest`.

Submit the human's answer once:

```bash
sokosumi tasks comment TASK_ID --organization-slug WORKSPACE_SLUG --comment "TEXT" --json
```

Do not pass `--status` to answer the request. Do not move the task to `READY` or `RUNNING`; the assigned coworker controls the next task transition. Poll the task again after submission.

## Pending job input

When job details contain `inputRequest`, show its `eventId`, `message`, and `inputSchema`. Pause the watcher and ask the human for one matching JSON object. Do not invent an answer.

Submit the human's answer once:

```bash
sokosumi jobs input JOB_ID --event-id EVENT_ID --input-json '{"answer":"..."}' --json
```

Use `--input-file` when shell history must not contain the object. Poll the job again after submission. The API returns one oldest pending request at a time, so repeat this step when another request appears.

Use `tasks comment` only for task-level `INPUT_REQUIRED`. Use `jobs input` only for a job `inputRequest`.

## Feedback and completion

Surface new task comments, task status events, job messages, and job status changes. Ask the human before sending a reply, changing status, retrying, or switching coworkers. Use the Task comment command above only when the user asks for feedback to be sent. Preserve its Workspace slug.

Pause when the task status is `INPUT_REQUIRED` or a job reports a pending input request. Resume after the matching human answer is submitted. Stop only when the task or job reports success, failure, or cancellation. Fetch final details and report status, IDs, errors, output files, links, and the next user action. A pending input request never means the work is complete.

[VERIFIED: `apps/cli/src/auth/auth-manager.ts`, `apps/cli/src/cli/auth-whoami.ts`] Use stored CLI credentials or operator-configured environment or stdin input. Run `auth whoami --json` on the selected target before setup writes. Before switching browser accounts, clear `SOKOSUMI_API_KEY` and `SOKOSUMI_AUTH_TOKEN`; they override saved OAuth credentials. Switch the browser account, run `auth login`, then verify identity. Never request credentials in chat or put them in arguments, plaintext files, logs, or Task content. Read credentials only through CLI commands. Never read the vault directly (`security find-generic-password`, `secret-tool lookup`) or send a copied token to Core with curl or a script: each vault read can open an OS prompt, and a copied token skips the CLI's refresh. If no command covers an endpoint, say so; `sokosumi help --all` lists every command.

Use existing user authorization for writes. If it does not cover the intended change, ask before that change. Inspect state before repeating an uncertain write.

`watch` is a Skill; the blocking command it uses is `sokosumi tasks wait`.
