import { appendFile, cp, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as session from "../network-rehearsal/placement-session.js";
import * as deployArtifact from "./artifact.js";
import { runDeploySupervisor } from "./supervisor.js";

const fixtures = join(import.meta.dirname, "__fixtures__");
const names = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const canary = "supervisor-private-value";
const direct = `postgresql://${canary}:${canary}@${canary}.invalid/${canary}`;
const environment = { ...names, DATABASE_URL_UNPOOLED: direct };
const fixture = () =>
  deployArtifact.buildArtifact(
    join(fixtures, "shared"),
    join(fixtures, "network"),
  );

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
    join(deployArtifact.packageRoot, ".network-deploy-admission-"),
  );
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await cp(join(fixtures, "network"), directory, { recursive: true });
  const changed = deployArtifact.buildArtifact(
    join(fixtures, "shared"),
    directory,
  );
  const network = changed.roles.preprod;
  await appendFile(
    join(network.path, network.migrations[0].name, "migration.sql"),
    "\n",
  );
  const cases: [Parameters<typeof runDeploySupervisor>[0], string][] = [
    [{ artifact: null }, "no release artifact"],
    [
      {
        artifact,
        env: Object.fromEntries(
          Object.keys(names).map((key) => [key, "public"]),
        ),
      },
      "deployment destination refused",
    ],
    ...[
      { DATABASE_SCHEMA_MAINNET: "" },
      { DATABASE_SCHEMA_SHARED: "custom" },
      { DATABASE_SCHEMA_MAINNET: "mainet" },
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
    ].map((extra): [Parameters<typeof runDeploySupervisor>[0], string] => [
      {
        artifact,
        env: { ...environment, ...extra },
        listeners: extra.DATABASE_URL_UNPOOLED?.endsWith("disable")
          ? ["127.0.0.1"]
          : undefined,
      },
      "deployment destination refused",
    ]),
    [{ artifact: changed, env: environment }, "deployment config refused"],
  ];
  for (const [options, reason] of cases) {
    const lines: string[] = [];
    const code = await runDeploySupervisor({
      ...options,
      log: (line) => lines.push(line),
    });
    expect(connected).toBe(false);
    expect(code).toBe(2);
    expect(lines.join("\n")).toContain(reason);
    expect(lines.join("\n")).not.toContain(canary);
  }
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
  expect(await runDeploySupervisor(options)).toBe(2);
  expect(await runDeploySupervisor(options)).toBe(1);
  expect(verify).toHaveBeenCalledTimes(2);
  expect(lines.join("\n")).toContain("outcome unknown");
  expect(lines.join("\n")).not.toContain(canary);
});

it("reports every role as not-run and exits 1 when stopped before admission", async () => {
  const stop = new AbortController();
  stop.abort();
  const lines: string[] = [];
  const connected = vi
    .spyOn(session, "withPlacement")
    .mockResolvedValue({ outcome: "busy" });
  const verify = vi
    .spyOn(deployArtifact, "verifyArtifact")
    .mockImplementation(async (value) => value);
  expect(
    await runDeploySupervisor({
      artifact: fixture(),
      env: environment,
      signal: stop.signal,
      log: (line) => lines.push(line),
    }),
  ).toBe(1);
  expect(connected).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
  expect(lines).toEqual([
    "deployment outcome unknown",
    "step=shared status=not-run",
    "step=mainnet status=not-run",
    "step=preprod status=not-run",
  ]);
});
