import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { MigrateDeployRun } from "./migrate-deploy-retry.js";
import {
  deployNetworkLayout,
  type NetworkDeployConnection,
  type NetworkDeployStep,
} from "./network-deploy.js";
import {
  guardNetworkDeployStep,
  type NetworkDeployEnv,
  type NetworkDeployGuardDb,
} from "./network-deploy-guard.js";

const fixtures = fileURLToPath(
  new URL("./__fixtures__/network-deploy/", import.meta.url),
);
const steps: NetworkDeployStep[] = [
  {
    step: "shared",
    config: "shared.config.ts",
    migrationsDir: `${fixtures}shared/migrations`,
  },
  {
    step: "mainnet",
    config: "network.config.ts",
    migrationsDir: `${fixtures}network/migrations`,
  },
  {
    step: "preprod",
    config: "network.config.ts",
    migrationsDir: `${fixtures}network/migrations`,
  },
];

const splitNames = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const directUrl = "postgresql://user:password@localhost:5432/sokosumi";
const validEnv: NetworkDeployEnv = {
  DATABASE_URL_UNPOOLED: directUrl,
  ...splitNames,
};

const NEON_DIRECT =
  "postgresql://role:secret@ep-quiet-sun-a1b2c3.eu-central-1.aws.neon.tech/neondb?sslmode=require";
const NEON_POOLED =
  "postgresql://role:secret@ep-quiet-sun-a1b2c3-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require";

/** Runs the command where no step may connect or run Prisma. */
async function runWithoutDatabase(env: NetworkDeployEnv) {
  const log: string[] = [];
  const connect = vi.fn(async (): Promise<NetworkDeployConnection> => {
    throw new Error("connect must not be called");
  });
  const runStep = vi.fn(async (): Promise<MigrateDeployRun> => {
    throw new Error("runStep must not be called");
  });
  const code = await deployNetworkLayout({
    env,
    steps,
    runStep,
    connect,
    wait: async () => undefined,
    log: (message) => log.push(message),
  });
  expect(connect).not.toHaveBeenCalled();
  expect(runStep).not.toHaveBeenCalled();
  return { code, log };
}

/** A database where every guard passes: each ledger holds its own set. */
function passingConnection(): NetworkDeployConnection {
  return {
    async query<Row>(sql: string) {
      if (sql.includes("to_regclass")) {
        return {
          rows: [
            {
              target_ledger: false,
              public_ledger: false,
              shared_ledger: true,
              relations: 0,
              types: 0,
            },
          ] as Row[],
        };
      }
      return { rows: [] as Row[] };
    },
    async end() {},
  };
}

async function runWithSteps(
  results: Partial<Record<string, MigrateDeployRun[]>>,
) {
  const log: string[] = [];
  const calls: string[] = [];
  const waits: number[] = [];
  const code = await deployNetworkLayout({
    env: validEnv,
    steps,
    connect: async () => passingConnection(),
    runStep: async (step) => {
      calls.push(step.step);
      return results[step.step]?.shift() ?? { code: 0, output: "" };
    },
    wait: async (ms) => {
      waits.push(ms);
    },
    log: (message) => log.push(message),
  });
  return { code, log, calls, waits };
}

describe("network deploy, row 1: the direct URL", () => {
  it.each([
    ["unset", { ...splitNames }],
    [
      "unset, with DATABASE_URL set",
      { ...splitNames, DATABASE_URL: directUrl },
    ],
    [
      "not PostgreSQL",
      {
        ...splitNames,
        DATABASE_URL_UNPOOLED: "mysql://user:password@localhost:3306/sokosumi",
      },
    ],
    [
      "a Neon pooled host",
      { ...splitNames, DATABASE_URL_UNPOOLED: NEON_POOLED },
    ],
    [
      "a URL with a schema parameter",
      { ...splitNames, DATABASE_URL_UNPOOLED: `${directUrl}?schema=x` },
    ],
    [
      "a preview whose two URLs name different endpoints",
      {
        ...splitNames,
        VERCEL: "1",
        VERCEL_ENV: "preview",
        DATABASE_URL: directUrl,
        DATABASE_URL_UNPOOLED: NEON_DIRECT,
      },
    ],
  ])("refuses %s before connecting", async (_case, env) => {
    const { code, log } = await runWithoutDatabase(env);
    expect(code).toBe(1);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain("refused at row 1");
  });

  it.each([
    ["postgres://", directUrl.replace("postgresql://", "postgres://")],
    ["postgresql://", directUrl],
    ["a direct Neon host", NEON_DIRECT],
  ])("accepts %s and reaches the guard", async (_case, url) => {
    const connect = vi.fn(async () => passingConnection());
    const code = await deployNetworkLayout({
      env: { ...splitNames, DATABASE_URL_UNPOOLED: url },
      steps,
      connect,
      runStep: async () => ({ code: 0, output: "" }),
      wait: async () => undefined,
      log: () => undefined,
    });
    expect(code).toBe(0);
    expect(connect).toHaveBeenCalledWith(url);
  });
});

describe("network deploy, row 2: the schema names", () => {
  it("refuses today's layout and names today's deploy", async () => {
    const { code, log } = await runWithoutDatabase({
      DATABASE_URL_UNPOOLED: directUrl,
    });
    expect(code).toBe(1);
    expect(log[0]).toContain("refused at row 2");
    expect(log[0]).toContain("`prisma:migrate:deploy`");
  });

  it.each([
    ["two equal names", { ...splitNames, DATABASE_SCHEMA_PREPROD: "mainnet" }],
    ["one public name", { ...splitNames, DATABASE_SCHEMA_SHARED: "public" }],
    ["one unset name", { ...splitNames, DATABASE_SCHEMA_PREPROD: "" }],
  ])("refuses %s", async (_case, names) => {
    const { code, log } = await runWithoutDatabase({
      DATABASE_URL_UNPOOLED: directUrl,
      ...names,
    });
    expect(code).toBe(1);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain("refused at row 2");
    expect(log[0]).not.toContain("prisma:migrate:deploy");
  });

  it("accepts three different names", async () => {
    const { code, calls } = await runWithSteps({});
    expect(code).toBe(0);
    expect(calls).toEqual(["shared", "mainnet", "preprod"]);
  });
});

describe("network deploy, the order of the steps", () => {
  it("runs no Network step after a failed shared step", async () => {
    const { code, calls, log } = await runWithSteps({
      shared: [{ code: 1, output: "Error: P3018" }],
    });
    expect(code).toBe(1);
    expect(calls).toEqual(["shared"]);
    expect(log.at(-1)).toContain("failed: shared; not run: mainnet, preprod");
  });

  it("runs no Preprod step after a failed Mainnet step", async () => {
    const { code, calls, log } = await runWithSteps({
      mainnet: [{ code: 1, output: "Error: P3009" }],
    });
    expect(code).toBe(1);
    expect(calls).toEqual(["shared", "mainnet"]);
    expect(log.at(-1)).toContain(
      "ran: shared; failed: mainnet; not run: preprod",
    );
  });

  it("retries a step once after P1001, then runs the next", async () => {
    const { code, calls, waits } = await runWithSteps({
      shared: [
        { code: 1, output: "Error: P1001: Can't reach database server" },
        { code: 0, output: "" },
      ],
    });
    expect(code).toBe(0);
    expect(calls).toEqual(["shared", "shared", "mainnet", "preprod"]);
    expect(waits).toHaveLength(1);
  });

  it("connects anew for each step's guard and closes before Prisma runs", async () => {
    const events: string[] = [];
    const code = await deployNetworkLayout({
      env: validEnv,
      steps,
      connect: async () => {
        events.push("connect");
        const connection = passingConnection();
        return { ...connection, end: async () => void events.push("end") };
      },
      runStep: async (step) => {
        events.push(`run ${step.step}`);
        return { code: 0, output: "" };
      },
      wait: async () => undefined,
      log: () => undefined,
    });
    expect(code).toBe(0);
    expect(events).toEqual([
      "connect",
      "end",
      "run shared",
      "connect",
      "end",
      "run mainnet",
      "connect",
      "end",
      "run preprod",
    ]);
  });

  it("refuses a step whose guard read fails, and runs nothing after it", async () => {
    const log: string[] = [];
    const runStep = vi.fn(async () => ({ code: 0, output: "" }));
    const code = await deployNetworkLayout({
      env: validEnv,
      steps,
      connect: async () => {
        throw new Error("connection refused");
      },
      runStep,
      wait: async () => undefined,
      log: (message) => log.push(message),
    });
    expect(code).toBe(1);
    expect(runStep).not.toHaveBeenCalled();
    expect(log).toHaveLength(1);
    expect(log[0]).toContain('schema "shared"');
  });
});

describe("network deploy guard, row 6: ledger names", () => {
  const layout = {
    shared: "shared",
    mainnet: "mainnet",
    preprod: "preprod",
    preprodOn: false,
  };

  /** A target schema whose ledger holds the given finished rows. */
  function ledgerConnection(names: string[]): NetworkDeployGuardDb {
    return {
      async query<Row>(sql: string) {
        if (sql.includes("to_regclass")) {
          return {
            rows: [
              {
                target_ledger: true,
                public_ledger: false,
                shared_ledger: true,
                relations: 3,
                types: 1,
              },
            ] as Row[],
          };
        }
        if (sql.includes("_prisma_migrations")) {
          return {
            rows: names.map((migration_name) => ({
              migration_name,
              finished: true,
            })) as Row[],
          };
        }
        return { rows: [] as Row[] };
      },
    };
  }

  it.each([
    ["differs only in case", "20260101000000_SHARED_ENUM"],
    ["shares only the timestamp", "20260101000000_network_table"],
  ])("refuses a ledger name that %s", async (_case, name) => {
    const verdict = await guardNetworkDeployStep(ledgerConnection([name]), {
      step: "shared",
      layout,
      migrationNames: ["20260101000000_shared_enum"],
      sharedDeployed: false,
    });
    expect(verdict).toMatchObject({ ok: false, row: 6 });
  });

  it("accepts a ledger that holds only this set's names", async () => {
    const verdict = await guardNetworkDeployStep(
      ledgerConnection(["20260101000000_shared_enum"]),
      {
        step: "shared",
        layout,
        migrationNames: [
          "20260101000000_shared_enum",
          "20260101000100_shared_table",
        ],
        sharedDeployed: false,
      },
    );
    expect(verdict).toEqual({ ok: true, unfinished: [] });
  });
});
