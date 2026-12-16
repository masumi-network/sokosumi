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
  runCoworkersSetup,
} from "../../src/cli/commands/coworkers-setup.js";
import { runRuntimeCommand } from "../../src/cli/commands/runtime.js";
import { classifyError } from "../../src/cli/errors.js";
import type { ConfineAgentOptions } from "../../src/coworker/agent-sandbox.js";
import { writeChatRuntimeChoices } from "../../src/coworker/runtime-choices.js";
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
  const fetchImpl: typeof fetch = async (input) => {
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
  return { client, fetchImpl, reads, writes };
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
        const bin = join(
          args[args.indexOf("--prefix") + 1],
          "node_modules",
          ".bin",
        );
        mkdirSync(bin, { recursive: true });
        writeFileSync(join(bin, "codex-acp"), "");
        writeFileSync(join(bin, "claude-agent-acp"), "");
        writeFileSync(join(bin, "codex"), FAKE_CODEX, { mode: 0o755 });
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
    `npm install --prefix ${run.homeDir}/.sokosumi/agents/codex-acp --no-fund --no-audit @agentclientprotocol/codex-acp@2.16.0`,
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
  mkdirSync(join(run.homeDir, "agent", "node_modules", ".bin"), {
    recursive: true,
  });
  writeFileSync(
    join(run.homeDir, "agent", "node_modules", ".bin", "codex-acp"),
    "",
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

test("an interactive run with Claude Code installs its adapter, saves the dedicated credential privately and says the agent can read it", async () => {
  const core = fakeCore(fresh());
  const run = local([
    "", // Vendor name: default
    "Ana Claude",
    "1", // create a channel
    "2", // agent: Claude Code
    "", // agent folder
    "y", // install
    "", // agent home
    "", // working folder
    CLAUDE_KEY, // pasted, hidden
  ]);
  const { stdout, error } = await setup(core, run.context);
  assert.equal(error, undefined);
  assert.deepEqual(run.ran, [
    `npm install --prefix ${run.homeDir}/.sokosumi/agents/claude-agent-acp --no-fund --no-audit @agentclientprotocol/claude-agent-acp@0.118.1`,
  ]);
  assert.ok(run.asked.some((question) => question.startsWith("(hidden)")));
  assert.match(
    run.asked.find((question) => question.startsWith("(hidden)")) ?? "",
    /not your personal Claude login.*console\.anthropic\.com.*claude setup-token/su,
  );
  const settings = join(
    run.homeDir,
    ".sokosumi",
    "agents",
    "claude-home",
    ".claude",
    "settings.json",
  );
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), {
    env: { ANTHROPIC_API_KEY: CLAUDE_KEY },
  });
  assert.equal(statSync(settings).mode & 0o777, 0o600);
  assert.match(
    stdout,
    /Claude Code in ~\/\.sokosumi\/agents\/claude-agent-acp, .*api\.anthropic\.com; the agent can read its model credential in ~\/\.sokosumi\/agents\/claude-home\/\.claude\/settings\.json ✓/u,
  );
  assert.doesNotMatch(stdout, new RegExp(CLAUDE_KEY, "u"));
  const [file] = filesUnder(join(run.homeDir, ".sokosumi", "chat-runtime"));
  const choices = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(choices.agent, "claude-code");
  assert.equal(choices.inferenceHost, "api.anthropic.com");
  assert.doesNotMatch(JSON.stringify(choices), new RegExp(CLAUDE_KEY, "u"));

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
    `${run.homeDir}/.sokosumi/agents/claude-agent-acp/node_modules/.bin/claude-agent-acp`,
  ]);
  assert.equal(confined?.home, `${run.homeDir}/.sokosumi/agents/claude-home`);
  assert.deepEqual(confined?.inferenceHosts, ["api.anthropic.com"]);
  // The model credential reaches the agent only through its home, never its environment.
  assert.deepEqual(confined?.env, {});
});

test("without a terminal, Claude Code setup stops with how to create the credential, then takes it from stdin", async () => {
  const core = fakeCore(readyState());
  const run = local();
  run.vault.value = {
    apiKey: KEY,
    roomId: "room-1",
    expiresAt: new Date(NOW + 20 * DAY).toISOString(),
  };
  const flags = { yes: true, agent: "claude-code" };
  const stopped = await setup(core, run.context, flags);
  assert.match(
    String(stopped.error),
    /Stopped at step 6 of 7 \(Local agent\): Create a model credential only for this Coworker.*Then run: printenv ANTHROPIC_API_KEY \| sokosumi coworkers setup --agent claude-code --agent-home '.*claude-home' --cwd '.*workdir' --model-key-stdin/su,
  );

  const wrong = await setup(core, local([], false, "my-password").context, {
    ...flags,
    "model-key-stdin": true,
  });
  assert.match(String(wrong.error), /Nothing was saved/u);

  const token = "sk-ant-oat01-long-lived-setup-token-0123456789";
  const piped = { ...run.context, readStdin: async () => `${token}\n` };
  const done = await setup(core, piped, { ...flags, "model-key-stdin": true });
  assert.equal(done.error, undefined);
  assert.doesNotMatch(done.stdout, new RegExp(token, "u"));
  const settings = join(
    run.homeDir,
    ".sokosumi",
    "agents",
    "claude-home",
    ".claude",
    "settings.json",
  );
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")).env, {
    CLAUDE_CODE_OAUTH_TOKEN: token,
  });
  // A rerun finds the credential and asks for nothing.
  const again = await setup(core, run.context, {}, true);
  assert.equal(again.error, undefined);
  assert.equal(JSON.parse(again.stdout).steps[5].status, "done");
});

test("switching a Codex Coworker to Claude Code uses Claude Code's own folders, and a legacy Codex choices file keeps serving Codex", async () => {
  const core = fakeCore(readyState());
  const run = local();
  run.vault.value = {
    apiKey: KEY,
    roomId: "room-1",
    expiresAt: new Date(NOW + 20 * DAY).toISOString(),
  };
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
      agentDir: codexDir,
      agentHome: join(run.homeDir, ".sokosumi", "agents", "codex-home"),
      cwd: join(run.homeDir, ".sokosumi", "agents", "workdir"),
      inferenceHost: "chatgpt.com",
    },
    run.homeDir,
  );
  const commandFor = async () => {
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
    return confined;
  };
  const legacy = await commandFor();
  assert.deepEqual(legacy?.command, [
    `${codexDir}/node_modules/.bin/codex-acp`,
  ]);
  assert.deepEqual(legacy?.inferenceHosts, ["chatgpt.com"]);

  const switched = await setup(
    { ...core },
    { ...run.context, readStdin: async () => CLAUDE_KEY },
    { yes: true, agent: "claude-code", "model-key-stdin": true },
  );
  assert.equal(switched.error, undefined);
  const now = await commandFor();
  assert.match(String(now?.command[0]), /claude-agent-acp\/node_modules/u);
  assert.equal(
    now?.home,
    join(run.homeDir, ".sokosumi", "agents", "claude-home"),
  );
  assert.deepEqual(now?.inferenceHosts, ["api.anthropic.com"]);

  const bad = await setup(core, run.context, { yes: true, agent: "gpt" });
  assert.match(String(bad.error), /--agent takes one of: codex, claude-code/u);
});
