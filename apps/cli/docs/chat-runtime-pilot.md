# Chat runtime pilot

A Coworker answers @mentions in one internal Room from its owner's computer: `sokosumi runtime serve` polls Core, runs each turn once through a local ACP agent (pinned `@agentclientprotocol/codex-acp@2.16.0`) and posts the answer. No Sokosumi credits are charged and the agent takes no product actions.

## Status

[VERIFIED: local stack, 2026-12-16] Codex answered through `runtime serve` ("17 times 3 is 51."). A shell request was denied and no file was written. A runtime killed mid-turn showed `runtime_interrupted`. A mention with no runtime polling failed at once with `runtime_offline`. Retry of the started turn returned 409.

[OPEN] Pilot Workspace, owner and participants are not named. `COWORKER_CHAT_RUNTIME_ENABLED` is off in every deployment. No production data was written.

## How a turn runs

1. The owner @mentions the Coworker. If no chat runtime key for that Room and Network polled within 20 s, the mention fails at once as **offline**. If the flag is off, it also fails as offline. If someone else asked, it fails as **owner only**.
2. If a runtime is online, the mention is queued for 60 s and the Room shows the Coworker thinking.
3. The runtime claims it (30 s lease, fenced, one live claim per Coworker) and opens the ACP session. Then it calls `start`, which is the one-time grant: the first `start` marks the turn started and returns the prompt, and every later `start` gets 409. A lost `start` answer is never retried, so a turn never runs twice.
4. `finish` writes the answer into the reply, or the error into a failed card. When a queued turn is not started in 60 s, it fails as offline. When a started turn stops renewing or passes the 240 s turn bound, it fails as **interrupted**. Retry refuses a started turn.

The agent gets no file system, terminal or MCP capability from the client, and every `session/request_permission` is rejected. Codex's only reject option ends the turn, so a request for a command ends that turn with "The agent asked to run a command or change files". Its environment is the OS variables plus the names given with `--agent-env`, never `SOKOSUMI_*`.

## Local demo (isolated)

Needs Node 26, a logged-in `codex` (`~/.codex`), PostgreSQL and a worktree with `pnpm install`.

1. Build a database from the baselines and seed the auth fixtures, as `local-stack up` does (`.agents/skills/verify-sokosumi/bin/local-stack`).
2. Start Core with `COWORKER_CHAT_RUNTIME_ENABLED=true`.
3. Create a Vendor, a Coworker with `capabilities = {chat}`, and an internal channel with the owner and the Coworker as members.
4. As an admin, run `PATCH /v1/coworkers/{id}` with `{"chatRuntimeOwnerUserId": OWNER}`. Then, as that owner (who must manage the Coworker's Vendor and be in the Room), run `POST /v1/coworkers/{id}/api-keys` with `{"chatRoomId": ROOM, "expiresAt": ...}`. A new key revokes the previous key for that Room.
5. Install the agent in its own directory: `npm install @agentclientprotocol/codex-acp@2.16.0`.
6. Run:

   ```bash
   INITIAL_AGENT_MODE=read-only NO_BROWSER=1 sokosumi runtime serve \
     --coworker-id ID --api-key-stdin --api-url http://localhost:PORT \
     --acp "$DIR/node_modules/.bin/codex-acp" --cwd "$WORKDIR" \
     --agent-env INITIAL_AGENT_MODE --agent-env NO_BROWSER < key.txt
   ```

7. Post `@coworker:SLUG question` as the owner. Stop `serve` and post again to see offline. Kill it during a long answer to see interrupted.

`runtime key-import --chat` stores the key in the OS vault per origin, Network and Coworker. A headless session without keychain access cannot store it, so use `--api-key-stdin` there.

## Lessons

- codex-acp ends the whole turn with `stopReason: cancelled` when a permission is rejected. Its reject option means "No, and tell Codex what to do differently". The client reports a denied action, not a generic failure.
- Core error bodies are JSON. The CLI reads a non-JSON body as a transport error and retries. A test fixture that answers 403 with plain text makes `serve` loop instead of stopping.
- Task `runtime *` commands never read the environment. Chat commands read `SOKOSUMI_NETWORK`, so `runCli` passes `env` only to `serve` and `key-import --chat`.

- The agent API key lookup in `middleware/auth` is in the recorded Network parity baselines. Adding a selected column changes their SQL, so re-record them (`apps/core/src/test/recorded-parity-baselines.md`). Here that meant `task-credits-spend` and `task-x402-payment-spend`, plus `task-payment-catalog`, which the recorder rewrote.

## Not in this pilot

Streaming partial answers, other ACP agents, retargeting Task runtimes off the frozen Preprod host, listing a key's Room in `GET /coworkers/{id}/api-keys`, and a Web control for the owner and key.
