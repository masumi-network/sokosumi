import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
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
      if (path === "/v1/chats/rooms?kind=channel&limit=100")
        return { data: state.rooms } as T;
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

/** A temp home, an in-memory vault, scripted answers and programs. */
function local(answers: string[] = [], interactive = answers.length > 0) {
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
      return answer;
    },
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
        writeFileSync(join(bin, "codex"), "");
      } else {
        writeFileSync(join(String(env?.CODEX_HOME), "auth.json"), "{}");
      }
      return 0;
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
    "", // agent folder
    "y", // install
    "", // agent home
    "1", // OpenAI API key
    "", // working folder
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
    `${run.homeDir}/.sokosumi/agents/codex-acp/node_modules/.bin/codex login --with-api-key`,
  ]);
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
    /Stopped at step 6 of 7 \(Local agent\): Sign Codex in inside the agent home, then run setup again: CODEX_HOME=".*\/codex-home\/\.codex" ".*\/node_modules\/\.bin\/codex" login --with-api-key/u,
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

test("a key with under 7 days left is renewed; one for the same Room with more is kept", async () => {
  const state: CoreState = {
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
  const core = fakeCore(state);
  const run = local();
  run.vault.value = {
    apiKey: "coworker_old_key_0123456789",
    roomId: "room-1",
    expiresAt: new Date(NOW + 3 * DAY).toISOString(),
  };
  const { error } = await setup(core, run.context, {
    yes: true,
    "key-days": "90",
  });
  assert.match(String(error), /Local agent/u);
  assert.deepEqual(core.writes, ["POST /v1/coworkers/cw-1/api-keys"]);
  assert.equal(
    run.vault.value?.expiresAt,
    new Date(NOW + 90 * DAY).toISOString(),
  );

  core.writes.length = 0;
  await setup(core, run.context, { yes: true });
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
