import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test, vi } from "vitest";

import { AuthManager } from "../../src/auth/auth-manager.js";
import { PREPROD_API_URL } from "../../src/auth/config.js";
import { CLI_COMMAND_CATALOG } from "../../src/cli/commands/catalog.js";
import { classifyError } from "../../src/cli/errors.js";
import {
  type CliDependencies,
  parseArgv,
  runCli,
} from "../../src/cli/index.js";
import {
  CLI_SURFACE_FIXTURES,
  type CliSurfaceFixture,
  core,
  UNCONFINED_RUNTIME,
} from "./agent-surface.fixtures.js";

const NETWORK_HEADER = "x-sokosumi-network";
const PREPROD_ORIGIN = new URL(PREPROD_API_URL).origin;

/** Catalog commands that never send a request to Core, each with its reason. */
const NEVER_REACH_CORE: Readonly<Record<string, string>> = {
  skills: "prints the bundled skill list",
  "skills path": "prints a local path",
  "skills install": "copies the bundled Skills into local agent folders",
  version: "prints the package version",
  update: "asks the package registry, never Core",
  "config set": "writes a home preference",
  "auth login": "OAuth requests only, which never carry the header (row 8)",
  "auth logout":
    "clears the local credential store; its OAuth revoke never carries the header",
};

const TASK = "22222222-2222-4222-8222-222222222222";
const PEER = "11111111-1111-4111-8111-111111111111";

/**
 * Catalog commands with no manifest fixture that go through `runCli` and the
 * user client. Each one is run, so a command that stops passing the Network
 * on fails here and not only in a list of names.
 */
interface DispatchCase {
  argv: string[];
  /** Sends at least one request to its host when the Network is valid. */
  reachesCore: boolean;
  /** Always runs on the old Preprod host, so the host is its Network. */
  oldHost?: boolean;
}
const DISPATCH_CASES: Readonly<Record<string, DispatchCase>> = {
  discover: { argv: ["discover", "--json"], reachesCore: true },
  "auth status": { argv: ["auth", "status", "--json"], reachesCore: false },
  status: { argv: ["status", "--json"], reachesCore: false },
  "coworkers provision": {
    argv: [
      "coworkers",
      "provision",
      "--vendor-id",
      "vendor-1",
      "--name",
      "Coworker",
      "--json",
    ],
    reachesCore: true,
  },
  "tasks relink": {
    argv: [
      "tasks",
      "relink",
      TASK,
      "--to",
      PEER,
      "--relation",
      "blocks",
      "--json",
    ],
    reachesCore: true,
  },
  "coworkers setup": {
    argv: ["coworkers", "setup", "--check", "--json"],
    reachesCore: true,
  },
  "tasks subtasks": {
    argv: ["tasks", "subtasks", TASK, "--json"],
    reachesCore: true,
  },
  "tasks wait": {
    argv: ["tasks", "wait", "--task", TASK, "--timeout", "1ms", "--json"],
    reachesCore: true,
  },
};

/** Coworker runtime commands: the Coworker client, never a Network. */
const RUNTIME_CASES: Readonly<Record<string, string[]>> = {
  "runtime key-import": ["runtime", "key-import", "--api-key-stdin"],
  "runtime start": ["runtime", "start", "task-1", "--api-key-stdin"],
  "runtime complete": [
    "runtime",
    "complete",
    "task-1",
    "--api-key-stdin",
    "--result-file",
    "RESULT_FILE",
  ],
  "runtime run": [
    "runtime",
    "run",
    "task-1",
    "--api-key-stdin",
    "--provider",
    "test",
    "--model",
    "test-model",
    "--hermes-home",
    "/test/hermes",
    "--runtime-directory",
    "/test/work",
  ],
  "runtime receipt": ["runtime", "receipt", "task-1", "--api-key-stdin"],
};

interface RecordedRequest {
  method: string;
  url: string;
  headers: [string, string][];
  body: unknown;
}

interface Run {
  requests: RecordedRequest[];
  error?: Error;
  stdout: string;
}

function headerPairs(headers: HeadersInit | undefined): [string, string][] {
  if (headers === undefined) return [];
  if (headers instanceof Headers || Array.isArray(headers))
    return [...new Headers(headers)];
  return Object.entries(headers);
}

function newAuthManager(refreshable = false): AuthManager {
  return new AuthManager({
    credentialStore: {
      read: () =>
        refreshable
          ? {
              authToken: "expired-access-token",
              refreshToken: "refresh-token",
              expiresAt: "2020-01-01T00:00:00.000Z",
            }
          : null,
      write() {},
      clear() {},
    },
    apiKeyStore: { read: () => null, write() {}, clear() {} },
  });
}

/** Runs `argv` against mocked Core, recording every request `fetch` receives. */
async function run(
  argv: readonly string[],
  options: {
    env?: Record<string, string>;
    fixture?: CliSurfaceFixture;
    respond?: (url: URL, init?: RequestInit) => Response | undefined;
    authManager?: AuthManager;
  } = {},
): Promise<Run> {
  const requests: RecordedRequest[] = [];
  let stdout = "";
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        requests.push({
          method: init?.method ?? "GET",
          url: url.toString(),
          headers: headerPairs(init?.headers),
          body: init?.body ?? null,
        });
        const custom = options.respond?.(url, init);
        if (custom) return custom;
        const request = `${init?.method ?? "GET"} ${url.pathname.replace(/^\/v1/, "")}`;
        return Response.json((options.fixture?.response ?? core)(request));
      },
    );
  try {
    await runCli([...argv], {
      env: { SOKOSUMI_AUTH_TOKEN: "fixture-token", ...options.env },
      authManager: options.authManager ?? newAuthManager(),
      stdout: {
        write(chunk: string | Uint8Array) {
          stdout += String(chunk);
          return true;
        },
      },
      readStdin: () => options.fixture?.stdin ?? "",
      runtime: UNCONFINED_RUNTIME,
      evalsSleep: async () => {},
    });
    return { requests, stdout };
  } catch (error) {
    return {
      requests,
      stdout,
      error: error instanceof Error ? error : new Error(String(error)),
    };
  } finally {
    fetchMock.mockRestore();
  }
}

const header = (request: RecordedRequest) =>
  request.headers.find(([name]) => name.toLowerCase() === NETWORK_HEADER)?.[1];

const FIXTURES = Object.entries(CLI_SURFACE_FIXTURES);

describe("every command that reaches Core, with and without SOKOSUMI_NETWORK", () => {
  test("every catalog command has a fixture or is named as never reaching Core", () => {
    const covered = new Set(
      FIXTURES.map(([, fixture]) =>
        parseArgv([...fixture.argv])
          .positionals.slice(0, 2)
          .join(" "),
      ),
    );
    const unlisted = CLI_COMMAND_CATALOG.map((entry) => entry.command).filter(
      (command) =>
        !covered.has(command) &&
        !(command in NEVER_REACH_CORE) &&
        !(command in DISPATCH_CASES) &&
        !(command in RUNTIME_CASES),
    );
    assert.deepEqual(unlisted, []);
    assert.deepEqual(
      [
        ...Object.keys(NEVER_REACH_CORE),
        ...Object.keys(DISPATCH_CASES),
        ...Object.keys(RUNTIME_CASES),
      ].filter((command) => covered.has(command)),
      [],
    );
    assert.ok(
      Object.keys(RUNTIME_CASES).every((command) =>
        CLI_COMMAND_CATALOG.some((entry) => entry.command === command),
      ),
    );
  });

  test("without the variable no request carries the header", async () => {
    const carrying: string[] = [];
    for (const [operation, fixture] of FIXTURES) {
      const { requests } = await run(fixture.argv, { fixture });
      carrying.push(
        ...requests
          .filter((request) => header(request) !== undefined)
          .map((request) => `${operation}: ${request.method} ${request.url}`),
      );
    }
    assert.deepEqual(carrying, []);
  });

  test("with SOKOSUMI_NETWORK=preprod every Core request names Preprod, off the old host, and no other origin does", async () => {
    const failures: string[] = [];
    let named = 0;
    for (const [operation, fixture] of FIXTURES) {
      const plain = await run(fixture.argv, { fixture });
      const coreOrigins = new Set(
        plain.requests
          .map((request) => new URL(request.url))
          .filter((url) => url.pathname.startsWith("/v1/"))
          .map((url) => url.origin),
      );
      const { requests, error } = await run(fixture.argv, {
        fixture,
        env: { SOKOSUMI_NETWORK: "preprod" },
      });
      if (error) failures.push(`${operation}: failed: ${error.message}`);
      for (const request of requests) {
        const { origin } = new URL(request.url);
        const expected =
          coreOrigins.has(origin) && origin !== PREPROD_ORIGIN
            ? "preprod"
            : undefined;
        if (expected) named += 1;
        if (header(request) !== expected)
          failures.push(
            `${operation}: ${request.method} ${request.url} sent ${JSON.stringify(header(request))}, expected ${JSON.stringify(expected)}`,
          );
      }
    }
    assert.deepEqual(failures, []);
    assert.ok(named > 0, "no fixture sent a request that names Preprod");
  });

  // Task `runtime *` commands return from `runCli` before the session is
  // built: they use the Coworker client, never name a Network, and a value
  // they ignore must not stop a Coworker's events or usage report.
  // `runtime serve` is the exception: a chat runtime key belongs to one
  // Network, so it reads SOKOSUMI_NETWORK like every person's command.
  const isRuntime = (fixture: CliSurfaceFixture) =>
    fixture.argv[0] === "runtime" && fixture.argv[1] !== "serve";

  test("with an invalid SOKOSUMI_NETWORK no request is sent and the run fails with exit code 2", async () => {
    const failures: string[] = [];
    for (const [operation, fixture] of FIXTURES) {
      if (isRuntime(fixture)) continue;
      const { requests, error } = await run(fixture.argv, {
        fixture,
        env: { SOKOSUMI_NETWORK: "bogus" },
      });
      if (requests.length > 0)
        failures.push(`${operation}: sent ${requests.length} request(s)`);
      else if (!error) failures.push(`${operation}: did not fail`);
      else if (classifyError(error).exitCode !== 2)
        failures.push(
          `${operation}: exit code ${classifyError(error).exitCode}`,
        );
    }
    assert.deepEqual(failures, []);
  });

  test("a Coworker runtime command sends the same requests whatever SOKOSUMI_NETWORK holds", async () => {
    const runtime = FIXTURES.filter(([, fixture]) => isRuntime(fixture));
    assert.ok(runtime.length > 0);
    for (const [operation, fixture] of runtime) {
      const unset = await run(fixture.argv, { fixture });
      assert.equal(unset.error, undefined, operation);
      assert.ok(unset.requests.length > 0, operation);
      for (const value of ["bogus", "preprod", "mainnet"]) {
        const set = await run(fixture.argv, {
          fixture,
          env: { SOKOSUMI_NETWORK: value },
        });
        assert.deepEqual(set, unset, `${operation} with ${value}`);
      }
    }
  });
});

const AGENTS = ["agents", "list", "--json"];
const SAMPLE = FIXTURES.find(([operation]) => operation === "GET /agents")?.[1];

describe("the other rows of the decision table", () => {
  test("mainnet names Mainnet on the Mainnet host and refuses the old Preprod host", async () => {
    assert.ok(SAMPLE);
    const named = await run(AGENTS, {
      env: { SOKOSUMI_NETWORK: "mainnet" },
    });
    assert.equal(named.error, undefined);
    assert.ok(named.requests.length > 0);
    assert.deepEqual(
      named.requests.map(header),
      named.requests.map(() => "mainnet"),
    );

    const contradiction = await run([...AGENTS, "--preprod"], {
      env: { SOKOSUMI_NETWORK: "mainnet" },
    });
    assert.deepEqual(contradiction.requests, []);
    assert.equal(
      contradiction.error?.message,
      "SOKOSUMI_NETWORK=mainnet contradicts the Preprod host. Remove --preprod or the variable.",
    );
    assert.equal(classifyError(contradiction.error).exitCode, 2);
  });

  test("preprod on a custom host names Preprod and on the old host names nothing", async () => {
    assert.ok(SAMPLE);
    const custom = await run(
      [...AGENTS, "--api-url", "https://core.example.test"],
      {
        env: { SOKOSUMI_NETWORK: "preprod" },
      },
    );
    assert.equal(custom.error, undefined);
    assert.ok(custom.requests.length > 0);
    assert.deepEqual(
      custom.requests.map(header),
      custom.requests.map(() => "preprod"),
    );

    const old = await run([...AGENTS, "--preprod"], {
      env: { SOKOSUMI_NETWORK: "preprod" },
    });
    assert.equal(old.error, undefined);
    assert.ok(old.requests.length > 0);
    assert.deepEqual(
      old.requests.map(header),
      old.requests.map(() => undefined),
    );
  });

  test("the help of a command prints what origin/main prints, whatever SOKOSUMI_NETWORK holds", async () => {
    for (const argv of [
      ["--help"],
      ["agents", "input-schema", "--help"],
      ["agents", "input-schema", "--help", "--json"],
    ]) {
      const unset = await run(argv);
      assert.equal(unset.error, undefined, argv.join(" "));
      for (const value of ["bogus", "mainnet", "preprod"])
        assert.deepEqual(
          await run(argv, { env: { SOKOSUMI_NETWORK: value } }),
          unset,
          `${argv.join(" ")} with ${value}`,
        );
    }
  });

  test("the help of a command with a malformed config file writes nothing to stdout and fails as origin/main does", async () => {
    const home = mkdtempSync(join(tmpdir(), "sokosumi-help-home-"));
    mkdirSync(join(home, ".sokosumi"));
    writeFileSync(join(home, ".sokosumi", "config.json"), "{not json");
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("SOKOSUMI_NETWORK", undefined);
    let stdout = "";
    try {
      await assert.rejects(
        runCli(["agents", "input-schema", "--help", "--json"], {
          stdout: {
            write(chunk: string | Uint8Array) {
              stdout += String(chunk);
              return true;
            },
          },
        }),
        /Could not parse CLI config file/,
      );
      assert.equal(stdout, "");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("an OAuth token refresh carries no Network header, the Core request after it does", async () => {
    const { requests, error } = await run(AGENTS, {
      env: { SOKOSUMI_AUTH_TOKEN: "", SOKOSUMI_NETWORK: "preprod" },
      authManager: newAuthManager(true),
      respond: (url) =>
        url.pathname.endsWith("/oauth2/token")
          ? Response.json({
              access_token: "fresh-access-token",
              refresh_token: "refresh-token",
              expires_in: 3600,
            })
          : undefined,
    });
    assert.equal(error, undefined);
    const token = requests.filter((request) =>
      request.url.endsWith("/oauth2/token"),
    );
    const api = requests.filter((request) => request.url.includes("/v1/"));
    assert.equal(token.length, 1);
    assert.ok(api.length > 0);
    assert.deepEqual(token.map(header), [undefined]);
    assert.deepEqual(
      api.map(header),
      api.map(() => "preprod"),
    );
  });
});

describe("a Network refusal from Core reads as a sentence", () => {
  const refusal =
    (body: object, status = 403) =>
    (url: URL) =>
      url.pathname.startsWith("/v1/")
        ? Response.json(body, { status })
        : undefined;

  test("preprod_off, in text and in --json", async () => {
    assert.ok(SAMPLE);
    const body = {
      error: "Forbidden",
      message: "Preprod is switched off",
      kind: "preprod_off",
    };
    const sentence = "Preprod is switched off\nSOKOSUMI_NETWORK=preprod";
    const env = { SOKOSUMI_NETWORK: "preprod" };

    const text = await run(SAMPLE.argv, { env, respond: refusal(body) });
    assert.equal(text.error?.message, sentence);
    assert.equal(classifyError(text.error).exitCode, 4);

    const json = await run([...SAMPLE.argv, "--json"], {
      env,
      respond: refusal(body),
    });
    assert.deepEqual(JSON.parse(json.stdout.trim().split("\n").at(-1) ?? ""), {
      error: sentence,
      code: "PERMISSION_DENIED",
      status: 403,
      kind: "preprod_off",
    });
  });

  test("a 403 without a kind and a 403 with another kind print what they printed before", async () => {
    assert.ok(SAMPLE);
    for (const body of [
      { error: "Forbidden", message: "No access" },
      {
        error: "Forbidden",
        message: "No access",
        kind: "organization_not_found",
      },
    ]) {
      for (const env of [{}, { SOKOSUMI_NETWORK: "preprod" }] as Record<
        string,
        string
      >[]) {
        const text = await run(SAMPLE.argv, { env, respond: refusal(body) });
        const expected = `Core API request failed with status 403: ${JSON.stringify(body)}`;
        assert.equal(text.error?.message, expected);

        const json = await run([...SAMPLE.argv, "--json"], {
          env,
          respond: refusal(body),
        });
        assert.deepEqual(
          JSON.parse(json.stdout.trim().split("\n").at(-1) ?? ""),
          { error: expected, code: "PERMISSION_DENIED", status: 403 },
        );
      }
    }
  });
});

describe("the commands without a manifest fixture, run through dispatch", () => {
  for (const [command, { argv, reachesCore, oldHost }] of Object.entries(
    DISPATCH_CASES,
  )) {
    test(`${command}: the variable is read, named on the host, or refused`, async () => {
      const unset = await run(argv);
      assert.deepEqual(
        unset.requests.filter((r) => header(r) !== undefined),
        [],
      );
      if (reachesCore) assert.ok(unset.requests.length > 0);

      const preprod = await run(argv, { env: { SOKOSUMI_NETWORK: "preprod" } });
      if (reachesCore) assert.ok(preprod.requests.length > 0);
      assert.deepEqual(
        preprod.requests.map(header),
        preprod.requests.map(() => (oldHost ? undefined : "preprod")),
      );

      const mainnet = await run(argv, { env: { SOKOSUMI_NETWORK: "mainnet" } });
      if (oldHost) {
        assert.deepEqual(mainnet.requests, []);
        assert.equal(classifyError(mainnet.error).exitCode, 2);
      } else {
        if (reachesCore) assert.ok(mainnet.requests.length > 0);
        assert.deepEqual(
          mainnet.requests.map(header),
          mainnet.requests.map(() => "mainnet"),
        );
      }

      const bogus = await run(argv, { env: { SOKOSUMI_NETWORK: "bogus" } });
      assert.deepEqual(bogus.requests, []);
      assert.equal(
        bogus.error?.message,
        "SOKOSUMI_NETWORK must be mainnet or preprod.",
      );
      assert.equal(classifyError(bogus.error).exitCode, 2);
    });
  }
});

describe("the Coworker runtime commands, run through dispatch", () => {
  const key = "coworker_runtime_test_secret";
  const resultDirectory = mkdtempSync(join(tmpdir(), "soko-network-"));
  const resultFile = join(resultDirectory, "result.txt");
  writeFileSync(resultFile, "An answer.");

  async function runRuntime(command: string, value: string | undefined) {
    const argv = [
      ...(RUNTIME_CASES[command] ?? []).map((part) =>
        part === "RESULT_FILE" ? resultFile : part,
      ),
      "--coworker-id",
      "cw-1",
      ...(command === "runtime key-import" || command === "runtime receipt"
        ? []
        : ["--organization-id", "org-1"]),
      "--json",
    ];
    const requests: RecordedRequest[] = [];
    let status = command === "runtime complete" ? "RUNNING" : "READY";
    let stdout = "";
    const dependencies: CliDependencies = {
      env: value === undefined ? {} : { SOKOSUMI_NETWORK: value },
      stdout: {
        write(chunk: string | Uint8Array) {
          stdout += String(chunk);
          return true;
        },
      },
      readStdin: () => key,
      runtime: {
        preflight: async () => {},
        execute: async () => "An answer.",
        credentialStore: {
          isSupported: true,
          read: () => null,
          write() {},
          clear() {},
        },
        fetchImpl: async (input, init) => {
          const url = new URL(String(input));
          const method = init?.method ?? "GET";
          requests.push({
            method,
            url: url.toString(),
            headers: headerPairs(init?.headers),
            body: init?.body ?? null,
          });
          if (url.pathname === "/v1/coworkers/me")
            return Response.json({
              data: { id: "cw-1", archivedAt: null, capabilities: ["tasks"] },
            });
          if (url.pathname.endsWith("/receipt"))
            return Response.json({
              data: {
                blockchainIdentifier: "bc_1",
                claimStatus: "PURCHASED",
                onChainState: "FundsLocked",
                settled: false,
              },
            });
          if (method === "GET")
            return Response.json({
              data: {
                id: "task-1",
                name: "Research",
                description: "Research the supplied topic.",
                organizationId: "org-1",
                assigneeId: "cw-1",
                status,
                workspace: { id: "ws-1", organizationId: "org-1" },
                assignee: { id: "cw-1", type: "coworker" },
              },
            });
          const body = JSON.parse(String(init?.body));
          if (body.status) status = body.status;
          return Response.json(
            { data: { id: "event-1", taskId: "task-1", status: body.status } },
            { status: 201 },
          );
        },
      },
    };
    vi.stubEnv("SOKOSUMI_NETWORK", value ?? "");
    try {
      await runCli(argv, dependencies);
      return { requests, stdout };
    } catch (error) {
      return { requests, stdout, error: String(error) };
    } finally {
      vi.unstubAllEnvs();
    }
  }

  for (const command of Object.keys(RUNTIME_CASES)) {
    test(`${command} sends the same requests whatever SOKOSUMI_NETWORK holds, none naming a Network`, async () => {
      const unset = await runRuntime(command, undefined);
      assert.equal("error" in unset, false, JSON.stringify(unset));
      assert.ok(unset.requests.length > 0);
      for (const value of ["bogus", "preprod", "mainnet"]) {
        assert.deepEqual(await runRuntime(command, value), unset, value);
      }
      assert.deepEqual(
        unset.requests.filter((r) => header(r) !== undefined),
        [],
      );
    });
  }
});

describe("the three findings that touch the one dispatch path", () => {
  const sample = ["agents", "list", "--json"];
  const refusalBody = (body: string) => (url: URL) =>
    url.pathname.startsWith("/v1/")
      ? new Response(body, { status: 403 })
      : undefined;

  // `origin/main` prints "no response body" for an empty body and "null" for
  // JSON null: PERMISSION_DENIED, status 403, exit code 4, in text and --json.
  for (const [label, body, shown] of [
    ["an empty body", "", "no response body"],
    ["a JSON null body", "null", "null"],
  ] as const) {
    test(`with the variable unset, an error response with ${label} prints what it printed before`, async () => {
      const message = `Core API request failed with status 403: ${shown}`;
      const text = await run(sample.slice(0, 2), {
        respond: refusalBody(body),
      });
      assert.equal(text.error?.message, message);
      assert.deepEqual(classifyError(text.error), {
        code: "PERMISSION_DENIED",
        exitCode: 4,
        status: 403,
      });

      const json = await run(sample, { respond: refusalBody(body) });
      assert.deepEqual(
        JSON.parse(json.stdout.trim().split("\n").at(-1) ?? ""),
        {
          error: message,
          code: "PERMISSION_DENIED",
          status: 403,
        },
      );
      assert.equal(json.error?.message, message);
    });
  }

  test("a spelling of the old Preprod origin is the old Preprod host", async () => {
    for (const apiUrl of [
      "https://API.Preprod.sokosumi.com",
      "https://api.preprod.sokosumi.com:443",
    ]) {
      const preprod = await run([...sample, "--api-url", apiUrl], {
        env: { SOKOSUMI_NETWORK: "preprod" },
      });
      assert.ok(preprod.requests.length > 0, apiUrl);
      assert.deepEqual(
        preprod.requests.map(header),
        preprod.requests.map(() => undefined),
        apiUrl,
      );
      const mainnet = await run([...sample, "--api-url", apiUrl], {
        env: { SOKOSUMI_NETWORK: "mainnet" },
      });
      assert.deepEqual(mainnet.requests, [], apiUrl);
      assert.equal(classifyError(mainnet.error).exitCode, 2, apiUrl);
    }
  });
});

// Dump mode: `CLI_REQUEST_DUMP_DIR=<dir> vitest run test/cli/network-header.test.ts -t "request dump"`
// writes every request of every fixture, and the output of a few fixed
// commands, as JSON. It uses only `runCli` and `CLI_SURFACE_FIXTURES`, so the
// same file runs on a checkout of `origin/main` for a `diff -r`.
const DUMP_DIR = process.env.CLI_REQUEST_DUMP_DIR;
const DUMPED_COMMANDS = [
  ["--help"],
  ["auth", "status"],
  ["auth", "status", "--json"],
  ["auth", "whoami"],
  ["auth", "whoami", "--json"],
];

test.skipIf(!DUMP_DIR)("request dump", async () => {
  assert.ok(DUMP_DIR);
  mkdirSync(DUMP_DIR, { recursive: true });
  const write = (name: string, value: unknown) =>
    writeFileSync(
      join(DUMP_DIR, `${name.replace(/[^A-Za-z0-9_.-]+/g, "_")}.json`),
      `${JSON.stringify(value, null, 2)}\n`,
    );
  for (const [index, [operation, fixture]] of FIXTURES.entries()) {
    const { requests, error, stdout } = await run(fixture.argv, { fixture });
    write(`fixture-${String(index).padStart(4, "0")}-${operation}`, {
      argv: fixture.argv,
      requests,
      stdout,
      error: error?.message ?? null,
    });
  }
  for (const status of [403, 500])
    for (const [label, body] of [
      ["empty", ""],
      ["null", "null"],
    ])
      for (const argv of [
        ["agents", "list"],
        ["agents", "list", "--json"],
      ]) {
        const { requests, error, stdout } = await run(argv, {
          respond: (url) =>
            url.pathname.startsWith("/v1/")
              ? new Response(body, { status })
              : undefined,
        });
        write(`refusal-${status}-${label}-${argv.join("-")}`, {
          argv,
          requests,
          stdout,
          error: error?.message ?? null,
          exitCode: error ? classifyError(error).exitCode : 0,
        });
      }
  for (const argv of DUMPED_COMMANDS) {
    const { requests, error, stdout } = await run(argv);
    write(`command-${argv.join("-")}`, {
      argv,
      requests,
      stdout,
      error: error?.message ?? null,
    });
  }
  // Help prints what origin/main prints, whatever the variable holds.
  for (const network of [undefined, "bogus", "mainnet", "preprod"])
    for (const argv of [
      ["--help"],
      ["agents", "input-schema", "--help"],
      ["agents", "input-schema", "--help", "--json"],
    ]) {
      const { requests, error, stdout } = await run(argv, {
        env: network === undefined ? {} : { SOKOSUMI_NETWORK: network },
      });
      write(`help-${network ?? "unset"}-${argv.join("-")}`, {
        argv,
        requests,
        stdout,
        error: error?.message ?? null,
      });
    }
});

test("Task writes take the per-call label before the environment and reads omit it", async () => {
  const env = { SOKOSUMI_AGENT_NAME: "Local" };
  const event = {
    id: "evt",
    agentName: "Claude Code",
    actor: { type: "user", user: { name: "Ada" } },
  };
  const argv = ["tasks", "comment", TASK, "--comment", "Hi"];
  const respond = () => Response.json({ data: event });
  const flagged = await run(["--agent-name", "Claude Code", ...argv], {
    env,
    respond,
  });
  assert.ifError(flagged.error);
  assert.match(flagged.stdout, /Ada, via Claude Code/);
  const fromEnv = await run(argv, { env, respond });
  const read = await run(["tasks", "events", TASK], {
    env,
    respond: () => Response.json({ data: [event] }),
  });
  assert.match(read.stdout, /Ada, via Claude Code/);
  const name = (result: Run) =>
    new Headers(result.requests[0].headers).get("X-Sokosumi-Agent-Name");
  assert.equal(name(flagged), "Claude Code");
  assert.equal(name(fromEnv), "Local");
  assert.equal(name(read), null);
});

test.each([
  ["", null],
  ["   ", null],
  ["  Claude Code  ", "Claude Code"],
  ["  Zoë 🤖  ", "UTF-8''Zo%C3%AB%20%F0%9F%A4%96"],
])("normalizes SOKOSUMI_AGENT_NAME %j on writes", async (value, expected) => {
  const result = await run(["tasks", "comment", TASK, "--comment", "Hi"], {
    env: { SOKOSUMI_AGENT_NAME: value },
    respond: () => Response.json({ data: { id: "event" } }),
  });
  assert.ifError(result.error);
  assert.equal(
    new Headers(result.requests[0].headers).get("X-Sokosumi-Agent-Name"),
    expected,
  );
});
