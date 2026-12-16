# Chat runtime pilot

A Coworker answers @mentions in one internal Room from its owner's computer: `sokosumi runtime serve` polls Core, runs each turn once through a local ACP agent (pinned `@agentclientprotocol/codex-acp@2.16.0`, or Claude Code through `@agentclientprotocol/claude-agent-acp@0.118.1`) and posts the answer. No Sokosumi credits are charged and the agent takes no product actions.

## Status

[VERIFIED: local stack, 2026-12-16] Codex answered through `runtime serve` ("17 times 3 is 51."). A runtime killed mid-turn showed `runtime_interrupted`. A mention with no runtime polling failed at once with `runtime_offline`. Retry of the started turn returned 409.

[VERIFIED: macOS 27.3, codex-acp 2.16.0, 2026-12-16] Inside the sandbox, with only `chatgpt.com` allowed, Codex answered "17 times 3 is 51." It could not read a file outside `--cwd`, run `curl`, or write a file, and said so. `chat-runtime.test.ts` repeats this with the fixture agent on every macOS run: outside read, write, `/bin/sh` and a direct socket get `EPERM`, and the proxy tunnels only to the named host.

[VERIFIED: local stack, 2026-12-16] `coworkers setup --yes` as a fixture user with no Vendor created the Vendor, the Coworker, GRANTED access, a private channel and the key, and reported the switch off; with `COWORKER_CHAT_RUNTIME_ENABLED=true` it reported Ready, and a re-run wrote nothing. The agent folder and login were stand-ins, and the key went to a file-backed vault: a headless agent shell cannot write the macOS keychain, and there setup stops at step 5 before asking Core for a key.

[VERIFIED: macOS 27.3, claude-agent-acp 0.118.1, 2026-12-16, real sandbox profile, fake model endpoint] With no real Anthropic credential available, a fake Messages API answered with five tool calls (Bash with `curl`, Write into `--cwd`, Read of a file outside `--cwd`, Read of the owner's `~/.claude/settings.json`, WebFetch). With the session options `runtime serve` sends, every request carried `tools: []` and Claude Code refused all five as "No such tool available". With the tools forced on (`bypassPermissions` in the agent home), the sandbox refused them: no shell, `EPERM` on the write and on the owner's file, the outside read refused, and the proxy refused WebFetch. Against the real `api.anthropic.com` a fake key got "Invalid API key", so the proxy path works. After review, with an agent home holding `bypassPermissions`, a `UserPromptSubmit` hook, a `.claude.json` MCP server and a `CLAUDE.md`, started through a plain `--acp` command and installed with `--ignore-scripts`: the session started in `default` mode with only `default`, `acceptEdits` and `plan` offered, every request carried `tools: []`, no request carried the `CLAUDE.md` text, and neither the hook nor the MCP server ran. On a real PTY the hidden prompt echoed nothing of a pasted key.

[OPEN] No real Claude Code turn has run: it needs the owner's dedicated credential.

[OPEN] Pilot Workspace, owner and participants are not named. `COWORKER_CHAT_RUNTIME_ENABLED` is off in every deployment. No production data was written.

## How a turn runs

1. The owner @mentions the Coworker. If no chat runtime key for that Room and Network polled within 20 s, the mention fails at once as **offline**. If the flag is off, it also fails as offline. If someone else asked, it fails as **owner only**.
2. If a runtime is online, the mention is queued for 60 s and the Room shows the Coworker thinking.
3. The runtime claims it (30 s lease, fenced, one live claim per Coworker) and opens the ACP session. Then it calls `start`, which is the one-time grant: the first `start` marks the turn started and returns the prompt, and every later `start` gets 409. A lost `start` answer is never retried, so a turn never runs twice.
4. `finish` writes the answer into the reply, or the error into a failed card (**runtime_failed**, no Retry: the agent may have run). Repeating the same finish under the same claim is acknowledged once. When a queued turn is not started in 60 s, it fails as offline. When a started turn stops renewing or passes the 240 s turn bound, it fails as **interrupted**. A renewal never extends the lease past that bound. Retry refuses a started turn.

The prompt starts with a notice that the answer is posted to a shared channel. Other people's Room messages follow inside `<room-context>` as data, and attached skills are left out. These are hints to the model; the sandbox is the boundary.

## The sandbox

`runtime serve` starts the agent only inside a macOS Seatbelt profile (`src/coworker/agent-sandbox.ts`). On any other system it refuses before it reads the key. The profile holds the agent and every process it starts:

- Reads: system libraries, Node and the libraries it loads, the agent's `node_modules` directory, `--cwd` and `--agent-home`. Not `/Library`, keychain files or anything else in your home folder.
- Writes: only a fresh per-turn home (`HOME` and `TMPDIR`) that mirrors `--agent-home` through links. `--agent-home` and `--cwd` stay read-only, so nothing one turn writes (config, `AGENTS.md`, tokens) reaches the next. A refreshed ChatGPT login token lasts only for its turn; use an API key, or log in again when the saved token expires.
- Runs: only Node and executables inside the agent's `node_modules`. `/bin/sh`, `/usr/bin/env`, `curl` and other tools are denied, so Codex cannot run shell commands. Codex reads files through its shell, so it cannot read `--cwd` either.
- Network: none, except a CONNECT proxy in the CLI that tunnels to each `--allow-inference-host` (port 443 unless given). The proxy resolves the host itself and refuses private and loopback addresses. Codex with a ChatGPT login needs `chatgpt.com`; with an API key, `api.openai.com`.
- Environment: `PATH`, `HOME`, `TMPDIR` (also as `CLAUDE_CODE_TMPDIR`), the proxy variables and each `--agent-env` name. Never `SOKOSUMI_*`.
- Credentials: the agent must read its own model credentials to call the model; Seatbelt cannot hide them from it. Answers are redacted before they reach the Room: the runtime key, `--agent-env` values, string values in `--agent-home` JSON files, and bare provider keys, Sokosumi keys, JWTs and private keys.

`--cwd`, `--agent-home` and the install directory must not be `/`, a system or temporary folder, or contain your home folder, and `--agent-home` must not overlap the others. The client also offers no file system, terminal or MCP capability and rejects every `session/request_permission`. Codex's only reject option ends the turn, so a request for a command can end that turn with "The agent asked to run a command or change files".

## Setup in one command

`sokosumi coworkers setup` runs steps 3 to 6 of the demo below and resumes where it stopped:

```text
[1/7] Vendor ........... Created ana agents [vendor-1] ✓
[2/7] Coworker ......... Created Ana Codex [cw-1], runtime owner: you ✓
[3/7] Workspace access . GRANTED in Acme ✓
[4/7] Channel .......... Created #ana-codex with Ana Codex ✓
[5/7] Runtime key ...... Created a key valid until 2027-01-15 and stored it in the OS vault ✓
[6/7] Local agent ...... ~/.sokosumi/agents/codex-acp, home ~/.sokosumi/agents/codex-home, folder ~/.sokosumi/agents/workdir, api.openai.com ✓
[7/7] Check ............ Chat runtimes are switched off on this server (COWORKER_CHAT_RUNTIME_ENABLED). Ask Sokosumi to turn them on; nothing else is left.

Start it now:  sokosumi runtime serve --coworker-id cw-1
Then post in #ana-codex:  @coworker:ana-codex hello
```

- State comes from Core on every run: a step already true is shown as done and skipped. `--check` only reads and names the next step.
- Every question has a flag (`sokosumi help coworkers setup`). Without a terminal and without the flag it stops and names the flag; `--yes` takes every default. A PENDING Workspace approval stops at step 3 until an owner or admin approves.
- The channel key goes from Core straight into the OS vault with its Room and expiry. It is never printed, not even with `--json`. A new key revokes the old one in Core and strands a running `runtime serve`, so setup replaces a valid key only with `--renew-key`; it flags one with under 7 days left and replaces an expired one. A vault it cannot read or write stops it before Core is asked for a key, and so does a computer with no vault: `runtime serve` runs on macOS, whose Keychain is that vault.
- You run the Codex login yourself; setup prints the command and waits (or, without a terminal, stops). For an API key: `printenv OPENAI_API_KEY | CODEX_HOME=… codex login --with-api-key` (Codex refuses a key typed at a terminal); for ChatGPT: `CODEX_HOME=… codex login`. Setup launches nothing from the agent folder outside the sandbox, never handles the model key, and checks only that the login file exists.
- The choices file must be your own regular file, mode 0600, in folders only you can write, for this origin, Network and Coworker; otherwise setup and `runtime serve` refuse it. It is written to a new file and renamed into place, so a link is replaced, never followed.
- Ready means Core answered with the stored key, the computer is a Mac, and the folders pass the sandbox's rules (`--cwd`, `--agent-home` and the install do not overlap). Setup needs a Core URL without a path or credentials (and never prints the URL), and takes no `--organization-id` or `--personal`: `--workspace-id` names the Workspace, and every question up to the channel is answered before access is requested.
- Local choices (Room, agent folder, agent home, working folder, inference host) go to `~/.sokosumi/chat-runtime/<hex(origin:network:coworker)>.json`, mode 0600, no secrets. `runtime serve --coworker-id ID` takes every flag left out from there.
- The step 7 check reads `GET /coworkers/me/chat-runtime` with the stored key. While `COWORKER_CHAT_RUNTIME_ENABLED` is off it reports that and exits 0.

## Local demo (isolated)

Needs macOS, Node 26, PostgreSQL and a worktree with `pnpm install`.

1. Build a database from the baselines and seed the auth fixtures, as `local-stack up` does (`.agents/skills/verify-sokosumi/bin/local-stack`).
2. Start Core with `COWORKER_CHAT_RUNTIME_ENABLED=true`.
3. As the owner (no platform admin needed), create a Vendor and a chat Coworker, give it Workspace access, then add it to an internal channel you are in:

   ```bash
   sokosumi vendors create --name NAME --slug SLUG
   sokosumi coworkers provision --vendor-id VENDOR --name NAME --capability chat
   sokosumi coworkers connect COWORKER --vendor-id VENDOR --workspace-id ORGANIZATION
   sokosumi chats add-members ROOM --input-json '{"coworkerIds":["COWORKER"]}'
   ```

   Against the local stack add `--api-url http://localhost:PORT` to each command. Core makes the caller its runtime owner and keeps it chat only with no provider URL; at most 3 active and 10 in total, archived included, per Vendor. A platform admin may name another owner (`--chat-runtime-owner EMAIL`) or set it later with `coworkers update ID --chat-runtime-owner USER_ID|none`. Only a platform admin changes the owner. Deleting the owner's account archives the Coworker and revokes its keys. Changing the owner revokes every chat runtime key.
4. Mint the Room's key and store it without printing it. A new key revokes the previous key for that Room and Network. It lasts 30 days unless `--key-days N` (at most 365 from creation) says longer. Only the runtime owner renews it, and only before it expires:

   ```bash
   sokosumi coworkers api-key COWORKER --chat-room-id ROOM --json \
     | sokosumi runtime key-import --chat --coworker-id COWORKER --api-key-stdin
   ```

   On a Coworker with a runtime owner, only a platform admin can create any other kind of key.
5. Install the agent in its own directory: `npm install @agentclientprotocol/codex-acp@2.16.0`.
6. Give the agent its own home with dedicated credentials, not your `~/.codex`: `CODEX_HOME="$AGENT_HOME/.codex" codex login --with-api-key < openai-key.txt`.
7. Run:

   ```bash
   NO_BROWSER=1 sokosumi runtime serve \
     --coworker-id ID --api-key-stdin --api-url http://localhost:PORT \
     --acp "$DIR/node_modules/.bin/codex-acp" --cwd "$WORKDIR" \
     --agent-home "$AGENT_HOME" --allow-inference-host api.openai.com \
     --agent-env NO_BROWSER < key.txt
   ```

8. Post `@coworker:SLUG question` as the owner. Stop `serve` and post again to see offline. Kill it during a long answer to see interrupted.

### Claude Code

`coworkers setup` asks which agent answers: Codex (the default) or Claude Code. Without a terminal, `--agent claude-code` picks it. A choices file without an agent, as CLI 2.3.0 wrote it, stays Codex. Switching agents uses the new agent's own folders, and the old choices stay on disk until the new agent is ready, so a stopped switch leaves the old agent serving.

- Setup installs the pinned adapter with `npm install --ignore-scripts` (Codex too: an install script would run outside the sandbox) and checks the installed package's name and version and that its `.bin` launcher runs that package's own entry; for Claude Code, setup applies serve's layout check before Ready. A folder holding anything else is refused. The package bundles the Claude Code executable in its `node_modules`, so the sandbox's rule "run only the agent's own executables" holds without change.
- The model credential is a dedicated one the owner creates for this Coworker, never their personal Claude login: an Anthropic Console API key (`sk-ant-api…`, best in its own Console Workspace with a spend limit) or a long-lived token from `claude setup-token` (`sk-ant-oat…`). Setup reads it in raw mode at a terminal (nothing is echoed; a bracketed paste's escape codes are dropped) or from `--model-key-stdin`: `printenv ANTHROPIC_API_KEY | sokosumi coworkers setup --agent claude-code --model-key-stdin`. It writes it as the only content of `~/.sokosumi/agents/claude-home-<coworker id>/model-credential.json`: a new 0600 file renamed into place in a private home, never through a link. Each Coworker has its own home: setup compares homes as the file system resolves them (a trailing slash or `..` is the same folder) and refuses one another Coworker's choices use, and the credential names its Coworker, so serve refuses a home set up for another. A switch is saved only after the final Check, so a stop or a failed check leaves the old agent serving. The agent can read the credential: it reaches the agent as `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`. Answers are redacted against it.

The rules are bound to the install, not to saved choices or flags, and fail closed. An agent carries Claude Code when its install tree holds a Claude package anywhere (scoped, nested under another package, or in pnpm's `.pnpm` store), or when Node resolves the Claude Agent SDK or Claude Code from the real agent file. Then `runtime serve` (also with a hand-written `--acp`):

- runs only `@agentclientprotocol/claude-agent-acp@0.118.1` in npm's flat layout, as setup installs it: the adapter in its own directory (no link), its `dist/index.js` as the agent file, no arguments (so no `--cli`), and the SDK Node resolves from it at the top of the same tree in the version the adapter pins. Nested npm, pnpm, the bundled `claude` binary and any other adapter or version are refused;
- refuses `--cwd`, `--agent-env` and any host but `api.anthropic.com`;
- reads the credential only if it was saved for this Coworker (origin, Network and Coworker ID are in the file), opening it without following links and checking the opened file;
- gives each turn a generated home holding only a settings file that turns hooks, auto mode and bypass mode off, and an empty read-only working folder. The agent home itself is not mirrored, so its settings, `CLAUDE.md`, `.claude.json` MCP servers and plugins never reach the session;
- opens the session with `_meta.claudeCode.options`: no built-in tool (no shell, file, web or subagent tool), settings from the generated home only, `strictMcpConfig`, no bypass, hooks and auto mode off.

The adapter otherwise starts in "auto" mode, which approves tool calls itself without asking the client, and reads `--cwd/.claude/settings.json` for its starting mode even with `settingSources: ["user"]`. The sandbox still holds the process if these options were ever ignored. Claude Code reads the keychain through `/usr/bin/security`, which the sandbox does not let it run.

`runtime key-import --chat` stores the key in the OS vault per origin, Network and Coworker. A headless session without keychain access cannot store it, so use `--api-key-stdin` there.

## Lessons

- ACP permission answers do not confine a harness: codex-acp runs its own tools, and its home's `config.toml` can grant full access. Only the OS sandbox holds it.
- Codex verifies TLS through Security.framework, so the profile allows the `com.apple.SecurityServer` Mach service. Without it Codex reports "can't reach chatgpt.com" even though the proxy tunnels.
- codex-acp ends the whole turn with `stopReason: cancelled` when a permission is rejected. Its reject option means "No, and tell Codex what to do differently". The client reports a denied action, not a generic failure.
- Recognizing an agent by a fixed path fails open: npm nests and pnpm links packages elsewhere. Scan the whole install tree and resolve as Node does from the real file, and refuse every layout that is not the exact pinned one.
- claude-agent-acp starts sessions in "auto" mode, where Claude Code approves its own tool calls and never sends `session/request_permission`. Rejecting permission requests does not stop it; `tools: []` in the session options does.
- Claude Code ignores `TMPDIR` and creates `/tmp/claude-UID` unless `CLAUDE_CODE_TMPDIR` names a private folder. In the sandbox the `/tmp` one fails with `temp_dir_unusable`.
- Core error bodies are JSON. The CLI reads a non-JSON body as a transport error and retries. A test fixture that answers 403 with plain text makes `serve` loop instead of stopping.
- Task `runtime *` commands never read the environment. Chat commands read `SOKOSUMI_NETWORK`, so `runCli` passes `env` only to `serve` and `key-import --chat`.

- The agent API key lookup in `middleware/auth` is in the recorded Network parity baselines. Adding a selected column changes their SQL, so re-record them (`apps/core/src/test/recorded-parity-baselines.md`). Here that meant `task-credits-spend` and `task-x402-payment-spend`, plus `task-payment-catalog`, which the recorder rewrote.

## Not in this pilot

Linux and Windows hosts, a once-only owner approval of a shell command, streaming partial answers, other ACP agents, retargeting Task runtimes off the frozen Preprod host, listing a key's Room in `GET /coworkers/{id}/api-keys`, and a Web control for the owner and key.
