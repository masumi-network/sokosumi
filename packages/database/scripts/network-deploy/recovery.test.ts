import { appendFile, cp, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as session from "../network-rehearsal/placement-session.js";
import * as deployArtifact from "./artifact.js";
import { buildArtifact, packageRoot } from "./artifact.js";
import { runReconcile } from "./recovery.js";

const fixtures = join(import.meta.dirname, "__fixtures__");
const names = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const canary = "reconcile-private-value";
const direct = `postgresql://${canary}:${canary}@${canary}.invalid/${canary}`;
const environment = { ...names, DATABASE_URL_UNPOOLED: direct };
const fixture = () =>
  buildArtifact(join(fixtures, "shared"), join(fixtures, "network"));

afterEach(() => vi.restoreAllMocks());

it("refuses arguments, destinations and artifacts before connecting", async ({
  onTestFinished,
}) => {
  let connected = false;
  vi.spyOn(session, "withPlacement").mockImplementation(async () => {
    connected = true;
    throw new Error(canary);
  });
  const artifact = fixture();
  const directory = await mkdtemp(
    join(packageRoot, ".network-deploy-reconcile-"),
  );
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await cp(join(fixtures, "network"), directory, { recursive: true });
  const changed = buildArtifact(join(fixtures, "shared"), directory);
  const network = changed.roles.preprod;
  await appendFile(
    join(network.path, network.migrations[0].name, "migration.sql"),
    "\n",
  );
  const valid = { artifact, env: environment };
  const cases: [string[], Parameters<typeof runReconcile>[1]][] = [
    ...[
      ["--unknown"],
      ["--close", "--close"],
      ["--close", "name"],
      ["--rolled-back"],
      ["--applied"],
      ["--rolled-back", "a", "--applied", "a"],
      ["--applied", "a", "--close"],
      ["--rolled-back", "-name"],
      ["--applied", "bad/name"],
      ["--applied", "a".repeat(201)],
      ["--rolled-back", canary + "\n"],
      ["reconcile"],
    ].map((args): [string[], Parameters<typeof runReconcile>[1]] => [
      args,
      valid,
    ]),
    [["--close"], { artifact: null, env: environment }],
    ...[
      { DATABASE_SCHEMA_MAINNET: "public" },
      {
        DATABASE_URL_UNPOOLED: direct.replace(".invalid", "-pooler.invalid"),
      },
      { PGHOST: canary },
      {
        DATABASE_URL_UNPOOLED:
          direct.replace(canary + ".invalid", "127.0.0.1") + "?sslmode=disable",
      },
    ].map((extra): [string[], Parameters<typeof runReconcile>[1]] => [
      ["--rolled-back", "20261202000000_network"],
      {
        artifact,
        env: { ...environment, ...extra },
        listeners: extra.DATABASE_URL_UNPOOLED?.endsWith("disable")
          ? ["127.0.0.1"]
          : undefined,
      },
    ]),
    [["--close"], { artifact: changed, env: environment }],
  ];
  for (const [args, options] of cases) {
    const lines: string[] = [];
    expect(
      await runReconcile(args, { ...options, log: (line) => lines.push(line) }),
    ).toBe(2);
    expect(connected).toBe(false);
    expect(lines.join("\n")).toMatch(/^step=reconcile status=refused /m);
    expect(lines.join("\n")).not.toContain(canary);
  }
});

it("maps a busy, refused or unknown placement session to its exit code", async () => {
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
    .mockResolvedValueOnce({ outcome: "busy" })
    .mockResolvedValueOnce({ outcome: "refused", reason: canary })
    .mockRejectedValueOnce(new Error(canary));
  expect(await runReconcile([], options)).toBe(75);
  expect(await runReconcile(["--close"], options)).toBe(2);
  expect(await runReconcile(["--applied", "a"], options)).toBe(1);
  expect(verify).toHaveBeenCalledTimes(3);
  expect(lines).toEqual([
    "step=reconcile status=refused placement busy",
    "step=reconcile status=refused placement refused",
    "step=reconcile status=failed reconcile outcome unknown",
  ]);
});

it("dispatches the reconcile subcommand to the operator command", async () => {
  const lines: string[] = [];
  vi.spyOn(console, "info").mockImplementation((...values) =>
    lines.push(values.join(" ")),
  );
  const previousArgs = process.argv,
    previousCode = process.exitCode;
  process.argv = [
    process.execPath,
    "migrate-deploy-network.ts",
    "reconcile",
    "--unknown",
  ];
  vi.resetModules();
  try {
    await import("./migrate-deploy-network.js");
    expect(process.exitCode).toBe(2);
  } finally {
    process.argv = previousArgs;
    process.exitCode = previousCode;
    vi.resetModules();
  }
  expect(lines).toEqual(["step=reconcile status=refused arguments"]);
});
