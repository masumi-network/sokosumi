import { appendFile, cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as session from "../network-rehearsal/placement-session.js";
import * as deployArtifact from "./artifact.js";
import { buildArtifact, packageRoot } from "./artifact.js";
import { runBootstrapDeploy } from "./bootstrap.js";

const fixtures = join(import.meta.dirname, "__fixtures__");
const names = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const canary = "bootstrap-private-value";
const direct = `postgresql://${canary}:${canary}@${canary}.invalid/${canary}`;
const template = `postgresql://${canary}:${canary}@${canary}.invalid/${canary}_tpl`;
const environment = {
  ...names,
  DATABASE_URL_UNPOOLED: direct,
  NETWORK_BOOTSTRAP_TEMPLATE_URL: template,
};
const fixture = () =>
  buildArtifact(join(fixtures, "shared"), join(fixtures, "network"));

afterEach(() => vi.restoreAllMocks());

it("refuses before connecting and reports only the admission decision", async ({
  onTestFinished,
}) => {
  let connected = false;
  vi.spyOn(session, "withPlacement").mockImplementation(async () => {
    connected = true;
    throw new Error(canary);
  });
  const artifact = fixture();
  const directory = await mkdtemp(
    join(packageRoot, ".network-deploy-bootstrap-admission-"),
  );
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await cp(join(fixtures, "network"), join(directory, "tampered"), {
    recursive: true,
  });
  const tampered = buildArtifact(
    join(fixtures, "shared"),
    join(directory, "tampered"),
  );
  const network = tampered.roles.preprod;
  await appendFile(
    join(network.path, network.migrations[0].name, "migration.sql"),
    "\n",
  );
  await cp(join(fixtures, "network"), join(directory, "empty"), {
    recursive: true,
  });
  await rm(join(directory, "empty", "migrations"), {
    recursive: true,
    force: true,
  });
  await mkdir(join(directory, "empty", "migrations"));
  const emptyHistory = buildArtifact(
    join(fixtures, "shared"),
    join(directory, "empty"),
  );

  const cases: [Parameters<typeof runBootstrapDeploy>[0], string][] = [
    [{ artifact: null }, "no release artifact"],
    [{ artifact: emptyHistory, env: environment }, "deployment config refused"],
    ...[
      {
        DATABASE_SCHEMA_SHARED: "public",
        DATABASE_SCHEMA_MAINNET: "public",
        DATABASE_SCHEMA_PREPROD: "public",
      },
      { DATABASE_SCHEMA_MAINNET: "" },
      { DATABASE_SCHEMA_SHARED: "custom" },
      {
        DATABASE_SCHEMA_MAINNET: "preprod",
        DATABASE_SCHEMA_PREPROD: "mainnet",
      },
      { DATABASE_SCHEMA_EXTRA: "extra" },
      { DATABASE_URL_UNPOOLED: undefined },
      { DATABASE_URL_UNPOOLED: direct.replace(".invalid", "-pooler.invalid") },
      { DATABASE_URL_UNPOOLED: "invalid" },
      { DATABASE_URL_UNPOOLED: direct + "?unsupported=true" },
      {
        VERCEL_ENV: "preview",
        DATABASE_URL: direct.replace(".invalid", "-other-pooler.invalid"),
      },
      { PGHOST: canary },
      { SSL_CERT_FILE: canary },
      { NETWORK_DEPLOY_CA_FILE: canary },
      {
        DATABASE_URL_UNPOOLED:
          direct.replace(canary + ".invalid", "127.0.0.1") + "?sslmode=disable",
      },
      { NETWORK_BOOTSTRAP_TEMPLATE_URL: undefined },
      { NETWORK_BOOTSTRAP_TEMPLATE_URL: "" },
      {
        NETWORK_BOOTSTRAP_TEMPLATE_URL: template.replace(
          ".invalid",
          "-pooler.invalid",
        ),
      },
      { NETWORK_BOOTSTRAP_TEMPLATE_URL: "invalid" },
      { NETWORK_BOOTSTRAP_TEMPLATE_URL: template + "?unsupported=true" },
      {
        NETWORK_BOOTSTRAP_TEMPLATE_URL:
          template.replace(canary + ".invalid", "127.0.0.1") +
          "?sslmode=disable",
      },
      {
        DATABASE_URL_UNPOOLED:
          direct.replace(canary + ".invalid", "127.0.0.1") +
          "?sslmode=verify-full",
        NETWORK_BOOTSTRAP_TEMPLATE_URL:
          template.replace(canary + ".invalid", "127.0.0.1") +
          "?sslmode=disable",
      },
      {
        NETWORK_BOOTSTRAP_TEMPLATE_URL: template.replace(
          ".invalid",
          "-other.invalid",
        ),
      },
      { NETWORK_BOOTSTRAP_TEMPLATE_URL: direct },
    ].map((extra): [Parameters<typeof runBootstrapDeploy>[0], string] => [
      {
        artifact,
        env: { ...environment, ...extra },
        listeners:
          extra.DATABASE_URL_UNPOOLED?.endsWith("disable") ||
          extra.NETWORK_BOOTSTRAP_TEMPLATE_URL?.endsWith("disable")
            ? ["127.0.0.1"]
            : undefined,
      },
      "deployment destination refused",
    ]),
  ];
  const assertRefused = async (
    options: Parameters<typeof runBootstrapDeploy>[0],
    reason: string,
  ) => {
    const lines: string[] = [];
    const code = await runBootstrapDeploy({
      ...options,
      log: (line) => lines.push(line),
    });
    expect(connected).toBe(false);
    expect(code).toBe(2);
    expect(lines.join("\n")).toContain(reason);
    expect(lines.join("\n")).not.toContain("bootstrap not finished");
    expect(lines.join("\n")).not.toContain(canary);
  };
  await assertRefused(
    { artifact: tampered, env: environment },
    "deployment config refused",
  );
  const verify = vi
    .spyOn(deployArtifact, "verifyArtifact")
    .mockImplementation(async (value) => value);
  for (const [options, reason] of cases) await assertRefused(options, reason);
  expect(verify).toHaveBeenCalledTimes(2);
});

it("redacts connection refusals and unknown placement outcomes", async () => {
  const lines: string[] = [];
  const options = {
    artifact: fixture(),
    env: environment,
    log: (line: string) => lines.push(line),
  };
  const verify = vi
    .spyOn(deployArtifact, "verifyArtifact")
    .mockImplementation(async (value) => value);
  vi.spyOn(session, "withPlacement")
    .mockResolvedValueOnce({ outcome: "refused", reason: canary })
    .mockRejectedValueOnce(new Error(canary));
  expect(await runBootstrapDeploy(options)).toBe(2);
  expect(await runBootstrapDeploy(options)).toBe(1);
  expect(verify).toHaveBeenCalledTimes(2);
  expect(lines.join("\n")).toContain("outcome unknown");
  expect(lines.join("\n")).not.toContain(canary);
});

it.each([
  ["--bootstrap", true, 2],
  ["--bootstrap --extra", false, 2],
])(
  "CLI dispatches %s cleanly",
  async (flagString, shouldCallBootstrap, expectedCode) => {
    const previousArgs = process.argv;
    const previousCode = process.exitCode;
    process.argv = [
      process.execPath,
      "migrate-deploy-network.ts",
      ...flagString.split(" "),
    ];
    let bootstrapCalled = false;
    let supervisorCalled = false;
    vi.resetModules();
    vi.doMock("./bootstrap.js", () => ({
      runBootstrapDeploy: async () => {
        bootstrapCalled = true;
        return 2;
      },
    }));
    vi.doMock("./supervisor.js", () => ({
      runDeploySupervisor: async () => {
        supervisorCalled = true;
        return 0;
      },
    }));
    vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      await import("./migrate-deploy-network.js");
      expect(process.exitCode).toBe(expectedCode);
      expect(bootstrapCalled).toBe(shouldCallBootstrap);
      expect(supervisorCalled).toBe(false);
    } finally {
      process.argv = previousArgs;
      process.exitCode = previousCode;
      vi.doUnmock("./bootstrap.js");
      vi.doUnmock("./supervisor.js");
      vi.resetModules();
    }
  },
);
