import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";

import { AuthManager } from "../../src/auth/auth-manager.js";
import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  bootstrapCliSession,
  createSessionAuthManager,
  requireAuthenticatedSession,
  resolveInitialAuth,
  selectBootRoute,
} from "../../src/auth/bootstrap.js";
import {
  MAINNET_API_URL,
  PREPROD_API_URL,
  resolveTargetScope,
} from "../../src/auth/config.js";
import { CliError } from "../../src/cli/errors.js";

function memoryAuthManager(): AuthManager {
  return new AuthManager({
    credentialStore: {
      read: () => null,
      write: () => {},
      clear: () => {},
    },
    apiKeyStore: {
      read: () => null,
      write: () => {},
      clear: () => {},
    },
  });
}

const MAINNET_CONFIG = {
  target: "mainnet" as const,
  apiUrl: MAINNET_API_URL,
  authBaseUrl: `${MAINNET_API_URL}/auth`,
  clientId: "mainnet-client",
  clientSecret: "",
};

test("selectBootRoute waits until auth resolves", () => {
  assert.equal(
    selectBootRoute({ authResolved: false, hasAuth: false }),
    "boot",
  );
  assert.equal(selectBootRoute({ authResolved: false, hasAuth: true }), "boot");
});

test("selectBootRoute shows auth or signed-in after resolve", () => {
  assert.equal(selectBootRoute({ authResolved: true, hasAuth: false }), "auth");
  assert.equal(
    selectBootRoute({ authResolved: true, hasAuth: true }),
    "signed-in",
  );
});

test("resolves API-key status without exposing the key", async () => {
  const result = await resolveInitialAuth({
    authManager: {
      getApiKeyCredentials: () => null,
      getAuthTokenAsync: async () => "soko_mainnet_secret",
      getAuthMethod: () => "api-key",
      getCredentials: () => null,
    },
    config: {
      target: "mainnet",
      apiUrl: "https://api.sokosumi.com",
      authBaseUrl: "https://api.sokosumi.com/auth",
      clientId: "mainnet-client",
      clientSecret: "",
    },
    environment: { SOKOSUMI_API_KEY: "soko_mainnet_secret" },
  });

  assert.deepEqual(result, {
    authenticated: true,
    authMethod: "api-key",
    expiresAt: null,
  });
});

test("rejects a target-coded key for the wrong target", async () => {
  await assert.rejects(
    resolveInitialAuth({
      authManager: {
        getApiKeyCredentials: () => null,
        getAuthTokenAsync: async () => "soko_preprod_secret",
        getAuthMethod: () => "api-key",
        getCredentials: () => null,
      },
      config: {
        target: "mainnet",
        apiUrl: "https://api.sokosumi.com",
        authBaseUrl: "https://api.sokosumi.com/auth",
        clientId: "mainnet-client",
        clientSecret: "",
      },
      environment: { SOKOSUMI_API_KEY: "soko_preprod_secret" },
    }),
    /selected target is mainnet/,
  );
});

test("rejects a hosted API key for an explicit custom target", async () => {
  await assert.rejects(
    resolveInitialAuth({
      authManager: {
        getApiKeyCredentials: () => null,
        getAuthTokenAsync: async () => "soko_mainnet_secret",
        getAuthMethod: () => "api-key",
        getCredentials: () => null,
      },
      config: {
        target: "custom",
        apiUrl: "https://api.example.test",
        authBaseUrl: "https://api.example.test/auth",
        clientId: "custom-client",
        clientSecret: "",
      },
      environment: { SOKOSUMI_API_KEY: "soko_mainnet_secret" },
      targetExplicit: true,
    }),
    /explicit target is custom/,
  );
});

test("rejects coworker API keys before the auth manager calls Core", async () => {
  let authTokenCalls = 0;
  await assert.rejects(
    resolveInitialAuth({
      authManager: {
        getApiKeyCredentials: () => null,
        getAuthTokenAsync: async () => {
          authTokenCalls += 1;
          return "coworker_secret";
        },
        getAuthMethod: () => "api-key",
        getCredentials: () => null,
      },
      config: {
        target: "custom",
        apiUrl: "https://api.example.test",
        authBaseUrl: "https://api.example.test/auth",
        clientId: "custom-client",
        clientSecret: "",
      },
      environment: { SOKOSUMI_API_KEY: "coworker_secret" },
      targetExplicit: true,
    }),
    /Coworker API keys are not supported by the CLI/,
  );
  assert.equal(authTokenCalls, 0);
});

test("rejects an untagged environment API key without an explicit target", async () => {
  await assert.rejects(
    resolveInitialAuth({
      authManager: {
        getApiKeyCredentials: () => null,
        getAuthTokenAsync: async () => "legacy_secret",
        getAuthMethod: () => "api-key",
        getCredentials: () => null,
      },
      config: {
        target: "mainnet",
        apiUrl: "https://api.sokosumi.com",
        authBaseUrl: "https://api.sokosumi.com/auth",
        clientId: "mainnet-client",
        clientSecret: "",
      },
      environment: { SOKOSUMI_API_KEY: "legacy_secret" },
    }),
    /Legacy API keys need an explicit target/,
  );
});

test("rejects an untagged stored API key without an explicit target", async () => {
  await assert.rejects(
    resolveInitialAuth({
      authManager: {
        getApiKeyCredentials: () => ({ apiKey: "legacy_secret" }),
        getAuthTokenAsync: async () => "legacy_secret",
        getAuthMethod: () => "api-key",
        getCredentials: () => null,
      },
      config: {
        target: "mainnet",
        apiUrl: "https://api.sokosumi.com",
        authBaseUrl: "https://api.sokosumi.com/auth",
        clientId: "mainnet-client",
        clientSecret: "",
      },
      environment: {},
    }),
    /Legacy API keys need an explicit target/,
  );
});

test("accepts an untagged environment API key with an explicit target", async () => {
  const result = await resolveInitialAuth({
    authManager: {
      getApiKeyCredentials: () => null,
      getAuthTokenAsync: async () => "legacy_secret",
      getAuthMethod: () => "api-key",
      getCredentials: () => null,
    },
    config: {
      target: "mainnet",
      apiUrl: "https://api.sokosumi.com",
      authBaseUrl: "https://api.sokosumi.com/auth",
      clientId: "mainnet-client",
      clientSecret: "",
    },
    environment: { SOKOSUMI_API_KEY: "legacy_secret" },
    targetExplicit: true,
  });

  assert.deepEqual(result, {
    authenticated: true,
    authMethod: "api-key",
    expiresAt: null,
  });
});

test("bootstrapCliSession infers preprod from a target-coded API key", () => {
  const session = bootstrapCliSession({
    environment: { SOKOSUMI_API_KEY: "soko_preprod_secret" },
    loadFiles: false,
    authManager: memoryAuthManager(),
  });
  assert.equal(session.config.target, "preprod");
  assert.equal(session.config.apiUrl, PREPROD_API_URL);
  assert.equal(session.targetExplicit, false);
});

test("Coworker registration can default to Preprod without changing other commands", () => {
  const registration = bootstrapCliSession({
    environment: {},
    loadFiles: false,
    preprodDefault: true,
    authManager: memoryAuthManager(),
  });
  const otherCommand = bootstrapCliSession({
    environment: {},
    loadFiles: false,
    authManager: memoryAuthManager(),
  });

  assert.equal(registration.config.target, "preprod");
  assert.equal(registration.targetExplicit, false);
  assert.equal(otherCommand.config.target, "mainnet");
});

test("explicit network settings override the Coworker Preprod default", () => {
  const apiUrl = bootstrapCliSession({
    environment: { SOKOSUMI_API_URL: MAINNET_API_URL },
    loadFiles: false,
    preprodDefault: true,
    authManager: memoryAuthManager(),
  });
  const apiKey = bootstrapCliSession({
    environment: { SOKOSUMI_API_KEY: "soko_mainnet_secret" },
    loadFiles: false,
    preprodDefault: true,
    authManager: memoryAuthManager(),
  });

  assert.equal(apiUrl.config.target, "mainnet");
  assert.equal(apiKey.config.target, "mainnet");
});

test("bootstrapCliSession keeps an explicit API URL over API-key inference", () => {
  const session = bootstrapCliSession({
    environment: {
      SOKOSUMI_API_URL: "https://api.example.test",
      SOKOSUMI_API_KEY: "soko_preprod_secret",
    },
    loadFiles: false,
    authManager: memoryAuthManager(),
  });
  assert.equal(session.config.target, "custom");
  assert.equal(session.config.apiUrl, "https://api.example.test");
  assert.equal(session.targetExplicit, true);
});

test("bootstrapCliSession applies preprod and apiUrl the same for TUI and headless", () => {
  const preprod = bootstrapCliSession({
    environment: {},
    loadFiles: false,
    preprod: true,
    authManager: memoryAuthManager(),
  });
  assert.equal(preprod.config.target, "preprod");
  assert.equal(preprod.env.SOKOSUMI_API_URL, PREPROD_API_URL);
  assert.equal(preprod.targetExplicit, true);

  const custom = bootstrapCliSession({
    environment: {},
    loadFiles: false,
    preprod: true,
    apiUrl: "https://api.example.test",
    authManager: memoryAuthManager(),
  });
  assert.equal(custom.config.target, "custom");
  assert.equal(custom.config.apiUrl, "https://api.example.test");
  assert.equal(custom.targetExplicit, true);
});

test("createSessionAuthManager reuses an injected manager", () => {
  const injected = memoryAuthManager();
  let factoryCalls = 0;
  const result = createSessionAuthManager({
    config: MAINNET_CONFIG,
    environment: {},
    authManager: injected,
    authManagerFactory: () => {
      factoryCalls += 1;
      return memoryAuthManager();
    },
  });
  assert.equal(result, injected);
  assert.equal(factoryCalls, 0);
});

test("createSessionAuthManager uses the factory when no manager is injected", () => {
  const created = memoryAuthManager();
  let factoryCalls = 0;
  const result = createSessionAuthManager({
    config: MAINNET_CONFIG,
    environment: {},
    authManagerFactory: (options) => {
      factoryCalls += 1;
      assert.equal(options.targetScope, "mainnet");
      assert.equal(options.clientId, MAINNET_CONFIG.clientId);
      return created;
    },
  });
  assert.equal(result, created);
  assert.equal(factoryCalls, 1);
});

test("requireAuthenticatedSession rejects before Core when unsigned-in", async () => {
  await assert.rejects(
    requireAuthenticatedSession({
      authManager: {
        getApiKeyCredentials: () => null,
        getAuthTokenAsync: async () => null,
        getAuthMethod: () => null,
        getCredentials: () => null,
      },
      config: MAINNET_CONFIG,
      env: {},
      targetExplicit: true,
    }),
    (error: unknown) => {
      assert.ok(error instanceof CliError);
      assert.equal(error.code, "AUTH_REQUIRED");
      assert.equal(error.message, AUTHENTICATION_REQUIRED_MESSAGE);
      return true;
    },
  );
});

test("requireAuthenticatedSession names the client id for an unknown custom host", async () => {
  await assert.rejects(
    requireAuthenticatedSession({
      authManager: {
        getApiKeyCredentials: () => null,
        getAuthTokenAsync: async () => null,
        getAuthMethod: () => null,
        getCredentials: () => null,
      },
      config: {
        target: "custom",
        apiUrl: "https://core.example.test",
        authBaseUrl: "https://core.example.test/auth",
        clientId: "",
        clientSecret: "",
      },
      env: {},
      targetExplicit: true,
    }),
    (error: unknown) => {
      assert.ok(error instanceof CliError);
      assert.equal(error.code, "AUTH_REQUIRED");
      assert.match(
        error.message,
        /sokosumi --api-url https:\/\/core\.example\.test --client-id <id> auth login/,
      );
      assert.match(error.message, /SOKOSUMI_OAUTH_CLIENT_ID/);
      return true;
    },
  );
});

test("requireAuthenticatedSession returns the resolved auth state", async () => {
  const auth = await requireAuthenticatedSession({
    authManager: {
      getApiKeyCredentials: () => null,
      getAuthTokenAsync: async () => "access-token",
      getAuthMethod: () => "oauth",
      getCredentials: () => ({ expiresAt: "2030-01-01T00:00:00.000Z" }),
    },
    config: MAINNET_CONFIG,
    env: {},
    targetExplicit: true,
  });
  assert.deepEqual(auth, {
    authenticated: true,
    authMethod: "oauth",
    expiresAt: "2030-01-01T00:00:00.000Z",
  });
});

test("an environment token never reads the OS vault", async () => {
  const vaultRead = () => {
    throw new Error("OS vault read would show a keychain prompt");
  };
  const vault = { read: vaultRead, write: () => {}, clear: () => {} };
  for (const environment of [
    { SOKOSUMI_API_KEY: "soko_mainnet_secret" },
    { SOKOSUMI_AUTH_TOKEN: "oauth-access-token" },
  ]) {
    const result = await resolveInitialAuth({
      authManager: new AuthManager({
        credentialStore: vault,
        apiKeyStore: vault,
        environment,
      }),
      config: MAINNET_CONFIG,
      environment,
    });
    assert.equal(result.authenticated, true);
  }
});

test("usable OAuth still rejects a stored key that requests could fall back to", async () => {
  await assert.rejects(
    resolveInitialAuth({
      authManager: new AuthManager({
        credentialStore: {
          read: () => ({
            authToken: "oauth-access-token",
            expiresAt: "2999-01-01T00:00:00.000Z",
          }),
          write: () => {},
          clear: () => {},
        },
        apiKeyStore: {
          read: () => ({ apiKey: "legacy_secret" }),
          write: () => {},
          clear: () => {},
        },
        environment: {},
      }),
      config: MAINNET_CONFIG,
      environment: {},
    }),
    /Legacy API keys need an explicit target/,
  );
});

function sessionNetwork(
  environment: Record<string, string | undefined>,
  options: { preprod?: boolean; apiUrl?: string } = {},
) {
  return bootstrapCliSession({
    environment,
    loadFiles: false,
    authManager: memoryAuthManager(),
    ...options,
  }).network;
}

test("session.network is unset without SOKOSUMI_NETWORK, on every host", () => {
  assert.equal(sessionNetwork({}), undefined);
  assert.equal(sessionNetwork({ SOKOSUMI_NETWORK: "" }), undefined);
  assert.equal(sessionNetwork({}, { preprod: true }), undefined);
  assert.equal(
    sessionNetwork({}, { apiUrl: "https://core.example.test" }),
    undefined,
  );
});

test("session.network names the Network of SOKOSUMI_NETWORK on the one host", () => {
  assert.equal(sessionNetwork({ SOKOSUMI_NETWORK: "preprod" }), "preprod");
  assert.equal(sessionNetwork({ SOKOSUMI_NETWORK: "mainnet" }), "mainnet");
  assert.equal(
    sessionNetwork(
      { SOKOSUMI_NETWORK: "preprod" },
      { apiUrl: "https://core.example.test" },
    ),
    "preprod",
  );
});

test("session.network is unset on the old Preprod host, by flag, key prefix or URL", () => {
  assert.equal(
    sessionNetwork({ SOKOSUMI_NETWORK: "preprod" }, { preprod: true }),
    undefined,
  );
  assert.equal(
    sessionNetwork({
      SOKOSUMI_NETWORK: "preprod",
      SOKOSUMI_API_KEY: "soko_preprod_key",
    }),
    undefined,
  );
  assert.equal(
    sessionNetwork({
      SOKOSUMI_NETWORK: "preprod",
      SOKOSUMI_API_URL: PREPROD_API_URL,
    }),
    undefined,
  );
});

test("mainnet with --preprod throws before an auth manager is created", () => {
  let created = 0;
  assert.throws(
    () =>
      bootstrapCliSession({
        environment: { SOKOSUMI_NETWORK: "mainnet" },
        loadFiles: false,
        preprod: true,
        authManagerFactory: () => {
          created += 1;
          return memoryAuthManager();
        },
      }),
    (error) =>
      error instanceof CliError &&
      error.code === "VALIDATION" &&
      error.message ===
        "SOKOSUMI_NETWORK=mainnet contradicts the Preprod host. Remove --preprod or the variable.",
  );
  assert.equal(created, 0);
});

test("an invalid SOKOSUMI_NETWORK throws before an auth manager is created", () => {
  let created = 0;
  assert.throws(
    () =>
      bootstrapCliSession({
        environment: { SOKOSUMI_NETWORK: "Preprod" },
        loadFiles: false,
        authManagerFactory: () => {
          created += 1;
          return memoryAuthManager();
        },
      }),
    (error) =>
      error instanceof CliError &&
      error.code === "VALIDATION" &&
      error.message === "SOKOSUMI_NETWORK must be mainnet or preprod.",
  );
  assert.equal(created, 0);
});

test("SOKOSUMI_NETWORK does not change the target, host or credential scope", () => {
  const scopes: string[] = [];
  const configs = [{}, { SOKOSUMI_NETWORK: "preprod" }].map((environment) => {
    const session = bootstrapCliSession({
      environment,
      loadFiles: false,
      authManagerFactory: ({ targetScope }) => {
        scopes.push(targetScope);
        return memoryAuthManager();
      },
    });
    return { config: session.config, explicit: session.targetExplicit };
  });
  assert.deepEqual(configs[0], configs[1]);
  assert.deepEqual(scopes, ["mainnet", "mainnet"]);
});

// The old Preprod host is told by the parsed origin of the destination. The
// target label, the configured URL and the credential scope stay as they were.
for (const spelling of [
  "https://api.preprod.sokosumi.com:443",
  "https://API.Preprod.Sokosumi.com",
  "https://api.preprod.sokosumi.com/",
]) {
  test(`${spelling} is the old Preprod host for the Network, and nothing else changes`, () => {
    const scopes: string[] = [];
    const session = (environment: Record<string, string>) =>
      bootstrapCliSession({
        environment,
        loadFiles: false,
        apiUrl: spelling,
        authManagerFactory: ({ targetScope }) => {
          scopes.push(targetScope);
          return memoryAuthManager();
        },
      });
    const plain = session({});
    const named = session({ SOKOSUMI_NETWORK: "preprod" });
    assert.equal(named.network, undefined);
    assert.deepEqual(named.config, plain.config);
    assert.equal(scopes[0], scopes[1]);
    const written = spelling.replace(/\/$/, "");
    assert.equal(plain.config.apiUrl, written);
    assert.equal(
      scopes[0],
      resolveTargetScope(plain.config.target, plain.config.apiUrl),
    );
    assert.throws(
      () => session({ SOKOSUMI_NETWORK: "mainnet" }),
      (error) =>
        error instanceof CliError &&
        error.message ===
          "SOKOSUMI_NETWORK=mainnet contradicts the Preprod host. Remove --preprod or the variable.",
    );
  });
}

test("a host flag silences the notice about an ignored .env host", () => {
  const cwd = mkdtempSync(join(tmpdir(), "sokosumi-cli-bootstrap-"));
  writeFileSync(
    join(cwd, ".env"),
    "SOKOSUMI_API_URL=https://cwd.example.test\nSOKOSUMI_AUTH_URL=https://cwd.example.test/auth",
  );
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    for (const flags of [
      {
        apiUrl: "https://api.example.test",
        authUrl: "https://auth.example.test",
      },
      { preprod: true, authUrl: "https://auth.example.test" },
    ]) {
      const session = bootstrapCliSession({
        ...flags,
        environment: {},
        authManager: memoryAuthManager(),
      });
      assert.equal(session.config.apiUrl, flags.apiUrl ?? PREPROD_API_URL);
    }
    assert.deepEqual(stderr.mock.calls, []);
  } finally {
    vi.restoreAllMocks();
    rmSync(cwd, { recursive: true, force: true });
  }
});
