import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { type Instance, render as inkRender } from "ink";
import { test, vi } from "vitest";
import {
  AuthManager,
  type OAuthCredentials,
} from "../../src/auth/auth-manager.js";
import { runCli } from "../../src/cli/index.js";
import {
  renderStatusApp,
  type StatusAppOptions,
} from "../../src/tui/status-app.js";

// The status screen names no Network yet: it belongs to a later slice of
// ticket 36 (switching hosts inside one session needs its own design). The
// screen's files are byte-equal to origin/main, so whatever SOKOSUMI_NETWORK
// holds, its requests, logins and token refreshes must be those of the
// unset run.

type TestStdin = PassThrough & NodeJS.ReadStream;
type TestStdout = PassThrough & NodeJS.WriteStream;

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

async function press(stdin: PassThrough, input: string): Promise<void> {
  stdin.write(input);
  stdin.emit("readable");
  await tick();
  await new Promise<void>((resolve) => setTimeout(resolve, 30));
}

function vault(refreshable: boolean): AuthManager {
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

interface Scenario {
  argv: string[];
  /** Which hosts' vaults hold a refreshable login. */
  mainnet: boolean;
  preprod: boolean;
  keys: string[];
}

// `CLI_REQUEST_DUMP_DIR=<dir>` writes every record as JSON, so the same file
// runs on a checkout of `origin/main` for a `diff -r`.
const DUMP_DIR = process.env.CLI_REQUEST_DUMP_DIR;
function dump(scenario: Scenario, network: string | undefined, value: unknown) {
  if (!DUMP_DIR) return;
  mkdirSync(DUMP_DIR, { recursive: true });
  const name = `tui-${network ?? "unset"}-${scenario.argv.join("")}-${scenario.mainnet}-${scenario.preprod}-${scenario.keys.join("").replace(/\W/g, "_")}`;
  writeFileSync(
    join(DUMP_DIR, `${name}.json`),
    `${JSON.stringify(value, null, 2)}\n`,
  );
}

const SCENARIOS: Scenario[] = [
  // Mainnet, signed out; Tab to Preprod, whose vault holds a refreshable login.
  { argv: [], mainnet: false, preprod: true, keys: ["\t", "q"] },
  // Mainnet with a refreshable login.
  { argv: [], mainnet: true, preprod: false, keys: ["q"] },
  // Mainnet signed out, then a browser sign-in.
  { argv: [], mainnet: false, preprod: false, keys: ["\r", "\r", "q"] },
  // Preprod (locked), signed out, then a browser sign-in.
  {
    argv: ["--preprod"],
    mainnet: false,
    preprod: false,
    keys: ["\r", "\r", "q"],
  },
  // Preprod (locked) with a refreshable login.
  { argv: ["--preprod"], mainnet: false, preprod: true, keys: ["q"] },
];

async function runScenario(
  scenario: Scenario,
  network: string | undefined,
): Promise<unknown> {
  const fetches: unknown[] = [];
  const logins: unknown[] = [];
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        fetches.push({
          method: init?.method ?? "GET",
          url: url.toString(),
          headers: [...new Headers(init?.headers)],
          redirect: init?.redirect ?? null,
          body: init?.body ?? null,
        });
        if (url.pathname.endsWith("/oauth2/token"))
          return Response.json({
            access_token: "fresh-access-token",
            refresh_token: "refresh-token",
            expires_in: 3600,
          });
        return Response.json({ data: [] });
      },
    );
  const stdin = new PassThrough() as TestStdin;
  Object.assign(stdin, {
    isRaw: false,
    isTTY: true,
    ref: () => stdin,
    setRawMode: () => stdin,
    unref: () => stdin,
  });
  const stdout = new PassThrough() as TestStdout;
  Object.assign(stdout, { columns: 80, isTTY: true, rows: 24 });
  let output = "";
  stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  let instance: Instance | undefined;
  const render: NonNullable<StatusAppOptions["render"]> = (node) => {
    instance = inkRender(node, {
      debug: true,
      stdin,
      stdout,
      exitOnCtrlC: false,
      patchConsole: false,
      interactive: true,
    });
    return instance;
  };
  const cli = runCli(scenario.argv, {
    env: network === undefined ? {} : { SOKOSUMI_NETWORK: network },
    authManager: vault(
      scenario.argv.includes("--preprod") ? scenario.preprod : scenario.mainnet,
    ),
    loginFn: async (options) => {
      logins.push(options);
      return new Promise<OAuthCredentials>(() => {});
    },
    interactive: true,
    tuiFn: (options) =>
      renderStatusApp({
        ...options,
        authManagerFactory: ({ targetScope }) =>
          vault(
            targetScope === "preprod" ? scenario.preprod : scenario.mainnet,
          ),
        render,
      }),
  });
  try {
    while (!output.includes("sokosumi v")) await once(stdout, "data");
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    for (const key of scenario.keys) await press(stdin, key);
    await cli;
    return { fetches, logins };
  } finally {
    instance?.unmount();
    await cli.catch(() => {});
    instance?.cleanup();
    fetchMock.mockRestore();
  }
}

test("the status screen sends the same requests, logins and token refreshes whatever SOKOSUMI_NETWORK holds", async () => {
  for (const scenario of SCENARIOS) {
    const unset = (await runScenario(scenario, undefined)) as {
      fetches: unknown[];
      logins: unknown[];
    };
    dump(scenario, undefined, unset);
    assert.ok(
      unset.fetches.length + unset.logins.length > 0,
      `${scenario.argv.join(" ")} ${scenario.keys.join(",")} recorded nothing`,
    );
    for (const network of ["mainnet", "preprod", "bogus"]) {
      const set = await runScenario(scenario, network);
      dump(scenario, network, set);
      assert.deepEqual(
        set,
        unset,
        `${scenario.argv.join(" ")} ${scenario.keys.join(",")} with ${network}`,
      );
    }
  }
}, 60_000);
