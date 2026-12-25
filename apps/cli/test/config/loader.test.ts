import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { resolveCliConfig, sanitizeApiUrl } from "../../src/auth/config.js";
import { loadCliEnvironment } from "../../src/config/loader.js";

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "sokosumi-cli-config-"));
  const cwd = join(root, "cwd");
  const homeDir = join(root, "home");
  const packageRoot = join(root, "package");
  for (const directory of [
    cwd,
    homeDir,
    join(homeDir, ".sokosumi"),
    packageRoot,
  ]) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, ".keep"), "", { flag: "w" });
  }
  return { root, cwd, homeDir, packageRoot };
}

test("merges local env, home preferences, and explicit environment in order", () => {
  const fixture = createFixture();
  try {
    writeFileSync(
      join(fixture.packageRoot, ".env"),
      [
        "SOKOSUMI_API_URL=https://package.example.test",
        "SOKOSUMI_MAINNET_OAUTH_CLIENT_ID=package-client",
      ].join("\n"),
    );
    writeFileSync(
      join(fixture.cwd, ".env"),
      [
        "SOKOSUMI_API_URL=https://cwd.example.test",
        "SOKOSUMI_PREPROD_OAUTH_CLIENT_ID=cwd-client",
      ].join("\n"),
    );
    writeFileSync(
      join(fixture.homeDir, ".sokosumi", "config.json"),
      JSON.stringify({
        apiUrl: "https://home.example.test",
        mainnetOAuthClientId: "home-mainnet-client",
        preprodOAuthClientId: "home-preprod-client",
      }),
    );

    const environment = loadCliEnvironment({
      cwd: fixture.cwd,
      homeDir: fixture.homeDir,
      packageRoot: fixture.packageRoot,
      environment: { SOKOSUMI_API_URL: "https://explicit.example.test" },
    });

    assert.equal(environment.SOKOSUMI_API_URL, "https://explicit.example.test");
    assert.equal(
      environment.SOKOSUMI_MAINNET_OAUTH_CLIENT_ID,
      "home-mainnet-client",
    );
    assert.equal(
      environment.SOKOSUMI_PREPROD_OAUTH_CLIENT_ID,
      "home-preprod-client",
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("ignores credentials in local dotenv while retaining explicit environment credentials", () => {
  const fixture = createFixture();
  try {
    writeFileSync(
      join(fixture.packageRoot, ".env"),
      [
        "SOKOSUMI_API_URL=https://package.example.test",
        "SOKOSUMI_API_KEY=package-api-key",
        "SOKOSUMI_AUTH_TOKEN=package-auth-token",
        "SOKOSUMI_ACCESS_TOKEN=package-access-token",
        "SOKOSUMI_REFRESH_TOKEN=package-refresh-token",
        "SOKOSUMI_OAUTH_CLIENT_SECRET=package-client-secret",
        "SOKOSUMI_OAUTH_ACCESS_TOKEN=package-oauth-access-token",
        "SOKOSUMI_OAUTH_REFRESH_TOKEN=package-oauth-refresh-token",
        "API_KEY=package-api-key-alias",
        "CLIENT_SECRET=package-client-secret-alias",
      ].join("\n"),
    );
    writeFileSync(
      join(fixture.cwd, ".env"),
      [
        "SOKOSUMI_API_URL=https://cwd.example.test",
        "SOKOSUMI_API_KEY=cwd-api-key",
        "SOKOSUMI_AUTH_TOKEN=cwd-auth-token",
        "SOKOSUMI_ACCESS_TOKEN=cwd-access-token",
        "SOKOSUMI_REFRESH_TOKEN=cwd-refresh-token",
        "SOKOSUMI_OAUTH_CLIENT_SECRET=cwd-client-secret",
        "SOKOSUMI_OAUTH_ACCESS_TOKEN=cwd-oauth-access-token",
        "SOKOSUMI_OAUTH_REFRESH_TOKEN=cwd-oauth-refresh-token",
        "AUTH_TOKEN=cwd-auth-token-alias",
        "REFRESH_TOKEN=cwd-refresh-token-alias",
      ].join("\n"),
    );

    const dotenvEnvironment = loadCliEnvironment({
      cwd: fixture.cwd,
      homeDir: fixture.homeDir,
      packageRoot: fixture.packageRoot,
      environment: {},
    });
    assert.equal(dotenvEnvironment.SOKOSUMI_API_KEY, undefined);

    const environment = loadCliEnvironment({
      cwd: fixture.cwd,
      homeDir: fixture.homeDir,
      packageRoot: fixture.packageRoot,
      environment: { SOKOSUMI_API_KEY: "explicit-api-key" },
    });

    assert.equal(environment.SOKOSUMI_API_URL, "https://package.example.test");
    assert.equal(environment.SOKOSUMI_API_KEY, "explicit-api-key");
    for (const key of [
      "SOKOSUMI_AUTH_TOKEN",
      "SOKOSUMI_ACCESS_TOKEN",
      "SOKOSUMI_REFRESH_TOKEN",
      "SOKOSUMI_OAUTH_CLIENT_SECRET",
      "SOKOSUMI_OAUTH_ACCESS_TOKEN",
      "SOKOSUMI_OAUTH_REFRESH_TOKEN",
      "API_KEY",
      "CLIENT_SECRET",
      "AUTH_TOKEN",
      "REFRESH_TOKEN",
    ]) {
      assert.equal(
        environment[key],
        undefined,
        `${key} must not load from dotenv`,
      );
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("hosted OAuth resolves legacy web auth proxy to Core auth", () => {
  const fixture = createFixture();
  try {
    writeFileSync(
      join(fixture.homeDir, ".sokosumi", "config.json"),
      JSON.stringify({
        apiUrl: "https://api.sokosumi.com",
        authUrl: "https://app.sokosumi.com/api/auth",
      }),
    );

    const environment = loadCliEnvironment({
      cwd: fixture.cwd,
      homeDir: fixture.homeDir,
      packageRoot: fixture.packageRoot,
      environment: {},
    });

    const mainnetConfig = resolveCliConfig({ env: environment });
    assert.equal(mainnetConfig.authBaseUrl, "https://api.sokosumi.com/auth");

    const preprodConfig = resolveCliConfig({ env: environment, preprod: true });
    assert.equal(preprodConfig.target, "preprod");
    assert.equal(
      preprodConfig.authBaseUrl,
      "https://api.preprod.sokosumi.com/auth",
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("hosted OAuth derives auth base from selected target", () => {
  const fixture = createFixture();
  try {
    writeFileSync(
      join(fixture.homeDir, ".sokosumi", "config.json"),
      JSON.stringify({
        apiUrl: "https://api.sokosumi.com",
        authUrl: "https://api.sokosumi.com/auth",
      }),
    );

    const environment = loadCliEnvironment({
      cwd: fixture.cwd,
      homeDir: fixture.homeDir,
      packageRoot: fixture.packageRoot,
      environment: {},
    });

    const preprodConfig = resolveCliConfig({
      env: environment,
      preprod: true,
    });
    assert.equal(
      preprodConfig.authBaseUrl,
      "https://api.preprod.sokosumi.com/auth",
    );

    const customConfig = resolveCliConfig({
      env: environment,
      apiUrl: "https://api.example.test",
      authBaseUrl: "https://auth.example.test",
    });
    assert.equal(customConfig.authBaseUrl, "https://auth.example.test");
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("custom target does not fall back to sokosumi_cli client id", () => {
  const config = resolveCliConfig({
    env: { SOKOSUMI_API_URL: "https://api.example.test" },
  });
  assert.equal(config.clientId, "");
  assert.equal(config.authBaseUrl, "https://api.example.test/auth");
});

test("canonical API URL sanitizer removes standalone key credentials", () => {
  const apiUrl =
    "https://user:password@host/api?API_KEY=secret&key=key-value&access_key=access-value&region=west&monkey=banana#fragment";

  assert.equal(
    sanitizeApiUrl(apiUrl),
    "https://host/api?region=west&monkey=banana",
  );
  assert.doesNotMatch(
    sanitizeApiUrl(apiUrl),
    /user|password|secret|key-value|access-value|fragment/i,
  );
});

test("does not load secret fields from the home config file", () => {
  const fixture = createFixture();
  try {
    writeFileSync(
      join(fixture.homeDir, ".sokosumi", "config.json"),
      JSON.stringify({
        apiKey: "soko_mainnet_secret",
        authToken: "oauth-secret",
        refreshToken: "refresh-secret",
        mainnetOAuthClientId: "public-client",
      }),
    );

    const environment = loadCliEnvironment({
      cwd: fixture.cwd,
      homeDir: fixture.homeDir,
      packageRoot: fixture.packageRoot,
      environment: {},
    });

    assert.equal(environment.SOKOSUMI_MAINNET_OAUTH_CLIENT_ID, "public-client");
    assert.equal(environment.SOKOSUMI_API_KEY, undefined);
    assert.equal(environment.SOKOSUMI_AUTH_TOKEN, undefined);
    assert.equal(environment.SOKOSUMI_REFRESH_TOKEN, undefined);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("can skip file loading for deterministic command tests", () => {
  const fixture = createFixture();
  try {
    writeFileSync(
      join(fixture.homeDir, ".sokosumi", "config.json"),
      JSON.stringify({ mainnetOAuthClientId: "home-client" }),
    );
    const environment = loadCliEnvironment({
      cwd: fixture.cwd,
      homeDir: fixture.homeDir,
      packageRoot: fixture.packageRoot,
      environment: { SOKOSUMI_API_URL: "https://explicit.example.test" },
      loadFiles: false,
    });
    assert.deepEqual(environment, {
      SOKOSUMI_API_URL: "https://explicit.example.test",
    });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("rejects malformed home config instead of silently using defaults", () => {
  const fixture = createFixture();
  try {
    writeFileSync(
      join(fixture.homeDir, ".sokosumi", "config.json"),
      "{not-json",
    );
    assert.throws(
      () =>
        loadCliEnvironment({
          cwd: fixture.cwd,
          homeDir: fixture.homeDir,
          packageRoot: fixture.packageRoot,
          environment: {},
        }),
      /Could not parse CLI config file/,
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("a local env may set SOKOSUMI_NETWORK and the process environment wins over it", () => {
  const fixture = createFixture();
  try {
    writeFileSync(join(fixture.cwd, ".env"), "SOKOSUMI_NETWORK=preprod\n");

    const fromFile = loadCliEnvironment({
      cwd: fixture.cwd,
      homeDir: fixture.homeDir,
      packageRoot: fixture.packageRoot,
      environment: {},
    });
    assert.equal(fromFile.SOKOSUMI_NETWORK, "preprod");

    const explicit = loadCliEnvironment({
      cwd: fixture.cwd,
      homeDir: fixture.homeDir,
      packageRoot: fixture.packageRoot,
      environment: { SOKOSUMI_NETWORK: "mainnet" },
    });
    assert.equal(explicit.SOKOSUMI_NETWORK, "mainnet");
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("a local env never picks a host and says so once", () => {
  const fixture = createFixture();
  try {
    writeFileSync(
      join(fixture.cwd, ".env"),
      [
        "SOKOSUMI_API_URL=https://cwd.example.test",
        "SOKOSUMI_AUTH_URL=https://cwd.example.test/auth",
        "SOKOSUMI_WEB_URL=https://web.example.test",
        "SOKOSUMI_OAUTH_CLIENT_ID=cwd-client",
      ].join("\n"),
    );
    const notices: string[] = [];
    const load = (environment: Record<string, string>) =>
      loadCliEnvironment({
        cwd: fixture.cwd,
        homeDir: fixture.homeDir,
        packageRoot: fixture.packageRoot,
        environment,
        stderr: { write: (value) => notices.push(value) },
      });

    assert.deepEqual(load({}), { SOKOSUMI_OAUTH_CLIENT_ID: "cwd-client" });
    assert.equal(notices.length, 1);
    assert.match(
      notices[0] ?? "",
      /SOKOSUMI_API_URL, SOKOSUMI_AUTH_URL, SOKOSUMI_WEB_URL/,
    );

    load({
      SOKOSUMI_API_URL: "https://explicit.example.test",
      SOKOSUMI_AUTH_URL: "https://explicit.example.test/auth",
      SOKOSUMI_WEB_URL: "https://explicit.example.test",
    });
    assert.equal(notices.length, 1);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
