import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test, vi } from "vitest";

import { AuthManager } from "../../src/auth/auth-manager.js";
import { PREPROD_API_URL } from "../../src/auth/config.js";
import { CLI_COMMAND_CATALOG } from "../../src/cli/commands/catalog.js";
import { classifyError } from "../../src/cli/errors.js";
import { parseArgv, runCli } from "../../src/cli/index.js";
import {
  CLI_SURFACE_FIXTURES,
  type CliSurfaceFixture,
  core,
} from "./agent-surface.fixtures.js";

const NETWORK_HEADER = "x-sokosumi-network";
const PREPROD_ORIGIN = new URL(PREPROD_API_URL).origin;

/** Catalog commands that never send a request to Core, each with its reason. */
const NEVER_REACH_CORE: Readonly<Record<string, string>> = {
  skills: "prints the bundled skill list",
  "skills path": "prints a local path",
  version: "prints the package version",
  update: "asks the package registry, never Core",
  "config set": "writes a home preference",
  "auth login": "OAuth requests only, which never carry the header (row 8)",
  "auth logout": "clears the local credential store",
};

/**
 * Catalog commands that reach Core but have no manifest row, so no surface
 * fixture. They send through the same clients as the rest (`getCoreClient`,
 * `createCoworkerHttpClient`); this slice does not prove them one by one.
 */
const REACH_CORE_WITHOUT_FIXTURE: Readonly<Record<string, string>> = {
  discover: "reads Core through getCoreClient",
  "auth status": "reads the stored login, and Core when signed in",
  "coworkers provision": "bespoke handler on the old Preprod host by default",
  "runtime key-import": "Coworker runtime client",
  "runtime start": "Coworker runtime client",
  "runtime complete": "Coworker runtime client",
  "runtime run": "Coworker runtime client",
  "runtime receipt": "Coworker runtime client",
  "tasks relink": "bespoke handler through getCoreClient",
  "tasks subtasks": "bespoke handler through getCoreClient",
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
        !(command in REACH_CORE_WITHOUT_FIXTURE),
    );
    assert.deepEqual(unlisted, []);
    assert.deepEqual(
      [
        ...Object.keys(NEVER_REACH_CORE),
        ...Object.keys(REACH_CORE_WITHOUT_FIXTURE),
      ].filter((command) => covered.has(command)),
      [],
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

  // `runtime *` commands return from `runCli` before the session is built:
  // they use the Coworker client, never name a Network, and a value they
  // ignore must not stop a Coworker's events or usage report.
  const isRuntime = (fixture: CliSurfaceFixture) =>
    fixture.argv[0] === "runtime";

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

  test("an invalid value stops the help of a command", async () => {
    const { requests, error } = await run(
      ["agents", "input-schema", "--help"],
      { env: { SOKOSUMI_NETWORK: "bogus" } },
    );
    assert.deepEqual(requests, []);
    assert.equal(
      error?.message,
      "SOKOSUMI_NETWORK must be mainnet or preprod.",
    );
    assert.equal(classifyError(error).exitCode, 2);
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
  for (const argv of DUMPED_COMMANDS) {
    const { requests, error, stdout } = await run(argv);
    write(`command-${argv.join("-")}`, {
      argv,
      requests,
      stdout,
      error: error?.message ?? null,
    });
  }
});
