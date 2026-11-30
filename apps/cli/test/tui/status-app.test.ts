import assert from "node:assert/strict";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { type Instance, render as inkRender } from "ink";
import { test, vi } from "vitest";
import packageJson from "../../package.json" with { type: "json" };
import type { CoreHttpClient } from "../../src/api/http-client.js";
import {
  AuthManager,
  type OAuthCredentials,
} from "../../src/auth/auth-manager.js";
import {
  assertApiKeyTarget,
  type CliTargetConfig,
  MAINNET_API_URL,
  PREPROD_API_URL,
} from "../../src/auth/config.js";
import {
  type BrowserLoginOptions,
  DEFAULT_OAUTH_REDIRECT_PATH,
  DEFAULT_OAUTH_REDIRECT_PORT,
  OAUTH_LOOPBACK_HOST,
} from "../../src/auth/oauth.js";
import { runCli } from "../../src/cli/index.js";
import { CLI_VERSION } from "../../src/cli/metadata.js";
import { redactErrorMessage } from "../../src/error-redaction.js";
import {
  apiKeyCreationHint,
  apiKeyPrefixHint,
  buildSignInMenuItems,
  oauthCallbackDisplayUri,
  renderStatusApp,
  type StatusAppOptions,
} from "../../src/tui/status-app.js";
import {
  canToggleSignInNetwork,
  displayTargetLabel,
  isNetworkSelectionLocked,
  nextSignInNetworkConfig,
  resolveHostedTargetConfig,
  resolveStatusCoreClient,
  toggleHostedTarget,
} from "../../src/tui/status-network.js";
import {
  formatVendorReviewLine,
  formatWorkspaceReviewLine,
  vendorMembershipCaption,
  workspaceMembershipCaption,
} from "../../src/tui/status-review.js";

test("TUI display values derive from package, config, and OAuth sources", () => {
  assert.equal(CLI_VERSION, packageJson.version);
  assert.equal(apiKeyPrefixHint(), "soko_mainnet_… / soko_preprod_…");
  assert.equal(
    apiKeyCreationHint({
      SOKOSUMI_WEB_URL: "https://user:secret@example.test///",
    }),
    "Create one at https://example.test/developer/api-keys.",
  );
  assert.equal(
    oauthCallbackDisplayUri(),
    `http://${OAUTH_LOOPBACK_HOST}:${DEFAULT_OAUTH_REDIRECT_PORT}${DEFAULT_OAUTH_REDIRECT_PATH}`,
  );
  assert.equal(
    oauthCallbackDisplayUri(53683, "custom/callback"),
    `http://${OAUTH_LOOPBACK_HOST}:53683/custom/callback`,
  );
});

test("mainnet TUI selection overrides a preprod API URL", () => {
  const config = resolveHostedTargetConfig(
    { SOKOSUMI_API_URL: "https://api.preprod.sokosumi.com" },
    "mainnet",
  );

  assert.equal(config.target, "mainnet");
  assert.equal(config.apiUrl, "https://api.sokosumi.com");
  assert.equal(config.authBaseUrl, "https://api.sokosumi.com/auth");
});

test("TUI explicit target rejects mismatched prefixed API keys", () => {
  const mainnet = resolveHostedTargetConfig({}, "mainnet");
  const preprod = resolveHostedTargetConfig({}, "preprod");

  assert.throws(
    () => assertApiKeyTarget("soko_preprod_secret", mainnet, true),
    /belongs to preprod/,
  );
  assert.doesNotThrow(() =>
    assertApiKeyTarget("soko_mainnet_secret", mainnet, true),
  );
  assert.doesNotThrow(() =>
    assertApiKeyTarget("soko_preprod_secret", preprod, true),
  );
});

test("TUI target labels sanitize API URLs", () => {
  const config: CliTargetConfig = {
    target: "custom",
    apiUrl:
      "https://user:password@example.test/api?API_KEY=secret&region=west#fragment",
    authBaseUrl: "https://example.test/auth",
    clientId: "client",
    clientSecret: "secret",
  };
  const label = displayTargetLabel(config);
  assert.equal(label, "https://example.test/api?region=west");
  assert.doesNotMatch(label, /user|password|secret|fragment/i);
});

test("sign-in menu lists auth methods only; Tab toggles network", () => {
  const items = buildSignInMenuItems();
  assert.deepEqual(
    items.map((item) => item.value),
    ["oauth", "api-key"],
  );
  assert.equal(toggleHostedTarget("mainnet"), "preprod");
  assert.equal(toggleHostedTarget("preprod"), "mainnet");
});

function stubCoreClient(): CoreHttpClient {
  return {
    get: async <T>() => ({}) as T,
    post: async <T>() => ({}) as T,
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({}) as T,
  };
}

test("status core client reuses override only while API URLs match", () => {
  const primary = stubCoreClient();
  const created = stubCoreClient();
  let createCount = 0;

  const reused = resolveStatusCoreClient({
    coreClientOverride: primary,
    selectedApiUrl: "https://api.sokosumi.com",
    configApiUrl: "https://api.sokosumi.com",
    createClient: () => {
      createCount += 1;
      return created;
    },
  });
  assert.equal(reused, primary);
  assert.equal(createCount, 0);

  const switched = resolveStatusCoreClient({
    coreClientOverride: primary,
    selectedApiUrl: "https://api.preprod.sokosumi.com",
    configApiUrl: "https://api.sokosumi.com",
    createClient: () => {
      createCount += 1;
      return created;
    },
  });
  assert.equal(switched, created);
  assert.equal(createCount, 1);

  const withoutOverride = resolveStatusCoreClient({
    selectedApiUrl: "https://api.sokosumi.com",
    configApiUrl: "https://api.sokosumi.com",
    createClient: () => {
      createCount += 1;
      return created;
    },
  });
  assert.equal(withoutOverride, created);
  assert.equal(createCount, 2);
});

test("Tab network toggle is scoped to unlocked auth-method screen", () => {
  assert.equal(
    canToggleSignInNetwork({
      route: "auth",
      screen: "auth-method",
      networkSelectionLocked: false,
      busy: false,
    }),
    true,
  );
  assert.equal(
    canToggleSignInNetwork({
      route: "auth",
      screen: "auth-method",
      networkSelectionLocked: true,
      busy: false,
    }),
    false,
  );
  assert.equal(
    canToggleSignInNetwork({
      route: "auth",
      screen: "auth-method",
      networkSelectionLocked: false,
      busy: true,
    }),
    false,
  );
  assert.equal(
    canToggleSignInNetwork({
      route: "signed-in",
      screen: "home",
      networkSelectionLocked: false,
      busy: false,
    }),
    false,
  );

  const mainnet = resolveHostedTargetConfig({}, "mainnet");
  const preprod = nextSignInNetworkConfig(mainnet, {}, undefined);
  assert.equal(preprod.target, "preprod");
});

test("env default mainnet URL does not lock TUI network selection", () => {
  const config = resolveHostedTargetConfig(
    { SOKOSUMI_API_URL: "https://api.sokosumi.com" },
    "mainnet",
  );
  assert.equal(isNetworkSelectionLocked(config, { preprod: false }), false);
  assert.equal(isNetworkSelectionLocked(config, { preprod: true }), true);
  assert.equal(
    isNetworkSelectionLocked(
      {
        target: "custom",
        apiUrl: "https://api.example.test",
        authBaseUrl: "https://api.example.test/auth",
        clientId: "client",
        clientSecret: "",
      },
      {},
    ),
    true,
  );
});

test("env SOKOSUMI_API_URL still validates mismatched API keys when network is unlocked", () => {
  const env = { SOKOSUMI_API_URL: "https://api.sokosumi.com" };
  const config = resolveHostedTargetConfig(env, "mainnet");
  const targetExplicit = Boolean(env.SOKOSUMI_API_URL);

  assert.equal(isNetworkSelectionLocked(config, {}), false);
  assert.equal(targetExplicit, true);
  assert.throws(
    () => assertApiKeyTarget("soko_preprod_secret", config, targetExplicit),
    /belongs to preprod/,
  );
  assert.doesNotThrow(() =>
    assertApiKeyTarget("soko_mainnet_secret", config, targetExplicit),
  );
});

test("TUI errors redact credential-shaped values", () => {
  assert.equal(
    redactErrorMessage(
      new Error("apiKey=soko_mainnet_secret accessToken=access-secret"),
    ),
    "apiKey: [REDACTED] accessToken: [REDACTED]",
  );
});

test("signed-in home lists Vendors and Workspaces, not a fake Register flow", async () => {
  const terminal = createTestTerminal();
  let output = "";
  terminal.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  const signedInAuthManager = new AuthManager({
    credentialStore: {
      read: () => null,
      write: (_credentials: OAuthCredentials) => {},
      clear: () => {},
    },
    apiKeyStore: {
      read: () => ({ apiKey: "soko_mainnet_test-key" }),
      write: (_credentials) => {},
      clear: () => {},
    },
  });
  let instance: Instance | undefined;
  const render: NonNullable<StatusAppOptions["render"]> = (node) => {
    const nextInstance = inkRender(node, {
      debug: true,
      stdin: terminal.stdin,
      stdout: terminal.stdout,
      exitOnCtrlC: false,
      patchConsole: false,
      interactive: true,
    });
    instance = nextInstance;
    return nextInstance;
  };
  const cliPromise = runCli([], {
    env: {},
    authManager: signedInAuthManager,
    tuiFn: (options) =>
      renderStatusApp({
        ...options,
        authManagerFactory: () => signedInAuthManager,
        render,
      }),
  });
  try {
    await waitForOutput(terminal.stdout, () => output, "Developer CLI");
    assert.match(output, /Vendors/);
    assert.match(output, /Workspaces/);
    assert.match(output, /Sign out/);
    assert.match(output, /coworkers list/);
    assert.match(output, /coworkers connect/);
    assert.match(output, /coworkers api-key/);
    assert.doesNotMatch(output, /coworkers register/);
    assert.doesNotMatch(output, /Register a Coworker/);
    assert.doesNotMatch(output, /pi-sokosumi|OpenClaw|Hermes/);
    await sendInput(terminal.stdin, "q");
    await cliPromise;
  } finally {
    instance?.unmount();
    await cliPromise;
    instance?.cleanup();
  }
});

test("Vendor and Workspace screens are read-only review lists", () => {
  assert.equal(
    vendorMembershipCaption(false),
    "Vendor memberships from Core. Review only.",
  );
  assert.equal(
    workspaceMembershipCaption(false),
    "Organization workspaces from Core. Review only.",
  );
  assert.doesNotMatch(vendorMembershipCaption(false), /Choose/);
  assert.doesNotMatch(workspaceMembershipCaption(false), /Choose|Coworker/);
  assert.equal(
    formatVendorReviewLine({
      id: "vendor-1",
      createdAt: null,
      updatedAt: null,
      name: "Acme",
      slug: "acme",
      logos: { light: null, dark: null },
      role: "admin",
    }),
    "Acme · admin · vendor-1",
  );
  assert.equal(
    formatWorkspaceReviewLine({
      organizationId: "org-1",
      createdAt: null,
      name: "Acme Org",
      slug: "acme",
      logo: null,
      role: "owner",
    }),
    "Acme Org · owner · org-1",
  );
});

test("Ink solely owns API-key input and Esc/arrow navigation", async () => {
  const terminal = createTestTerminal();
  let output = "";
  terminal.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  let instance: Instance | undefined;
  const render: NonNullable<StatusAppOptions["render"]> = (node) => {
    const nextInstance = inkRender(node, {
      debug: true,
      stdin: terminal.stdin,
      stdout: terminal.stdout,
      exitOnCtrlC: false,
      patchConsole: false,
      interactive: true,
    });
    instance = nextInstance;
    return nextInstance;
  };
  const cliPromise = runCli([], {
    env: {},
    authManager: createTestAuthManager(),
    tuiFn: (options) => renderStatusApp({ ...options, render }),
  });
  try {
    await waitForOutput(terminal.stdout, () => output, "Browser OAuth");
    assert.match(output, new RegExp(`sokosumi v${CLI_VERSION}`));
    assert.match(output, /soko_mainnet_/);
    await waitForNextImmediate();
    await sendInput(terminal.stdin, "\u001b[B");
    await sendInput(terminal.stdin, "\r");
    await waitForOutput(terminal.stdout, () => output, "Input is hidden");
    await sendInput(terminal.stdin, "q");
    await sendInput(terminal.stdin, "\r");
    await waitForOutput(terminal.stdout, () => output, "Choose API-key target");

    await sendInput(terminal.stdin, "\u001b");
    await sendInput(terminal.stdin, "\u001b[B");
    await sendInput(terminal.stdin, "\r");
    await waitForOutput(terminal.stdout, () => output, "Input is hidden");
    await sendInput(terminal.stdin, "\u001b");
    await sendInput(terminal.stdin, "q");
    await cliPromise;
  } finally {
    instance?.unmount();
    await cliPromise;
    instance?.cleanup();
  }
});

test("OAuth Escape returns to confirm and allows retry", async () => {
  const terminal = createTestTerminal();
  let output = "";
  terminal.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  let loginCalls = 0;
  let savedCredentials = 0;
  const authManager = new AuthManager({
    credentialStore: {
      read: () => null,
      write: (_credentials: OAuthCredentials) => {
        savedCredentials += 1;
      },
      clear: () => {},
    },
    apiKeyStore: {
      read: () => null,
      write: (_credentials) => {},
      clear: () => {},
    },
  });
  let instance: Instance | undefined;
  const render: NonNullable<StatusAppOptions["render"]> = (node) => {
    const nextInstance = inkRender(node, {
      debug: true,
      stdin: terminal.stdin,
      stdout: terminal.stdout,
      exitOnCtrlC: false,
      patchConsole: false,
      interactive: true,
    });
    instance = nextInstance;
    return nextInstance;
  };
  const loginResolvers: Array<(credentials: OAuthCredentials) => void> = [];
  const cliPromise = runCli([], {
    env: {},
    authManager,
    loginFn: async () => {
      loginCalls += 1;
      const deferred = createDeferred<OAuthCredentials>();
      loginResolvers.push(deferred.resolve);
      return deferred.promise;
    },
    tuiFn: (options) =>
      renderStatusApp({
        ...options,
        authManagerFactory: () => authManager,
        render,
      }),
  });
  try {
    await waitForOutput(terminal.stdout, () => output, "Browser OAuth");
    await waitForNextImmediate();
    await sendInput(terminal.stdin, "\r");
    await waitForOutput(terminal.stdout, () => output, "Open browser sign-in?");
    assert.doesNotMatch(output, /Choose OAuth target/);
    await waitForNextImmediate();
    await sendInput(terminal.stdin, "\r");
    await waitForNextImmediate();
    assert.equal(loginCalls, 1);

    await sendInput(terminal.stdin, "\u001b");
    loginResolvers[0]?.({
      authToken: "late-token",
      refreshToken: "late-refresh",
    });
    await waitForNextImmediate();
    await waitForNextImmediate();
    assert.equal(savedCredentials, 0);
    assert.doesNotMatch(output, /✓ Sign-in successful/);
    await sendInput(terminal.stdin, "\r");
    await waitForNextImmediate();
    assert.equal(loginCalls, 2);
    await sendInput(terminal.stdin, "\u0003");
    await waitForNextImmediate();
    await waitForNextImmediate();
    await sendInput(terminal.stdin, "\r");
    await waitForNextImmediate();
    assert.equal(loginCalls, 3);
    await sendInput(terminal.stdin, "q");
    await cliPromise;
  } finally {
    instance?.unmount();
    await cliPromise;
    instance?.cleanup();
  }
});

async function waitForOutput(
  stdout: PassThrough,
  getOutput: () => string,
  expected: string,
): Promise<void> {
  while (!getOutput().includes(expected)) {
    await once(stdout, "data");
  }
}

async function waitForNextImmediate(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function sendInput(stdin: PassThrough, input: string): Promise<void> {
  stdin.write(input);
  stdin.emit("readable");
  await waitForNextImmediate();
  if (input === "\u001b") {
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
  }
}

function createTestAuthManager(): AuthManager {
  return new AuthManager({
    credentialStore: {
      read: () => null,
      write: (_credentials: OAuthCredentials) => {},
      clear: () => {},
    },
    apiKeyStore: {
      read: () => null,
      write: (_credentials) => {},
      clear: () => {},
    },
  });
}

type TestStdin = PassThrough & NodeJS.ReadStream;
type TestStdout = PassThrough & NodeJS.WriteStream;

function createTestTerminal(): {
  stdin: TestStdin;
  stdout: TestStdout;
} {
  const stdin = new PassThrough() as TestStdin;
  Object.assign(stdin, {
    isRaw: false,
    isTTY: true,
    ref: () => stdin,
    setRawMode: (_mode: boolean) => stdin,
    unref: () => stdin,
  });
  const stdout = new PassThrough() as TestStdout;
  Object.assign(stdout, {
    columns: 80,
    isTTY: true,
    rows: 24,
  });
  return { stdin, stdout };
}

test("explicit preprod target skips OAuth target picker", async () => {
  const terminal = createTestTerminal();
  let output = "";
  terminal.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  let instance: Instance | undefined;
  const render: NonNullable<StatusAppOptions["render"]> = (node) => {
    const nextInstance = inkRender(node, {
      debug: true,
      stdin: terminal.stdin,
      stdout: terminal.stdout,
      exitOnCtrlC: false,
      patchConsole: false,
      interactive: true,
    });
    instance = nextInstance;
    return nextInstance;
  };
  const cliPromise = runCli(["--preprod"], {
    env: {},
    authManager: createTestAuthManager(),
    loginFn: async () => new Promise<never>(() => {}),
    tuiFn: (options) => renderStatusApp({ ...options, render }),
  });
  try {
    await waitForOutput(terminal.stdout, () => output, "Browser OAuth");
    await waitForNextImmediate();
    await sendInput(terminal.stdin, "\r");
    await waitForOutput(terminal.stdout, () => output, "Open browser sign-in?");
    assert.doesNotMatch(output, /Choose OAuth target/);
    assert.match(output, /Target: preprod/);
    await sendInput(terminal.stdin, "\t");
    await waitForNextImmediate();
    await waitForNextImmediate();
    assert.match(output, /Target: preprod/);
    assert.doesNotMatch(output, /Target: mainnet/);
    await sendInput(terminal.stdin, "q");
    await cliPromise;
  } finally {
    instance?.unmount();
    await cliPromise;
    instance?.cleanup();
  }
});

test("runCli TUI selection preserves explicit client ID", async () => {
  const terminal = createTestTerminal();
  let output = "";
  terminal.stdout.on("data", (chunk) => {
    output += String(chunk);
  });

  let instance: Instance | undefined;
  const render: NonNullable<StatusAppOptions["render"]> = (node) => {
    const nextInstance = inkRender(node, {
      debug: true,
      stdin: terminal.stdin,
      stdout: terminal.stdout,
      exitOnCtrlC: false,
      patchConsole: false,
      interactive: true,
    });
    instance = nextInstance;
    return nextInstance;
  };

  const loginRequestResolvers = createDeferred<BrowserLoginOptions>();
  const loginRequestPromise = loginRequestResolvers.promise;
  const cliPromise = runCli(
    [
      "--client-id",
      "flag-client",
      "--oauth-port",
      "53683",
      "--oauth-timeout-ms",
      "180000",
    ],
    {
      env: {
        SOKOSUMI_PREPROD_OAUTH_CLIENT_ID: "preprod-environment-client",
      },
      authManager: createTestAuthManager(),
      loginFn: async (request) => {
        loginRequestResolvers.resolve(request);
        return {
          authToken: "access-token",
          refreshToken: "refresh-token",
          expiresAt: "2030-01-01T00:00:00.000Z",
        };
      },
      tuiFn: (options) =>
        renderStatusApp({
          ...options,
          authManagerFactory: () => createTestAuthManager(),
          render,
        }),
    },
  );

  try {
    await waitForOutput(terminal.stdout, () => output, "Browser OAuth");
    await waitForNextImmediate();
    await sendInput(terminal.stdin, "\t");
    await waitForNextImmediate();
    await sendInput(terminal.stdin, "\r");
    await waitForOutput(terminal.stdout, () => output, "Open browser sign-in?");
    assert.doesNotMatch(output, /Choose OAuth target/);
    assert.match(output, /Target: preprod/);
    await waitForNextImmediate();
    await sendInput(terminal.stdin, "\r");
    await waitForOutput(terminal.stdout, () => output, "✓ Sign-in successful");
    const loginRequest = await loginRequestPromise;
    assert.match(output, /http:\/\/127\.0\.0\.1:53683\/oauth\/callback/);
    assert.equal(loginRequest.port, 53683);
    assert.equal(loginRequest.timeoutMs, 180000);
    assert.equal(loginRequest.clientId, "flag-client");
    assert.equal(
      loginRequest.authBaseUrl,
      "https://api.preprod.sokosumi.com/auth",
    );
    await sendInput(terminal.stdin, "q");

    await cliPromise;
  } finally {
    instance?.unmount();
    await cliPromise;
    instance?.cleanup();
  }
});

test("hosted TUI selection preserves an explicit client ID", () => {
  const config = resolveHostedTargetConfig(
    {
      SOKOSUMI_API_URL: "https://api.preprod.sokosumi.com",
      SOKOSUMI_MAINNET_OAUTH_CLIENT_ID: "target-client",
    },
    "mainnet",
    { clientId: "flag-client" },
  );

  assert.equal(config.clientId, "flag-client");
});

// The original SOKOSUMI_NETWORK value is resolved against the host the screen
// has selected, every time it changes, before a login or a resource read.
async function driveStatusScreen(options: {
  startHost: string;
  network: string;
  finish: (screen: {
    output: () => string;
    terminal: ReturnType<typeof createTestTerminal>;
  }) => Promise<void>;
}) {
  const terminal = createTestTerminal();
  let output = "";
  terminal.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  const requests: { host: string; network: string | null }[] = [];
  let logins = 0;
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      requests.push({
        host: new URL(String(input)).hostname,
        network: new Headers(init?.headers).get("x-sokosumi-network"),
      });
      return Response.json({ data: [] });
    });
  const manager = createTestAuthManager();
  let instance: Instance | undefined;
  const cliPromise = runCli([], {
    env: {
      SOKOSUMI_NETWORK: options.network,
      SOKOSUMI_API_URL: options.startHost,
    },
    authManager: manager,
    loginFn: async () => {
      logins += 1;
      return {
        authToken: "fixture-access",
        refreshToken: "fixture-refresh",
        expiresAt: "2035-01-01T00:00:00.000Z",
      };
    },
    tuiFn: (tuiOptions) =>
      renderStatusApp({
        ...tuiOptions,
        authManagerFactory: () => manager,
        render: (node) => {
          instance = inkRender(node, {
            debug: true,
            stdin: terminal.stdin,
            stdout: terminal.stdout,
            exitOnCtrlC: false,
            patchConsole: false,
            interactive: true,
          });
          return instance;
        },
      }),
  });
  try {
    await waitForOutput(terminal.stdout, () => output, "Browser OAuth");
    await waitForNextImmediate();
    await sendInput(terminal.stdin, "\t");
    await waitForNextImmediate();
    await sendInput(terminal.stdin, "\r");
    await waitForOutput(terminal.stdout, () => output, "Open browser sign-in?");
    await waitForNextImmediate();
    await sendInput(terminal.stdin, "\r");
    await options.finish({ output: () => output, terminal });
    await sendInput(terminal.stdin, "q");
    await cliPromise;
  } finally {
    instance?.unmount();
    await cliPromise;
    instance?.cleanup();
    fetchSpy.mockRestore();
  }
  return { requests, logins: () => logins, output };
}

test("a host changed with Tab names the original Network on the new host", async () => {
  const { requests } = await driveStatusScreen({
    startHost: PREPROD_API_URL,
    network: "preprod",
    finish: async ({ output, terminal }) => {
      await waitForOutput(terminal.stdout, output, "Developer CLI");
      await waitForNextImmediate();
      await sendInput(terminal.stdin, "\r");
      await waitForOutput(terminal.stdout, output, "No vendors found.");
    },
  });
  assert.ok(requests.length > 0);
  assert.deepEqual(
    requests,
    requests.map(() => ({ host: "api.sokosumi.com", network: "preprod" })),
  );
});

test("a host changed with Tab onto the old Preprod host refuses mainnet before a login or a read", async () => {
  const { requests, logins } = await driveStatusScreen({
    startHost: MAINNET_API_URL,
    network: "mainnet",
    finish: async ({ output, terminal }) => {
      await waitForOutput(
        terminal.stdout,
        output,
        "contradicts the Preprod host",
      );
    },
  });
  assert.deepEqual(requests, []);
  assert.equal(logins(), 0);
});
