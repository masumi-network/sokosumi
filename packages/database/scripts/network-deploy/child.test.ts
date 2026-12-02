import * as processModule from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { migrateDeployWithRetry } from "../../src/helpers/migrate-deploy-retry.js";
import { buildArtifact, packageRoot, targetVariable } from "./artifact.js";
import { childEnvironment, runDeployChild } from "./child.js";
import { childOutcome } from "./output.js";

const fixtures = join(import.meta.dirname, "__fixtures__");
const destination = {
  role: "shared",
  prismaUrl:
    "postgresql://user:canary-pw@canary-host/canary-db?sslmode=verify-full",
} as const;
const request = { destination, runId: "test", timeoutMs: 15_000 };
vi.mock("node:child_process", async () => ({
  ...(await vi.importActual<typeof processModule>("node:child_process")),
  spawn: vi.fn(() => {
    throw new Error("unexpected Prisma spawn");
  }),
}));
const realSpawn = (
  await vi.importActual<typeof processModule>("node:child_process")
).spawn;

function fixture() {
  const temp = mkdtempSync(join(packageRoot, ".network-deploy-"));
  onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
  const shared = join(temp, "shared"),
    network = join(temp, "network");
  cpSync(join(fixtures, "shared"), shared, { recursive: true });
  cpSync(join(fixtures, "network"), network, { recursive: true });
  return { shared, network, artifact: buildArtifact(shared, network) };
}

it("refuses a missing release before reading the destination or starting Prisma", async () => {
  const result = runDeployChild({
    ...request,
    destination: {
      ...destination,
      get prismaUrl(): string {
        throw new Error("evaluated");
      },
    },
  });
  await expect(result).rejects.toThrow("no release artifact");
  expect(processModule.spawn).not.toHaveBeenCalled();
});

it.each([
  "variable",
  "optional read",
  "caught read",
  "datasource",
  "schema",
  "history",
  "Prisma loader datasource",
  "engine override",
  "generation only",
  "duplicate",
  "edited SQL",
  "missing role",
  "extra role",
] as const)(
  "refuses %s before the first Prisma child",
  async (defect) => {
    const { shared, network, artifact } = fixture();
    const config = join(network, "prisma.config.ts");
    const wrongUrl = '"postgresql://canary-host/canary-db"';
    switch (defect) {
      case "variable":
      case "optional read":
      case "caught read":
      case "datasource":
      case "schema":
      case "history":
        writeFileSync(
          config,
          `
          ${defect === "optional read" ? "process.env.OTHER;" : defect === "caught read" ? "try {process.env.OTHER} catch {}" : ""}
          export default {schema:"${defect === "schema" ? "../shared/schema.prisma" : "./schema.prisma"}",
          migrations:{path:"${defect === "history" ? "../shared/migrations" : "./migrations"}"},
          datasource:{url:${defect === "datasource" ? wrongUrl : defect === "variable" ? "process.env.OTHER" : "process.env.NETWORK_DEPLOY_TARGET"}}};
        `,
        );
        break;
      case "Prisma loader datasource":
        writeFileSync(
          config,
          `export default {schema:"./schema.prisma", migrations:{path:"./migrations"},
          datasource:{url:typeof require === "function" ? "canary-db" : process.env.NETWORK_DEPLOY_TARGET}};`,
        );
        break;
      case "engine override":
        appendFileSync(
          config,
          '\nprocess.env.PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK="1";',
        );
        break;
      case "generation only":
        mkdirSync(join(network, "scripts"));
        cpSync(
          join(packageRoot, "scripts/generation-only.ts"),
          join(network, "scripts/generation-only.ts"),
        );
        cpSync(join(packageRoot, "prisma.shared.config.ts"), config);
        break;
      case "duplicate":
        artifact.roles.mainnet = artifact.roles.preprod = artifact.roles.shared;
        break;
      case "edited SQL":
        appendFileSync(
          join(
            shared,
            "migrations",
            artifact.roles.shared.migrations[0].name,
            "migration.sql",
          ),
          "\n",
        );
        break;
      case "missing role":
        Reflect.deleteProperty(artifact.roles, "preprod");
        break;
      case "extra role":
        Object.assign(artifact.roles, { other: artifact.roles.shared });
        break;
    }
    await expect(runDeployChild({ ...request, artifact })).rejects.toThrow(
      /^deployment config refused$/,
    );
    expect(processModule.spawn).not.toHaveBeenCalled();
  },
  30_000,
);

it("gives a real child only the allowed environment", async () => {
  for (const key of [
    "PGHOST",
    "DATABASE_URL",
    "NODE_OPTIONS",
    "NODE_V8_COVERAGE",
    "PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK",
    "SECRET_CANARY",
  ])
    vi.stubEnv(key, "canary");
  for (const key of ["HOME", "TMPDIR", "NETWORK_DEPLOY_CA_FILE"])
    vi.stubEnv(key, tmpdir());
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });

  const dir = mkdtempSync(join(tmpdir(), "child-env-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "names.json");
  vi.mocked(processModule.spawn).mockImplementationOnce(
    (_command, _args, options) =>
      realSpawn(
        "/usr/bin/awk",
        [
          "-v",
          `file=${file}`,
          "BEGIN { for (name in ENVIRON) print name > file }",
        ],
        options,
      ),
  );
  await runDeployChild({ ...request, artifact: fixture().artifact });
  expect(readFileSync(file, "utf8").trim().split("\n").sort()).toEqual(
    ["HOME", "NETWORK_DEPLOY_CA_FILE", targetVariable, "PATH", "TMPDIR"].sort(),
  );
}, 30_000);

it.each([
  "sslmode=require",
  "sslmode=disable",
  "sslmode=verify-full&sslmode=require",
  "sslmode=verify-full&sslaccept=strict",
  "sslmode=verify-full&sslrootcert=x",
  "sslmode=verify-full&schema=x",
  "sslmode=verify-full&application_name=x",
  "",
])("refuses input option %s", (query) => {
  expect(() =>
    childEnvironment(
      { ...destination, prismaUrl: `postgresql://canary-host/db?${query}` },
      "id",
    ),
  ).toThrow(/^deployment destination refused$/);
});
it("never gives the engine the untranslated verify-full URL", () => {
  const { searchParams } = new URL(
    childEnvironment(destination, "test")[targetVariable],
  );
  expect(searchParams.getAll("sslmode")).toEqual(["require"]);
  expect(searchParams.getAll("sslaccept")).toEqual(["strict"]);
});
it("classifies only the first stderr Error line and never renders either stream", async () => {
  const raw = { code: 1, signal: null, stdout: "Error: P1001: canary" };
  for (const [stderr, retry] of [
    ["warning canary\n\x1b[31mError: P1001:\x1b[0m canary", true],
    ["Error: P3018\nError: P1001: canary", false],
    ["Error: other\nError: P1001: canary", false],
  ] as const) {
    const run = childOutcome({ ...raw, stderr }, "mainnet", false);
    expect(run.retryable).toBe(retry);
    expect(run.output).not.toContain("canary");
    const wait = vi.fn();
    await migrateDeployWithRetry({
      run: async () => run,
      wait,
      log: vi.fn(),
      delaysMs: [0],
      isRetryable: (r) => r.retryable,
    });
    expect(wait).toHaveBeenCalledTimes(Number(retry));
  }
});

it("redacts a real executable lookup failure and a config error on both streams", async () => {
  const { artifact, shared } = fixture();
  const stdout = vi.spyOn(process.stdout, "write");
  const stderr = vi.spyOn(process.stderr, "write");
  try {
    vi.mocked(processModule.spawn).mockImplementationOnce(
      (_command, args, options) =>
        realSpawn(join(shared, "canary-pw", "missing"), args, options),
    );
    expect((await runDeployChild({ ...request, artifact })).output).toBe(
      "step=deploy role=shared exit=1",
    );
    writeFileSync(
      join(shared, "prisma.config.ts"),
      'console.error("canary-pw"); throw new Error("canary-host")',
    );
    await expect(runDeployChild({ ...request, artifact })).rejects.toThrow(
      /^deployment config refused$/,
    );
    expect(
      [...stdout.mock.calls, ...stderr.mock.calls].flat().join(" "),
    ).not.toContain("canary");
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
}, 30_000);
