import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  type CoreHttpClient,
  createApiError,
} from "../../src/api/http-client.js";
import {
  type CoworkerSetupContext,
  readHiddenLine,
  runCoworkersSetup,
} from "../../src/cli/commands/coworkers-setup.js";
import { runRuntimeCommand } from "../../src/cli/commands/runtime.js";
import { classifyError } from "../../src/cli/errors.js";
import { runCli } from "../../src/cli/index.js";
import {
  type ConfineAgentOptions,
  checkInstallPrefix,
} from "../../src/coworker/agent-sandbox.js";
import {
  readChatRuntimeChoices,
  writeChatRuntimeChoices,
} from "../../src/coworker/runtime-choices.js";
import type { ChatRuntimeCredential } from "../../src/coworker/runtime-credentials.js";

const USER = "user-ana";
const ORG = { id: "org-acme", name: "Acme", slug: "acme", role: "owner" };
const KEY = "coworker_setup_secret_token_0123456789";
const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

interface CoreState {
  vendors: { id: string; name: string; role: string }[];
  coworkers: Record<string, unknown>[];
  access: string | undefined;
  rooms: Record<string, unknown>[];
  keys: number;
  enabled: boolean;
  pageSize?: number;
}

/** A scripted Core holding the state setup reads and writes. */
function fakeCore(state: CoreState) {
  const writes: string[] = [];
  const reads: string[] = [];
  const coworkerRow = (row: Record<string, unknown>) => ({
    ...row,
    vendor: { id: row.vendorId, name: "Ana agents", role: "admin" },
    capabilities: ["chat"],
  });
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      reads.push(path);
      if (path === "/v1/users/me")
        return {
          data: { id: USER, email: "ana@example.com", role: "user" },
        } as T;
      if (path === "/v1/users/me/organizations") return { data: [ORG] } as T;
      if (path === "/v1/vendors/me") return { data: state.vendors } as T;
      if (path === "/v1/coworkers?scope=owned&capability=chat")
        return { data: state.coworkers.map(coworkerRow) } as T;
      const one = path.match(/^\/v1\/coworkers\/([^/?]+)\?scope=owned$/u);
      if (one) {
        const row = state.coworkers.find((item) => item.id === one[1]);
        if (!row) throw createApiError(404, { message: "Not found" });
        return { data: coworkerRow(row) } as T;
      }
      if (path.endsWith("/workspace-access"))
        return {
          data: state.access
            ? [
                {
                  workspaceKind: "organization",
                  workspaceDisplayDetail: ORG.slug,
                  status: state.access,
                },
              ]
            : [],
        } as T;
      if (path.startsWith("/v1/chats/rooms?kind=channel&limit=100")) {
        // Pages of `pageSize`, newest first, like Core's cursor list.
        const size = state.pageSize ?? 100;
        const start = Number(
          new URLSearchParams(path.split("?")[1]).get("cursor") ?? 0,
        );
        const page = state.rooms.slice(start, start + size);
        const next =
          start + size < state.rooms.length ? String(start + size) : null;
        // Core's `ok(c, data, pagination)` nests it under meta.
        return { data: page, meta: { pagination: { nextCursor: next } } } as T;
      }
      const room = path.match(/^\/v1\/chats\/rooms\/([^/?]+)$/u);
      if (room) {
        const found = state.rooms.find((item) => item.id === room[1]);
        if (!found) throw createApiError(404, { message: "Room not found" });
        return { data: found } as T;
      }
      throw new Error(`Unexpected GET ${path}`);
    },
    post: async <T>(path: string, body?: unknown) => {
      writes.push(`POST ${path}`);
      const payload = body as Record<string, unknown>;
      if (path === "/v1/vendors") {
        const vendor = { id: "vendor-1", name: payload.name, role: "admin" };
        state.vendors.push(vendor as CoreState["vendors"][number]);
        return { data: vendor } as T;
      }
      if (path === "/v1/coworkers") {
        assert.deepEqual(payload.capabilities, ["chat"]);
        assert.equal(payload.chatRuntimeOwnerUserId, USER);
        const row = {
          id: "cw-1",
          slug: "ana-codex",
          name: payload.name,
          vendorId: payload.vendorId,
          chatRuntimeOwnerUserId: USER,
        };
        state.coworkers.push(row);
        return { data: coworkerRow(row) } as T;
      }
      if (path.endsWith("/workspace-access")) {
        state.access ??= "GRANTED";
        return {
          data: {
            id: "access-1",
            coworkerId: "cw-1",
            workspaceId: "ws-1",
            status: state.access,
          },
        } as T;
      }
      if (path === "/v1/chats/rooms") {
        const room = {
          id: "room-1",
          slug: payload.slug,
          name: payload.name,
          organizationId: ORG.id,
          discoverability: payload.discoverability,
          myAccess: "member",
          coworkerMembers: (payload.coworkerIds as string[]).map((id) => ({
            id,
          })),
        };
        state.rooms.push(room);
        return { data: room } as T;
      }
      if (path.endsWith("/members")) {
        const room = state.rooms.find((item) => path.includes(String(item.id)));
        room!.coworkerMembers = [{ id: "cw-1" }];
        return { data: room } as T;
      }
      if (path === "/v1/coworkers/cw-1/api-keys") {
        assert.equal(payload.chatRoomId, "room-1");
        state.keys += 1;
        return {
          data: {
            id: `key-${state.keys}`,
            token: KEY,
            name: payload.name,
            expiresAt: payload.expiresAt,
            chatRoomId: payload.chatRoomId,
          },
        } as T;
      }
      throw new Error(`Unexpected POST ${path}`);
    },
    patch: async () => {
      throw new Error("Unexpected PATCH");
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
  };
  const expired = new Set<string>();
  const fetchImpl: typeof fetch = async (input, init) => {
    // Like the real API: a key past its expiry is a 401.
    const sent = [...new Headers(init?.headers).values()].join(" ");
    if ([...expired].some((key) => sent.includes(key)))
      return Response.json({ message: "API key expired" }, { status: 401 });
    assert.equal(
      new URL(String(input)).pathname,
      "/v1/coworkers/me/chat-runtime",
    );
    return state.enabled
      ? Response.json({
          data: { coworker: { id: "cw-1" }, room: { id: "room-1" } },
        })
      : Response.json(
          {
            kind: "chat_runtime_unavailable",
            message: "Chat runtimes are not enabled",
          },
          { status: 403 },
        );
  };
  return { client, fetchImpl, reads, writes, expired };
}

function fresh(): CoreState {
  return {
    vendors: [],
    coworkers: [],
    access: undefined,
    rooms: [],
    keys: 0,
    enabled: false,
  };
}

/** An owner whose Coworker has access and a channel: the state after steps 1 to 4. */
function readyState(): CoreState {
  return {
    ...fresh(),
    vendors: [{ id: "vendor-1", name: "Ana agents", role: "admin" }],
    coworkers: [
      {
        id: "cw-1",
        slug: "ana-codex",
        name: "Ana Codex",
        vendorId: "vendor-1",
        chatRuntimeOwnerUserId: USER,
      },
    ],
    access: "GRANTED",
    rooms: [
      {
        id: "room-1",
        slug: "ana-codex",
        organizationId: ORG.id,
        discoverability: "private",
        myAccess: "member",
        coworkerMembers: [{ id: "cw-1" }],
      },
    ],
  };
}

/** Codex's login as far as setup sees it: a key from a pipe makes the login file. */
const FAKE_CODEX = `#!/bin/sh
[ "$1" = login ] || exit 2
if [ "$2" = --with-api-key ]; then
  [ -t 0 ] && exit 1
  IFS= read -r key
  [ -n "$key" ] || exit 1
fi
echo '{}' > "$CODEX_HOME/auth.json"
`;

/** What `npm install --prefix DIR SPEC` leaves for setup to check. */
function fakeInstall(prefix: string, spec: string) {
  const at = spec.lastIndexOf("@");
  const [name, version] = [spec.slice(0, at), spec.slice(at + 1)];
  const modules = join(prefix, "node_modules");
  const binName = name.split("/")[1];
  const sdk = "@anthropic-ai/claude-agent-sdk";
  mkdirSync(join(modules, name, "dist"), { recursive: true });
  writeFileSync(
    join(modules, name, "package.json"),
    JSON.stringify({
      name,
      version,
      bin: { [binName]: "dist/index.js" },
      dependencies: { [sdk]: "0.3.347" },
    }),
  );
  writeFileSync(join(modules, name, "dist", "index.js"), "");
  if (binName === "claude-agent-acp") {
    mkdirSync(join(modules, sdk), { recursive: true });
    writeFileSync(
      join(modules, sdk, "package.json"),
      JSON.stringify({ name: sdk, version: "0.3.347" }),
    );
  }
  mkdirSync(join(modules, ".bin"), { recursive: true });
  rmSync(join(modules, ".bin", binName), { force: true });
  symlinkSync(`../${name}/dist/index.js`, join(modules, ".bin", binName));
  writeFileSync(join(modules, ".bin", "codex"), FAKE_CODEX, { mode: 0o755 });
}

/** A temp home, an in-memory vault, scripted answers and programs. */
type Answer = string | ((question: string) => string);

/** What the person does at the login prompt: runs the printed command in their own shell. */
const runPrintedLogin = (question: string) => {
  const command = question.split("\n")[1].trim();
  const done = spawnSync("/bin/sh", ["-c", command], {
    env: { ...process.env, OPENAI_API_KEY: "sk-the-persons-key" },
  });
  assert.equal(done.status, 0, String(done.stderr));
  return "";
};

const CLAUDE_KEY = "sk-ant-api03-dedicated-coworker-key-0123456789";

function local(
  answers: Answer[] = [],
  interactive = answers.length > 0,
  stdin = "",
) {
  const homeDir = mkdtempSync(join(tmpdir(), "coworkers-setup-"));
  const vault: { value: ChatRuntimeCredential | null } = { value: null };
  const ran: string[] = [];
  const asked: string[] = [];
  const context: CoworkerSetupContext = {
    interactive,
    ask: async (question) => {
      asked.push(question);
      const answer = answers.shift();
      if (answer === undefined)
        throw new Error(`Unexpected question: ${question}`);
      return typeof answer === "function" ? answer(question) : answer;
    },
    askSecret: async (question) => {
      asked.push(`(hidden) ${question}`);
      const answer = answers.shift();
      if (typeof answer !== "string")
        throw new Error(`Unexpected secret question: ${question}`);
      return answer;
    },
    readStdin: async () => stdin,
    homeDir,
    run: (command, args, env) => {
      ran.push([command, ...args].join(" "));
      if (command === "npm") {
        fakeInstall(args[args.indexOf("--prefix") + 1], args.at(-1) as string);
        return 0;
      }
      // Setup launches nothing but npm: the person runs the Codex login.
      return 1;
    },
    chatCredentialStore: () => ({
      read: () => vault.value,
      write: (value) => {
        vault.value = value;
      },
      clear: () => {
        vault.value = null;
      },
    }),
    now: () => NOW,
    platform: "darwin",
  };
  return { context, homeDir, vault, ran, asked };
}

async function setup(
  core: ReturnType<typeof fakeCore>,
  context: CoworkerSetupContext,
  options: Record<string, string | boolean> = {},
  json = false,
) {
  let stdout = "";
  let error: unknown;
  try {
    await runCoworkersSetup({
      client: core.client,
      clientFor: () => core.client,
      stdout: {
        write(chunk: string | Uint8Array) {
          stdout += String(chunk);
          return true;
        },
      },
      json,
      target: "mainnet",
      apiUrl: "https://api.sokosumi.com",
      options: { ...options, json },
      context: { ...context, fetchImpl: core.fetchImpl },
    });
  } catch (caught) {
    error = caught;
  }
  return { stdout, error };
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

test("a first interactive run goes from no Vendor to a stored key and an installed agent, and reports the switch off", async () => {
  const state = fresh();
  const core = fakeCore(state);
  const run = local([
    "", // Vendor name: default
    "Ana Codex",
    "1", // the only choice: create a channel
    "", // agent: Codex, the default
    "", // agent folder
    "y", // install
    "", // agent home
    "", // working folder
    "1", // OpenAI API key
    runPrintedLogin, // the person signs Codex in themselves
  ]);
  const { stdout, error } = await setup(core, run.context);
  assert.equal(error, undefined);
  assert.deepEqual(core.writes, [
    "POST /v1/vendors",
    "POST /v1/coworkers",
    "POST /v1/coworkers/cw-1/workspace-access",
    "POST /v1/chats/rooms",
    "POST /v1/coworkers/cw-1/api-keys",
  ]);
  assert.match(stdout, /\[1\/7\] Vendor .* Created ana agents \[vendor-1\] ✓/u);
  assert.match(stdout, /Created #ana-codex with Ana Codex ✓/u);
  assert.match(
    stdout,
    /switched off on this server \(COWORKER_CHAT_RUNTIME_ENABLED\)/u,
  );
  assert.match(
    stdout,
    /Start it now: {2}sokosumi runtime serve --coworker-id cw-1\n/u,
  );
  assert.match(
    stdout,
    /Then post in #ana-codex: {2}@coworker:ana-codex hello/u,
  );
  assert.deepEqual(run.ran, [
    `npm install --ignore-scripts --prefix ${run.homeDir}/.sokosumi/agents/codex-acp --no-fund --no-audit @agentclientprotocol/codex-acp@2.16.0`,
  ]);
  assert.ok(
    existsSync(
      join(
        run.homeDir,
        ".sokosumi",
        "agents",
        "codex-home",
        ".codex",
        "auth.json",
      ),
    ),
  );
  // The key went from Core into the vault only, with its Room and expiry.
  assert.deepEqual(run.vault.value, {
    apiKey: KEY,
    roomId: "room-1",
    expiresAt: new Date(NOW + 30 * DAY).toISOString(),
  });
  assert.doesNotMatch(stdout, new RegExp(KEY, "u"));
  const files = filesUnder(join(run.homeDir, ".sokosumi", "chat-runtime"));
  assert.equal(files.length, 1);
  const choices = readFileSync(files[0], "utf8");
  assert.doesNotMatch(choices, new RegExp(KEY, "u"));
  assert.equal(statSync(files[0]).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(choices), {
    origin: "https://api.sokosumi.com",
    network: "mainnet",
    coworkerId: "cw-1",
    roomId: "room-1",
    organizationId: ORG.id,
    agent: "codex",
    agentDir: `${run.homeDir}/.sokosumi/agents/codex-acp`,
    agentHome: `${run.homeDir}/.sokosumi/agents/codex-home`,
    cwd: `${run.homeDir}/.sokosumi/agents/workdir`,
    inferenceHost: "api.openai.com",
  });

  // A re-run without a terminal or flags skips every done step and writes nothing.
  state.enabled = true;
  core.writes.length = 0;
  run.context.interactive = false;
  const again = await setup(core, run.context, {}, true);
  assert.equal(again.error, undefined);
  assert.deepEqual(core.writes, []);
  const result = JSON.parse(again.stdout);
  assert.equal(result.ready, true);
  assert.deepEqual(
    result.steps.map((step: { status: string }) => step.status),
    ["done", "done", "done", "done", "done", "done", "done"],
  );
  assert.equal(result.next.serve, "sokosumi runtime serve --coworker-id cw-1");
  assert.doesNotMatch(again.stdout, new RegExp(KEY, "u"));

  // runtime serve takes every left-out flag from those choices.
  let confined: ConfineAgentOptions | undefined;
  await assert.rejects(
    runRuntimeCommand({
      positionals: ["runtime", "serve"],
      options: { "coworker-id": "cw-1" },
      stdout: { write: () => true },
      dependencies: {
        env: {},
        homeDir: run.homeDir,
        confine: async (options) => {
          confined = options;
          throw new Error("confined");
        },
      },
    }),
    /confined/u,
  );
  assert.deepEqual(confined?.command, [
    `${run.homeDir}/.sokosumi/agents/codex-acp/node_modules/.bin/codex-acp`,
  ]);
  assert.equal(confined?.cwd, `${run.homeDir}/.sokosumi/agents/workdir`);
  assert.equal(confined?.home, `${run.homeDir}/.sokosumi/agents/codex-home`);
  assert.deepEqual(confined?.inferenceHosts, ["api.openai.com"]);
});

test("without a terminal or flags, setup stops at the first answer it needs and names the flag", async () => {
  const core = fakeCore(fresh());
  const run = local();
  const { error } = await setup(core, run.context);
  assert.match(
    String(error),
    /Stopped at step 1 of 7 \(Vendor\): Vendor name: add --vendor-name \(or --yes for ana agents\)\./u,
  );
  assert.equal(classifyError(error).exitCode, 2);
  assert.deepEqual(core.writes, []);
});

test("--yes takes every default; a pending Workspace approval stops before the channel", async () => {
  const state = { ...fresh(), access: "PENDING" };
  const core = fakeCore(state);
  const run = local();
  const { stdout, error } = await setup(core, run.context, { yes: true });
  assert.match(
    String(error),
    /Stopped at step 3 of 7 \(Workspace access\): Access in Acme is PENDING/u,
  );
  assert.equal(classifyError(error).code, "PERMISSION_DENIED");
  assert.deepEqual(core.writes, ["POST /v1/vendors", "POST /v1/coworkers"]);
  assert.match(stdout, /Created ana Codex \[cw-1\], runtime owner: you ✓/u);
  assert.equal(run.vault.value, null);
});

test("--yes on a host without a terminal stops at the Codex login with the exact command", async () => {
  const core = fakeCore(fresh());
  const run = local();
  const { error } = await setup(core, run.context, { yes: true });
  assert.match(
    String(error),
    /Stopped at step 6 of 7 \(Local agent\): Sign Codex in inside the agent home, then run setup again: printenv OPENAI_API_KEY \| CODEX_HOME='.*\/codex-home\/\.codex' '.*\/node_modules\/\.bin\/codex' login --with-api-key \(with OPENAI_API_KEY set in that shell\)/u,
  );
  assert.equal(run.vault.value?.apiKey, KEY);
  assert.doesNotMatch(String(error), new RegExp(KEY, "u"));
});

test("--check reads only and reports the first step to do", async () => {
  const core = fakeCore(fresh());
  const run = local();
  const { stdout, error } = await setup(
    core,
    run.context,
    { check: true },
    true,
  );
  assert.equal(error, undefined);
  assert.deepEqual(core.writes, []);
  const result = JSON.parse(stdout);
  assert.equal(result.stoppedAt, "Vendor");
  assert.deepEqual(result.steps[0], {
    step: "Vendor",
    status: "todo",
    detail: "You administer no Vendor. Setup creates one.",
  });
  assert.equal(existsSync(join(run.homeDir, ".sokosumi")), false);
});

test("a valid stored key is never replaced unless --renew-key asks; an expired one is", async () => {
  const state = readyState();
  const core = fakeCore(state);
  const run = local();
  run.vault.value = {
    apiKey: "coworker_old_key_0123456789",
    roomId: "room-1",
    expiresAt: new Date(NOW + 3 * DAY).toISOString(),
  };
  // Three days left: kept, with the way to renew. A runtime may hold it.
  const kept = await setup(core, run.context, { yes: true, "key-days": "90" });
  assert.match(String(kept.error), /Local agent/u);
  assert.match(kept.stdout, /expires 2026-12-19\. Renew with --renew-key/u);
  assert.deepEqual(core.writes, []);

  // An imported key with no known expiry is kept too.
  run.vault.value = { ...run.vault.value!, expiresAt: null };
  await setup(core, run.context, { yes: true });
  assert.deepEqual(core.writes, []);
  assert.equal(run.vault.value?.apiKey, "coworker_old_key_0123456789");

  // --renew-key replaces it.
  await setup(core, run.context, {
    yes: true,
    "renew-key": true,
    "key-days": "90",
  });
  assert.deepEqual(core.writes, ["POST /v1/coworkers/cw-1/api-keys"]);
  assert.equal(
    run.vault.value?.expiresAt,
    new Date(NOW + 90 * DAY).toISOString(),
  );

  // An expired key is replaced without asking: nothing can still use it.
  core.writes.length = 0;
  run.vault.value = {
    ...run.vault.value!,
    expiresAt: new Date(NOW - DAY).toISOString(),
  };
  await setup(core, run.context, { yes: true });
  assert.deepEqual(core.writes, ["POST /v1/coworkers/cw-1/api-keys"]);
});

test("a vault that cannot be read or written stops before Core revokes the stored key", async () => {
  const core = fakeCore(readyState());
  const run = local();
  run.vault.value = {
    apiKey: "coworker_old_key_0123456789",
    roomId: "room-1",
    expiresAt: new Date(NOW - DAY).toISOString(),
  };
  const locked = {
    ...run.context,
    chatCredentialStore: () => ({
      read: () => {
        throw new Error("locked");
      },
      write: () => {},
      clear: () => {},
    }),
  };
  const unreadable = await setup(core, locked, { yes: true });
  assert.match(String(unreadable.error), /OS vault could not be read/u);
  const readOnly = {
    ...run.context,
    chatCredentialStore: () => ({
      read: () => run.vault.value,
      write: () => {
        throw new Error("locked");
      },
      clear: () => {},
    }),
  };
  const unwritable = await setup(core, readOnly, { yes: true });
  assert.match(String(unwritable.error), /OS vault refused a write/u);
  assert.deepEqual(core.writes, []);
});

test("a Coworker another person's runtime answers is never set up", async () => {
  const state: CoreState = {
    ...fresh(),
    vendors: [{ id: "vendor-1", name: "Ana agents", role: "admin" }],
    coworkers: [
      {
        id: "cw-2",
        name: "Bo Codex",
        vendorId: "vendor-1",
        chatRuntimeOwnerUserId: "user-bo",
      },
    ],
  };
  const core = fakeCore(state);
  const { error } = await setup(core, local().context, {
    "coworker-id": "cw-2",
    yes: true,
  });
  assert.match(
    String(error),
    /Stopped at step 2 of 7 \(Coworker\): Bo Codex \[cw-2\] is answered by another person's runtime\. The runtime owner is set only when a Coworker is created/u,
  );
  assert.deepEqual(core.writes, []);
});

test("setup refuses the frozen Preprod host and a key longer than 365 days", async () => {
  const core = fakeCore(fresh());
  const { context } = local();
  for (const [input, message] of [
    [{ target: "preprod" as const }, /old Preprod host is frozen/u],
    [{ options: { "key-days": "400" } }, /at most 365 days/u],
  ] as const) {
    await assert.rejects(
      runCoworkersSetup({
        client: core.client,
        clientFor: () => core.client,
        stdout: { write: () => true },
        json: false,
        apiUrl: "https://api.sokosumi.com",
        context,
        ...input,
      }),
      message,
    );
  }
  assert.deepEqual(core.reads, []);
});

test("the choices file is written by rename, never through a link, and serve refuses one it cannot trust", async () => {
  const core = fakeCore(readyState());
  const run = local();
  run.vault.value = {
    apiKey: KEY,
    roomId: "room-1",
    expiresAt: new Date(NOW + 20 * DAY).toISOString(),
  };
  const folder = join(run.homeDir, ".sokosumi", "chat-runtime");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const victim = join(run.homeDir, "notes.txt");
  writeFileSync(victim, "keep me");
  const file = join(
    folder,
    `${Buffer.from("https://api.sokosumi.com:mainnet:cw-1").toString("hex")}.json`,
  );
  symlinkSync(victim, file);
  const refused = await setup(core, run.context, { yes: true });
  assert.match(String(refused.error), /are not safe to use/u);
  assert.equal(readFileSync(victim, "utf8"), "keep me");
  // The writer replaces a link in place of the file; it never writes through it.
  writeChatRuntimeChoices(
    {
      origin: "https://api.sokosumi.com",
      network: "mainnet",
      coworkerId: "cw-1",
    },
    { roomId: "room-1" },
    run.homeDir,
  );
  assert.equal(readFileSync(victim, "utf8"), "keep me");
  assert.equal(lstatSync(file).isSymbolicLink(), false);
  assert.equal(statSync(file).mode & 0o777, 0o600);

  const serve = (homeDir: string) =>
    runRuntimeCommand({
      positionals: ["runtime", "serve"],
      options: { "coworker-id": "cw-1" },
      stdout: { write: () => true },
      dependencies: {
        env: {},
        homeDir,
        confine: async () => {
          throw new Error("confined");
        },
      },
    });
  const saved = JSON.parse(readFileSync(file, "utf8"));
  for (const [change, mode] of [
    [{ agentDir: "relative/dir" }, 0o600],
    [{ inferenceHost: "evil.example" }, 0o600],
    [{ agent: "evil" }, 0o600],
    // Codex's hosts are not Claude Code's.
    [{ agent: "claude-code", inferenceHost: "api.openai.com" }, 0o600],
    [{ coworkerId: "cw-2" }, 0o600],
    [{}, 0o644],
  ] as const) {
    rmSync(file);
    writeFileSync(file, JSON.stringify({ ...saved, ...change }), { mode });
    chmodSync(file, mode);
    await assert.rejects(serve(run.homeDir), /are not safe to use/u);
  }
  rmSync(file);
  symlinkSync(victim, file);
  await assert.rejects(serve(run.homeDir), /are not safe to use/u);
});

test("setup refuses scope flags it would ignore and a Core URL with a path, before any request", async () => {
  const core = fakeCore(fresh());
  const { context } = local();
  for (const [input, message] of [
    [
      { options: { "organization-id": "org-b" } },
      /does not take --organization-id/u,
    ],
    [{ options: { personal: true } }, /does not take --personal/u],
    [
      { target: "custom" as const, apiUrl: "https://gateway.example/soko" },
      /without a path/u,
    ],
  ] as const) {
    await assert.rejects(
      runCoworkersSetup({
        client: core.client,
        clientFor: () => core.client,
        stdout: { write: () => true },
        json: false,
        apiUrl: "https://api.sokosumi.com",
        context,
        ...input,
      }),
      message,
    );
  }
  assert.deepEqual(core.reads, []);
});

test("without a terminal, a missing channel answer stops before Workspace access is requested", async () => {
  const state = { ...readyState(), access: undefined, rooms: [] };
  const core = fakeCore(state);
  const { error } = await setup(core, local().context);
  assert.match(
    String(error),
    /Stopped at step 4 of 7 \(Channel\): Choose the channel/u,
  );
  assert.deepEqual(core.writes, []);
});

test("the Coworker's channel and a named Room are found past the first page", async () => {
  const state = readyState();
  const joinedRoom = state.rooms[0];
  const others = Array.from({ length: 5 }, (_, index) => ({
    ...joinedRoom,
    id: `room-x${index}`,
    slug: `other-${index}`,
    coworkerMembers: [],
  }));
  state.rooms = [...others, joinedRoom];
  state.pageSize = 2;
  const core = fakeCore(state);
  const run = local();
  const found = await setup(core, run.context, { yes: true });
  assert.match(found.stdout, /#ana-codex, Ana Codex is in it/u);
  assert.deepEqual(
    core.writes.filter((write) => write.includes("rooms")),
    [],
  );

  const named = await setup(core, local().context, {
    yes: true,
    "chat-room-id": "room-x4",
  });
  assert.match(named.stdout, /Added Ana Codex to #other-4/u);
});

test("without an OS vault setup stops before minting and prints no key pipeline", async () => {
  const core = fakeCore(readyState());
  const run = local();
  const { stdout, error } = await setup(
    core,
    {
      ...run.context,
      chatCredentialStore: () => ({
        isSupported: false,
        read: () => null,
        write: () => {},
        clear: () => {},
      }),
    },
    { yes: true },
  );
  assert.match(
    String(error),
    /Stopped at step 5 of 7 \(Runtime key\): This computer has no OS vault/u,
  );
  assert.doesNotMatch(`${stdout}${String(error)}`, /api-key|--api-key-stdin/u);
  assert.deepEqual(core.writes, []);
});

test("a Core URL with a password is refused without printing it", async () => {
  const core = fakeCore(fresh());
  await assert.rejects(
    runCoworkersSetup({
      client: core.client,
      clientFor: () => core.client,
      stdout: { write: () => true },
      json: false,
      target: "custom",
      apiUrl: "https://ana:hunter2-secret@gateway.example/soko",
      context: local().context,
    }),
    (error: Error) =>
      /without a user name or password/u.test(error.message) &&
      !error.message.includes("hunter2-secret"),
  );
  assert.deepEqual(core.reads, []);
});

test("Ready needs a Mac and folders runtime serve accepts", async () => {
  const state = { ...readyState(), enabled: true };
  const core = fakeCore(state);
  const run = local();
  run.vault.value = {
    apiKey: KEY,
    roomId: "room-1",
    expiresAt: new Date(NOW + 20 * DAY).toISOString(),
  };
  fakeInstall(
    join(run.homeDir, "agent"),
    "@agentclientprotocol/codex-acp@2.16.0",
  );
  mkdirSync(join(run.homeDir, "home", ".codex"), { recursive: true });
  writeFileSync(join(run.homeDir, "home", ".codex", "auth.json"), "{}");
  const flags = {
    yes: true,
    "agent-dir": join(run.homeDir, "agent"),
    "agent-home": join(run.homeDir, "home"),
  };

  const overlap = await setup(core, run.context, {
    ...flags,
    cwd: join(run.homeDir, "home"),
  });
  assert.match(String(overlap.error), /--agent-home must not overlap --cwd/u);

  const linux = await setup(
    core,
    { ...run.context, platform: "linux" },
    { ...flags, cwd: join(run.homeDir, "work") },
    true,
  );
  const result = JSON.parse(linux.stdout);
  assert.equal(result.ready, false);
  assert.match(result.steps[6].detail, /runs only on macOS/u);
  assert.equal(result.next.serve, null);

  const mac = await setup(
    core,
    run.context,
    { ...flags, cwd: join(run.homeDir, "work") },
    true,
  );
  assert.equal(JSON.parse(mac.stdout).ready, true);
});

const claudeHome = (homeDir: string, coworker = "cw-1") =>
  join(homeDir, ".sokosumi", "agents", `claude-home-${coworker}`);

/** `runtime serve --coworker-id cw-1` with these choices, up to the sandbox. */
async function confinedBy(homeDir: string) {
  let confined: ConfineAgentOptions | undefined;
  await assert.rejects(
    runRuntimeCommand({
      positionals: ["runtime", "serve"],
      options: { "coworker-id": "cw-1" },
      stdout: { write: () => true },
      dependencies: {
        env: {},
        homeDir,
        confine: async (options) => {
          confined = options;
          throw new Error("confined");
        },
      },
    }),
    /confined/u,
  );
  return confined;
}

function storedKey(run: ReturnType<typeof local>) {
  run.vault.value = {
    apiKey: KEY,
    roomId: "room-1",
    expiresAt: new Date(NOW + 20 * DAY).toISOString(),
  };
}

test("an interactive run with Claude Code installs its adapter without scripts, saves the dedicated credential in its own home and says the agent can read it", async () => {
  const core = fakeCore(fresh());
  const run = local([
    "", // Vendor name: default
    "Ana Claude",
    "1", // create a channel
    "2", // agent: Claude Code
    "", // agent folder
    "y", // install
    "", // agent home; no working folder question
    CLAUDE_KEY, // pasted, hidden
  ]);
  const { stdout, error } = await setup(core, run.context);
  assert.equal(error, undefined);
  assert.deepEqual(run.ran, [
    `npm install --ignore-scripts --prefix ${run.homeDir}/.sokosumi/agents/claude-agent-acp --no-fund --no-audit @agentclientprotocol/claude-agent-acp@0.118.1`,
  ]);
  const hidden = run.asked.find((question) => question.startsWith("(hidden)"));
  assert.match(
    hidden ?? "",
    /not your personal Claude login.*console\.anthropic\.com.*claude setup-token/su,
  );
  const file = join(claudeHome(run.homeDir), "model-credential.json");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
    coworker: "https://api.sokosumi.com mainnet cw-1",
    ANTHROPIC_API_KEY: CLAUDE_KEY,
  });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.match(
    stdout,
    /Claude Code in ~\/\.sokosumi\/agents\/claude-agent-acp, home ~\/\.sokosumi\/agents\/claude-home-cw-1, api\.anthropic\.com; the agent can read its model credential in ~\/\.sokosumi\/agents\/claude-home-cw-1\/model-credential\.json ✓/u,
  );
  assert.doesNotMatch(stdout, new RegExp(CLAUDE_KEY, "u"));
  const [choicesFile] = filesUnder(
    join(run.homeDir, ".sokosumi", "chat-runtime"),
  );
  const choices = JSON.parse(readFileSync(choicesFile, "utf8"));
  assert.equal(choices.agent, "claude-code");
  assert.equal(choices.inferenceHost, "api.anthropic.com");
  assert.equal(choices.cwd, undefined);

  const confined = await confinedBy(run.homeDir);
  assert.deepEqual(confined?.command, [
    `${run.homeDir}/.sokosumi/agents/claude-agent-acp/node_modules/.bin/claude-agent-acp`,
  ]);
  assert.equal(confined?.home, claudeHome(run.homeDir));
  assert.equal(confined?.cwd, undefined);
  assert.deepEqual(confined?.inferenceHosts, ["api.anthropic.com"]);
  // The credential reaches the agent from its home inside the sandbox, never from serve's flags.
  assert.deepEqual(confined?.env, {});
});

test("without a terminal, Claude Code setup stops with how to create the credential, then takes it from stdin; a bad value or --cwd is refused", async () => {
  const core = fakeCore(readyState());
  const run = local();
  storedKey(run);
  const flags = { yes: true, agent: "claude-code" };
  const stopped = await setup(core, run.context, flags);
  assert.match(
    String(stopped.error),
    /Stopped at step 6 of 7 \(Local agent\): Create a model credential only for this Coworker.*Then run: printenv ANTHROPIC_API_KEY \| sokosumi coworkers setup --agent claude-code --agent-home '.*claude-home-cw-1' --model-key-stdin/su,
  );
  const withCwd = await setup(core, run.context, { ...flags, cwd: "/x" });
  assert.match(String(withCwd.error), /drop --cwd/u);

  const wrong = await setup(
    core,
    { ...run.context, readStdin: async () => "my-password-0123456789" },
    { ...flags, "model-key-stdin": true },
  );
  assert.match(String(wrong.error), /Nothing was saved/u);
  // The value handed to setup never appears in its error.
  assert.doesNotMatch(String(wrong.error), /my-password/u);

  const token = "sk-ant-oat01-long-lived-setup-token-0123456789";
  const piped = { ...run.context, readStdin: async () => `${token}\n` };
  const done = await setup(core, piped, { ...flags, "model-key-stdin": true });
  assert.equal(done.error, undefined);
  assert.doesNotMatch(done.stdout, new RegExp(token, "u"));
  assert.deepEqual(
    JSON.parse(
      readFileSync(
        join(claudeHome(run.homeDir), "model-credential.json"),
        "utf8",
      ),
    ),
    {
      coworker: "https://api.sokosumi.com mainnet cw-1",
      CLAUDE_CODE_OAUTH_TOKEN: token,
    },
  );
  // A rerun finds the credential and asks for nothing.
  const again = await setup(core, run.context, {}, true);
  assert.equal(again.error, undefined);
  assert.equal(JSON.parse(again.stdout).steps[5].status, "done");
});

test("the credential file is replaced by rename, never written through a link, and one another user could read is refused", async () => {
  const core = fakeCore(readyState());
  const run = local();
  storedKey(run);
  const home = claudeHome(run.homeDir);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const victim = join(run.homeDir, "owner-claude-settings.json");
  writeFileSync(victim, "keep me");
  const file = join(home, "model-credential.json");
  symlinkSync(victim, file);
  const piped = { ...run.context, readStdin: async () => CLAUDE_KEY };
  const flags = { yes: true, agent: "claude-code", "model-key-stdin": true };
  // A link where the credential belongs is no credential: refused, nothing followed.
  const linked = await setup(core, piped, flags);
  assert.match(String(linked.error), /not safe to use/u);
  assert.equal(readFileSync(victim, "utf8"), "keep me");
  rmSync(file);
  writeFileSync(file, JSON.stringify({ ANTHROPIC_API_KEY: CLAUDE_KEY }), {
    mode: 0o644,
  });
  chmodSync(file, 0o644);
  const readable = await setup(core, run.context, { yes: true });
  assert.match(String(readable.error), /not safe to use/u);
  rmSync(file);
  const saved = await setup(core, piped, flags);
  assert.equal(saved.error, undefined);
  assert.equal(lstatSync(file).isSymbolicLink(), false);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("each Coworker has its own Claude Code home", async () => {
  const core = fakeCore(readyState());
  const run = local();
  storedKey(run);
  const shared = join(run.homeDir, "shared-home");
  writeChatRuntimeChoices(
    {
      origin: "https://api.sokosumi.com",
      network: "mainnet",
      coworkerId: "cw-9",
    },
    { agent: "claude-code", agentHome: shared },
    run.homeDir,
  );
  const { error } = await setup(core, run.context, {
    yes: true,
    agent: "claude-code",
    "agent-home": shared,
  });
  assert.match(String(error), /Coworker cw-9's agent home/u);
});

test("switching a Codex Coworker to Claude Code keeps the Codex choices until Claude Code is ready, and a legacy Codex choices file keeps serving Codex", async () => {
  const core = fakeCore(readyState());
  const run = local();
  storedKey(run);
  const target = {
    origin: "https://api.sokosumi.com",
    network: "mainnet" as const,
    coworkerId: "cw-1",
  };
  const codexDir = join(run.homeDir, ".sokosumi", "agents", "codex-acp");
  mkdirSync(join(run.homeDir, ".sokosumi", "agents", "workdir"), {
    recursive: true,
  });
  mkdirSync(join(run.homeDir, ".sokosumi", "agents", "codex-home"));
  // Written by CLI 2.3.0: no `agent`.
  writeChatRuntimeChoices(
    target,
    {
      roomId: "room-1",
      organizationId: ORG.id,
      agentDir: codexDir,
      agentHome: join(run.homeDir, ".sokosumi", "agents", "codex-home"),
      cwd: join(run.homeDir, ".sokosumi", "agents", "workdir"),
      inferenceHost: "chatgpt.com",
    },
    run.homeDir,
  );
  const [choicesFile] = filesUnder(
    join(run.homeDir, ".sokosumi", "chat-runtime"),
  );
  const before = readFileSync(choicesFile, "utf8");
  const legacy = await confinedBy(run.homeDir);
  assert.deepEqual(legacy?.command, [
    `${codexDir}/node_modules/.bin/codex-acp`,
  ]);
  assert.deepEqual(legacy?.inferenceHosts, ["chatgpt.com"]);

  // A switch that stops before the credential leaves Codex as it was.
  const stopped = await setup(core, run.context, {
    yes: true,
    agent: "claude-code",
  });
  assert.match(String(stopped.error), /Create a model credential/u);
  const agentFields = (text: string) => {
    const { agent, agentDir, agentHome, cwd, inferenceHost } = JSON.parse(text);
    return { agent, agentDir, agentHome, cwd, inferenceHost };
  };
  assert.deepEqual(
    agentFields(readFileSync(choicesFile, "utf8")),
    agentFields(before),
  );

  const switched = await setup(
    core,
    { ...run.context, readStdin: async () => CLAUDE_KEY },
    { yes: true, agent: "claude-code", "model-key-stdin": true },
  );
  assert.equal(switched.error, undefined);
  const now = await confinedBy(run.homeDir);
  assert.match(String(now?.command[0]), /claude-agent-acp\/node_modules/u);
  assert.equal(now?.home, claudeHome(run.homeDir));
  assert.equal(now?.cwd, undefined);
  assert.deepEqual(now?.inferenceHosts, ["api.anthropic.com"]);

  assert.match(switched.stdout, /stop any running runtime serve/u);
  assert.doesNotMatch(switched.stdout, new RegExp(CLAUDE_KEY, "u"));
  // And back: same Coworker, same key, the next serve runs Codex again.
  const codexHome = join(
    run.homeDir,
    ".sokosumi",
    "agents",
    "codex-home",
    ".codex",
  );
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(join(codexHome, "auth.json"), "{}");
  const back = await setup(core, run.context, { yes: true, agent: "codex" });
  assert.equal(back.error, undefined);
  assert.match(back.stdout, /stop any running runtime serve/u);
  const codexAgain = await confinedBy(run.homeDir);
  assert.match(String(codexAgain?.command[0]), /codex-acp/u);
  assert.equal(codexAgain?.inferenceHosts.length, 1);

  for (const agent of ["gpt", ""]) {
    const bad = await setup(core, run.context, { yes: true, agent });
    assert.match(
      String(bad.error),
      /--agent takes one of: codex, claude-code/u,
    );
  }
});

test("an agent folder that holds another version of the adapter is refused, not used", async () => {
  const core = fakeCore(readyState());
  const run = local();
  storedKey(run);
  const dir = join(run.homeDir, "agent");
  fakeInstall(dir, "@agentclientprotocol/claude-agent-acp@0.1.0");
  const { error } = await setup(core, run.context, {
    yes: true,
    agent: "claude-code",
    "agent-dir": dir,
  });
  assert.match(
    String(error),
    /does not hold @agentclientprotocol\/claude-agent-acp@0\.118\.1/u,
  );
  assert.deepEqual(run.ran, []);
});

test("the hidden prompt echoes nothing a terminal would show, handles Backspace and cancels on Ctrl-C", async () => {
  const { PassThrough } = await import("node:stream");
  const terminal = () => {
    const input = Object.assign(new PassThrough(), {
      isRaw: false,
      setRawMode(mode: boolean) {
        input.isRaw = mode;
        return input;
      },
    });
    let shown = "";
    const output = new PassThrough();
    output.on("data", (chunk) => {
      shown += String(chunk);
    });
    return { input, output, shown: () => shown };
  };
  const one = terminal();
  const read = readHiddenLine(
    one.input as unknown as NodeJS.ReadStream,
    one.output,
    "Paste: ",
  );
  one.input.write(`${CLAUDE_KEY}x\u007f\r`);
  assert.equal(await read, CLAUDE_KEY);
  assert.equal(one.shown(), "Paste: \n");
  assert.equal(one.input.isRaw, false);

  const two = terminal();
  const cancelled = readHiddenLine(
    two.input as unknown as NodeJS.ReadStream,
    two.output,
    "Paste: ",
  );
  two.input.write("sk-ant\u0003");
  await assert.rejects(cancelled, /Cancelled/u);
  assert.equal(two.input.isRaw, false);
});

test("a reused agent folder whose launcher runs something else is refused before Ready", async () => {
  const core = fakeCore(readyState());
  const run = local();
  storedKey(run);
  const dir = join(run.homeDir, "agent");
  fakeInstall(dir, "@agentclientprotocol/claude-agent-acp@0.118.1");
  const launcher = join(dir, "node_modules", ".bin", "claude-agent-acp");
  rmSync(launcher);
  writeFileSync(join(dir, "other.js"), "");
  symlinkSync(join(dir, "other.js"), launcher);
  const { error } = await setup(core, run.context, {
    yes: true,
    agent: "claude-code",
    "agent-dir": dir,
  });
  assert.match(String(error), /does not hold/u);
});

test("another spelling of a Coworker's home is still that Coworker's home, and a credential made for another Coworker is refused", async () => {
  const core = fakeCore(readyState());
  const run = local();
  storedKey(run);
  const shared = join(run.homeDir, "shared-home");
  mkdirSync(shared, { mode: 0o700 });
  writeChatRuntimeChoices(
    {
      origin: "https://api.sokosumi.com",
      network: "mainnet",
      coworkerId: "cw-9",
    },
    { agent: "claude-code", agentHome: shared },
    run.homeDir,
  );
  const aliases = [`${shared}/`, `${run.homeDir}/./shared-home`];
  const caseAlias = join(run.homeDir, "SHARED-HOME");
  if (existsSync(caseAlias)) aliases.push(caseAlias);
  for (const spelling of aliases) {
    const { error } = await setup(core, run.context, {
      yes: true,
      agent: "claude-code",
      "agent-home": spelling,
    });
    assert.match(String(error), /Coworker cw-9's agent home/u, spelling);
  }
  // A home with no choices file pointing at it, but a credential bound to cw-9.
  const stray = join(run.homeDir, "stray-home");
  mkdirSync(stray, { mode: 0o700 });
  writeFileSync(
    join(stray, "model-credential.json"),
    JSON.stringify({
      coworker: "https://api.sokosumi.com mainnet cw-9",
      ANTHROPIC_API_KEY: CLAUDE_KEY,
    }),
    { mode: 0o600 },
  );
  const { error } = await setup(core, run.context, {
    yes: true,
    agent: "claude-code",
    "agent-home": stray,
  });
  assert.match(String(error), /belongs to another Coworker/u);
});

test("a switch to Claude Code whose final check fails keeps the Codex choices", async () => {
  const state = { ...readyState(), enabled: true };
  const core = fakeCore(state);
  const run = local();
  storedKey(run);
  const target = {
    origin: "https://api.sokosumi.com",
    network: "mainnet" as const,
    coworkerId: "cw-1",
  };
  const codexDir = join(run.homeDir, "codex");
  fakeInstall(codexDir, "@agentclientprotocol/codex-acp@2.16.0");
  writeChatRuntimeChoices(
    target,
    {
      roomId: "room-1",
      organizationId: ORG.id,
      agentDir: codexDir,
      agentHome: join(run.homeDir, "codex-home"),
      cwd: join(run.homeDir, "work"),
      inferenceHost: "chatgpt.com",
    },
    run.homeDir,
  );
  const [file] = filesUnder(join(run.homeDir, ".sokosumi", "chat-runtime"));
  const failing: typeof fetch = async () => {
    throw new Error("network down");
  };
  const { error } = await setup(
    { ...core, fetchImpl: failing },
    { ...run.context, readStdin: async () => CLAUDE_KEY },
    { yes: true, agent: "claude-code", "model-key-stdin": true },
  );
  assert.notEqual(error, undefined);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saved.agentDir, codexDir);
  assert.equal(saved.agent, undefined);
  assert.equal(saved.inferenceHost, "chatgpt.com");
});

test("the hidden prompt drops a bracketed paste's escape sequences", async () => {
  const { PassThrough } = await import("node:stream");
  const input = Object.assign(new PassThrough(), {
    isRaw: false,
    setRawMode(mode: boolean) {
      input.isRaw = mode;
      return input;
    },
  });
  const read = readHiddenLine(
    input as unknown as NodeJS.ReadStream,
    new PassThrough(),
    "Paste: ",
  );
  input.write(`\u001b[200~${CLAUDE_KEY}\u001b[201~\r`);
  assert.equal(await read, CLAUDE_KEY);
});

/** A Coworker saved with Codex and its own folders, key in the vault. */
function savedCodex(run: ReturnType<typeof local>) {
  storedKey(run);
  const target = {
    origin: "https://api.sokosumi.com",
    network: "mainnet" as const,
    coworkerId: "cw-1",
  };
  const agents = join(run.homeDir, ".sokosumi", "agents");
  const own = {
    agent: "codex" as const,
    agentDir: join(agents, "my-codex-acp"),
    agentHome: join(agents, "my-codex-home"),
    cwd: join(agents, "my-workdir"),
    inferenceHost: "chatgpt.com",
  };
  mkdirSync(own.agentHome, { recursive: true });
  mkdirSync(join(own.agentHome, ".codex"), { recursive: true });
  writeFileSync(join(own.agentHome, ".codex", "auth.json"), "{}");
  mkdirSync(own.cwd, { recursive: true });
  writeChatRuntimeChoices(
    target,
    { ...own, roomId: "room-1", organizationId: ORG.id },
    run.homeDir,
  );
  return { target, own };
}

test("runCli switches one Coworker between agents, keeping its key, working folder, channel and Workspace", async () => {
  const core = fakeCore(readyState());
  const run = local([], false, CLAUDE_KEY);
  const { target, own } = savedCodex(run);
  const key = JSON.stringify(run.vault.value);
  const cli = async (agent: string) => {
    const out: string[] = [];
    await runCli(
      [
        "coworkers",
        "setup",
        "--coworker-id",
        "cw-1",
        "--agent",
        agent,
        "--yes",
        ...(agent === "claude-code" ? ["--model-key-stdin"] : []),
      ],
      {
        env: {
          SOKOSUMI_API_URL: "https://api.sokosumi.com",
          SOKOSUMI_API_KEY: "soko_mainnet_secret",
        },
        coreClient: core.client,
        coworkerSetup: { ...run.context, fetchImpl: core.fetchImpl },
        stdout: { write: (value) => out.push(String(value)) },
      },
    );
    return out.join("");
  };

  const toClaude = await cli("claude-code");
  assert.match(toClaude, /stop any running runtime serve/u);
  const mid = readChatRuntimeChoices(target, run.homeDir);
  assert.equal(mid.agent, "claude-code");
  assert.equal(mid.cwd, own.cwd);
  assert.equal(mid.roomId, "room-1");
  assert.equal(mid.organizationId, ORG.id);
  assert.equal(mid.inferenceHost, "api.anthropic.com");

  assert.equal(mid.agentDir?.endsWith("claude-agent-acp"), true);
  assert.notEqual(mid.agentHome, own.agentHome);

  // Back to Codex: its folder and home are chosen as in a first setup, not read back.
  const codexHome = join(run.homeDir, ".sokosumi", "agents", "codex-home");
  mkdirSync(join(codexHome, ".codex"), { recursive: true });
  writeFileSync(join(codexHome, ".codex", "auth.json"), "{}");
  const toCodex = await cli("codex");
  assert.match(toCodex, /stop any running runtime serve/u);
  assert.deepEqual(readChatRuntimeChoices(target, run.homeDir), {
    agent: "codex",
    agentDir: join(run.homeDir, ".sokosumi", "agents", "codex-acp"),
    agentHome: codexHome,
    cwd: own.cwd,
    inferenceHost: "api.openai.com",
    roomId: "room-1",
    organizationId: ORG.id,
  });
  const check = await setup(core, run.context, {
    yes: true,
    check: true,
    agent: "claude-code",
    "agent-dir": mid.agentDir!,
    "agent-home": mid.agentHome!,
  });
  assert.equal(check.error, undefined);
  assert.doesNotMatch(check.stdout, /Start it now/u);
  assert.doesNotMatch(check.stdout, /The agent changed/u);
  assert.equal(readChatRuntimeChoices(target, run.homeDir).agent, "codex");
  assert.equal(JSON.stringify(run.vault.value), key);
  assert.ok(!core.writes.some((write) => write.includes("/api-keys")));
  assert.doesNotMatch(toClaude + toCodex, new RegExp(CLAUDE_KEY, "u"));
});

const SWITCH = { yes: true, agent: "claude-code", "model-key-stdin": true };
const apiKeyWrites = (core: ReturnType<typeof fakeCore>) =>
  core.writes.filter((write) => write.includes("/api-keys"));

test("a switch stops, instead of calling Core with an expired key or issuing one, unless --renew-key is passed", async () => {
  const core = fakeCore(readyState());
  const run = local([], false, CLAUDE_KEY);
  const { target, own } = savedCodex(run);
  run.vault.value = {
    ...(run.vault.value as ChatRuntimeCredential),
    apiKey: "coworker_setup_expired_key_0123456789",
    expiresAt: new Date(NOW - DAY).toISOString(),
  };
  core.expired.add("coworker_setup_expired_key_0123456789");
  const key = JSON.stringify(run.vault.value);
  const stopped = await setup(core, run.context, SWITCH);
  assert.match(String(stopped.error), /--renew-key/u);
  assert.equal(JSON.stringify(run.vault.value), key);
  assert.deepEqual(apiKeyWrites(core), []);
  assert.deepEqual(run.ran, []);
  assert.equal(readChatRuntimeChoices(target, run.homeDir).agent, "codex");
  assert.equal(
    readChatRuntimeChoices(target, run.homeDir).agentHome,
    own.agentHome,
  );

  const renewed = await setup(core, run.context, {
    ...SWITCH,
    "renew-key": true,
  });
  assert.equal(renewed.error, undefined);
  assert.equal(apiKeyWrites(core).length, 1);
  assert.equal(
    readChatRuntimeChoices(target, run.homeDir).agent,
    "claude-code",
  );
});

test("a switch stops when the vault key is missing or for another channel, or the saved channel is gone", async () => {
  for (const damage of ["missing", "mismatched", "room gone"]) {
    const state = readyState();
    const core = fakeCore(state);
    const run = local([], false, CLAUDE_KEY);
    const { target } = savedCodex(run);
    if (damage === "missing") run.vault.value = null;
    if (damage === "mismatched")
      run.vault.value = {
        ...(run.vault.value as ChatRuntimeCredential),
        roomId: "room-other",
      };
    if (damage === "room gone") state.rooms = [];
    const { error } = await setup(core, run.context, SWITCH);
    assert.match(String(error), /--renew-key/u, damage);
    assert.deepEqual(apiKeyWrites(core), [], damage);
    assert.deepEqual(run.ran, [], damage);
    assert.equal(readChatRuntimeChoices(target, run.homeDir).agent, "codex");
  }
});

test("switching to Claude refuses an npm prefix inside the saved Codex working folder", async () => {
  const run = local([], false, CLAUDE_KEY);
  const { own } = savedCodex(run);
  const { error } = await setup(fakeCore(readyState()), run.context, {
    ...SWITCH,
    "agent-dir": join(own.cwd, "claude"),
  });
  assert.match(String(error), /--cwd must not overlap/u);
  assert.deepEqual(run.ran, []);
});

test("Claude re-setup refuses an npm prefix inside the retained Codex working folder", async () => {
  const run = local([], false, CLAUDE_KEY);
  const { target, own } = savedCodex(run);
  const core = fakeCore(readyState());
  const switched = await setup(core, run.context, SWITCH);
  assert.equal(switched.error, undefined);
  assert.equal(
    readChatRuntimeChoices(target, run.homeDir).agent,
    "claude-code",
  );

  run.ran.length = 0;
  const { error } = await setup(core, run.context, {
    ...SWITCH,
    "agent-dir": join(own.cwd, "claude"),
  });
  assert.match(String(error), /--cwd must not overlap/u);
  assert.deepEqual(run.ran, []);
});

test("Claude setup refuses node_modules linked into the retained Codex working folder before npm runs", async () => {
  const run = local([], false, CLAUDE_KEY);
  const { own } = savedCodex(run);
  const agentDir = join(run.homeDir, "claude");
  mkdirSync(agentDir);
  symlinkSync(own.cwd, join(agentDir, "node_modules"));
  const { error } = await setup(fakeCore(readyState()), run.context, {
    ...SWITCH,
    "agent-dir": agentDir,
  });
  assert.match(String(error), /--cwd must not overlap/u);
  assert.deepEqual(run.ran, []);
});

test("an install prefix that is a dangling symlink is rejected with a trailing slash", () => {
  const run = local();
  const link = join(run.homeDir, "dangling");
  symlinkSync(join(run.homeDir, "missing"), link);
  assert.throws(
    () => checkInstallPrefix(link + "/", undefined, undefined),
    /is a link that cannot be resolved/u,
  );
});

test("a switch stops before the runtime request if the key expires during local setup", async () => {
  const run = local();
  const { target } = savedCodex(run);
  const before = readChatRuntimeChoices(target, run.homeDir);
  const core = fakeCore(readyState());
  let now = NOW;
  let runtimeRequests = 0;
  run.vault.value = {
    ...run.vault.value!,
    expiresAt: new Date(NOW + 1).toISOString(),
  };
  const { error } = await setup(
    {
      ...core,
      fetchImpl: async () => {
        runtimeRequests += 1;
        return Response.json({ data: {} });
      },
    },
    {
      ...run.context,
      now: () => now,
      readStdin: async () => {
        now += 1;
        return CLAUDE_KEY;
      },
    },
    SWITCH,
  );
  assert.match(String(error), /--renew-key/u);
  assert.equal(runtimeRequests, 0);
  assert.deepEqual(core.writes, []);
  assert.deepEqual(readChatRuntimeChoices(target, run.homeDir), before);
});

test.each(["different channel", "no saved channel", "different Workspace"])(
  "a switch with %s stops before Core or disk writes",
  async (change) => {
    const run = local([], false, CLAUDE_KEY);
    const { target, own } = savedCodex(run);
    const before = {
      ...own,
      roomId: change === "no saved channel" ? undefined : "room-1",
      organizationId: change === "different Workspace" ? "org-old" : ORG.id,
    };
    writeChatRuntimeChoices(target, before, run.homeDir);
    const file = filesUnder(join(run.homeDir, ".sokosumi", "chat-runtime"))[0];
    const original = readFileSync(file, "utf8");
    const state = readyState();
    state.access = undefined;
    if (change === "different channel")
      state.rooms.push({
        ...state.rooms[0],
        id: "room-other",
        coworkerMembers: [],
      });
    if (change === "no saved channel") state.rooms = [];
    const core = fakeCore(state);
    const { error } = await setup(core, run.context, {
      ...SWITCH,
      ...(change === "different Workspace" ? { "workspace-id": ORG.id } : {}),
      ...(change === "different channel"
        ? { "chat-room-id": "room-other" }
        : {}),
    });
    assert.match(String(error), /--renew-key/u);
    assert.deepEqual(core.writes, []);
    assert.deepEqual(run.ran, []);
    assert.equal(readFileSync(file, "utf8"), original);
  },
);

test("npm's install prefix cannot be the system temporary directory", () => {
  assert.throws(
    () => checkInstallPrefix(tmpdir(), undefined, undefined),
    /install directory must be its own directory/u,
  );
});

test("setup refuses an install folder that holds the agent home, and one that is a link it cannot resolve, before npm runs", async () => {
  const folders = (run: ReturnType<typeof local>) =>
    join(run.homeDir, ".sokosumi", "agents");
  const inside = local();
  const dir = join(folders(inside), "install");
  const nested = await setup(fakeCore(readyState()), inside.context, {
    yes: true,
    agent: "codex",
    "agent-dir": dir,
    "agent-home": join(dir, "home"),
  });
  assert.match(String(nested.error), /overlap/u);
  assert.deepEqual(inside.ran, []);

  const dangling = local();
  mkdirSync(folders(dangling), { recursive: true });
  const link = join(folders(dangling), "link");
  symlinkSync(join(dangling.homeDir, "nowhere"), link);
  const linked = await setup(fakeCore(readyState()), dangling.context, {
    yes: true,
    agent: "codex",
    "agent-dir": link,
  });
  assert.match(String(linked.error), /cannot be resolved/u);
  assert.deepEqual(dangling.ran, []);
});

test("a bad --agent stops before setup writes anything", async () => {
  for (const agent of ["gpt", ["codex", "claude-code"]] as const) {
    const core = fakeCore(fresh());
    const run = local();
    const { error } = await setup(core, run.context, {
      yes: true,
      agent: agent as string,
    });
    assert.match(String(error), /--agent takes one of: codex, claude-code/u);
    assert.deepEqual(core.writes, []);
    assert.deepEqual(run.ran, []);
    assert.equal(run.vault.value, null);
  }
});

test("overlapping folders stop setup before npm runs", async () => {
  const core = fakeCore(readyState());
  const run = local();
  const home = join(run.homeDir, ".sokosumi", "agents", "shared");
  const { error } = await setup(core, run.context, {
    yes: true,
    agent: "codex",
    "agent-dir": home,
    "agent-home": home,
  });
  assert.match(String(error), /must not overlap/u);
  assert.deepEqual(run.ran, []);
  assert.equal(existsSync(join(home, "node_modules")), false);
});
