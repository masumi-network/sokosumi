import { appendFile, cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as session from "../network-rehearsal/placement-session.js";
import * as deployArtifact from "./artifact.js";
import { registerMoveBaselines } from "./resolve-move.js";

const fixtures = join(import.meta.dirname, "__fixtures__");
const canary = "registration-private-value";
const direct = `postgresql://${canary}:${canary}@${canary}.invalid/${canary}`;
const env = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
  DATABASE_URL_UNPOOLED: direct,
  NETWORK_MOVE_REFERENCE_URL: direct + "_ref",
};
const listeners = [canary + ".invalid", "127.0.0.1"];
const fixture = () =>
  deployArtifact.buildArtifact(
    join(fixtures, "shared"),
    join(fixtures, "network"),
  );
afterEach(() => vi.restoreAllMocks());

it("refuses invalid registration inputs before connecting without exposing them", async ({
  onTestFinished,
}) => {
  let connected = false;
  vi.spyOn(session, "withPlacement").mockImplementation(async () => {
    connected = true;
    throw Error(canary);
  });
  vi.spyOn(deployArtifact, "verifyArtifact").mockImplementation(
    async (value) => value,
  );
  const artifact = fixture();
  const dir = await mkdtemp(
    join(deployArtifact.packageRoot, ".registration-admission-"),
  );
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const cases: Parameters<typeof registerMoveBaselines>[0][] = [
    { artifact: null },
    { artifact, env },
    { artifact, dump: {}, env: { ...env, NETWORK_MOVE_REFERENCE_URL: direct } },
    ...[
      undefined,
      "",
      "invalid",
      direct.replace(".invalid", "-pooler.invalid"),
      direct.replace(canary + ".invalid", "127.0.0.1") + "?sslmode=disable",
      direct + "?unsupported=true",
    ].flatMap((url) => [
      {
        artifact,
        dump: {},
        env: { ...env, DATABASE_URL_UNPOOLED: url },
        listeners,
      },
      {
        artifact,
        dump: {},
        env: { ...env, NETWORK_MOVE_REFERENCE_URL: url },
        listeners,
      },
    ]),
    ...[
      { PGHOST: canary },
      { SSL_CERT_FILE: canary },
      { DATABASE_SCHEMA_SHARED: "public" },
    ].map((extra) => ({ artifact, dump: {}, env: { ...env, ...extra } })),
  ];
  for (const count of [0, 2]) {
    const path = join(dir, String(count));
    await cp(join(fixtures, "network"), path, { recursive: true });
    if (count === 0) {
      await rm(join(path, "migrations"), { recursive: true });
      await mkdir(join(path, "migrations"));
    } else
      await cp(
        join(path, "migrations", "20261202000000_network"),
        join(path, "migrations", "20261203000000_next"),
        { recursive: true },
      );
    cases.push({
      artifact: deployArtifact.buildArtifact(join(fixtures, "shared"), path),
      env,
      dump: {},
    });
  }
  for (const options of cases) {
    const lines: string[] = [];
    expect(
      await registerMoveBaselines({
        ...options,
        log: (line) => lines.push(line),
      }),
    ).toBe(2);
    expect(connected).toBe(false);
    expect(lines.join("\n")).not.toContain(canary);
  }
});

it("refuses a changed baseline before connecting", async ({
  onTestFinished,
}) => {
  let connected = false;
  vi.spyOn(session, "withPlacement").mockImplementation(async () => {
    connected = true;
    throw Error(canary);
  });
  const dir = await mkdtemp(
    join(deployArtifact.packageRoot, ".registration-tampered-"),
  );
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  await cp(join(fixtures, "network"), dir, { recursive: true });
  const artifact = deployArtifact.buildArtifact(join(fixtures, "shared"), dir);
  await appendFile(
    join(dir, "migrations", "20261202000000_network", "migration.sql"),
    "\n",
  );
  expect(
    await registerMoveBaselines({ artifact, env, dump: {}, log: () => {} }),
  ).toBe(2);
  expect(connected).toBe(false);
});

it("redacts connection refusals and distinguishes unknown outcomes", async () => {
  vi.spyOn(deployArtifact, "verifyArtifact").mockImplementation(
    async (value) => value,
  );
  vi.spyOn(session, "withPlacement")
    .mockResolvedValueOnce({ outcome: "refused", reason: canary })
    .mockRejectedValueOnce(Error(canary));
  const lines: string[] = [];
  const options = {
    artifact: fixture(),
    env,
    dump: {},
    log: (line: string) => lines.push(line),
  };
  expect(await registerMoveBaselines(options)).toBe(2);
  expect(await registerMoveBaselines(options)).toBe(1);
  expect(lines.join("\n")).toContain("outcome unknown");
  expect(lines.join("\n")).toContain("status=unknown");
  expect(lines.join("\n")).not.toContain(canary);
});

it.each([
  ["register-move", true],
  ["register-move extra", false],
])("CLI admits only the complete %s command", async (command, expected) => {
  const previousArgs = process.argv,
    previousCode = process.exitCode;
  process.argv = [
    process.execPath,
    "migrate-deploy-network.ts",
    ...command.split(" "),
  ];
  let called = false;
  vi.resetModules();
  vi.doMock("./resolve-move.js", () => ({
    registerMoveBaselines: async () => {
      called = true;
      return 2;
    },
  }));
  vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    await import("./migrate-deploy-network.js");
    expect(process.exitCode).toBe(2);
    expect(called).toBe(expected);
  } finally {
    process.argv = previousArgs;
    process.exitCode = previousCode;
    vi.doUnmock("./resolve-move.js");
    vi.resetModules();
  }
});
