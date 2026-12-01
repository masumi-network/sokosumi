import { spawn } from "node:child_process";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { $Enums } from "@sokosumi/database";
import {
  type Connect,
  controlOf,
  PlanRefusal,
  prismaModels,
  runPreprodReset,
  taggedNetworkTables,
  taggedSharedTables,
} from "@sokosumi/database/preprod-reset";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getEnv } from "../../src/config/env";
import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
  readPreprodControl,
} from "../../src/helpers/preprod-control";
import type { DbClient } from "../../src/lib/db/prisma";
import { networkKey } from "../../src/lib/network";
import { PURCHASE_DIFF_SYNC_METADATA_KEY } from "../../src/services/job-purchase-diff.service";
import { SETTLED_TURN_STATUSES } from "../../src/services/soko-bot-lab-scenario.service";
import { expectCoreLog } from "../../src/test/core-log";
import { CORE_VALUES, preprodResetConfig } from "../preprod-reset.mjs";

const SPLIT = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const URL = "postgresql://fixture@127.0.0.1/fixture";

/** A `pg` double that fails the test when a connection is opened. */
const noConnection: Connect = () => {
  throw new Error("a connection was opened");
};

async function run(args: string[], url: string | undefined, env = SPLIT) {
  const lines: string[] = [];
  const code = await runPreprodReset(args, url, () => preprodResetConfig(env), {
    connect: noConnection,
    log: (line) => lines.push(line),
    error: (line) => lines.push(line),
  });
  return { code, lines };
}

describe("preprod-reset.mts", () => {
  it.each([
    ["an unknown word", ["run", "--allow-host", "127.0.0.1"], URL, /Usage/],
    ["no --allow-host", ["plan"], URL, /Usage/],
    [
      "no PREPROD_RESET_URL",
      ["plan", "--allow-host", "127.0.0.1"],
      undefined,
      /Set PREPROD_RESET_URL/,
    ],
  ])("refuses %s with exit 1 and one line", async (_label, args, url, line) => {
    const { code, lines } = await run(args, url);
    expect(code).toBe(1);
    expect(lines).toEqual([expect.stringMatching(line)]);
  });

  it("refuses today's layout, read as Core reads it, before connecting", async () => {
    const { code, lines } = await run(
      ["plan", "--allow-host", "127.0.0.1"],
      URL,
      {
        DATABASE_SCHEMA_SHARED: "",
        DATABASE_SCHEMA_MAINNET: "",
        DATABASE_SCHEMA_PREPROD: "",
      },
    );
    expect(code).toBe(1);
    expect(lines).toEqual([expect.stringMatching(/^Refused at row 2 /)]);
  });

  it("takes the schema names from Core's layout variables", async () => {
    expect((await preprodResetConfig(SPLIT)).schemas).toEqual({
      shared: "shared",
      mainnet: "mainnet",
      preprod: "preprod",
    });
  });

  it("holds every copied value equal to Core's", async () => {
    expect(CORE_VALUES).toEqual({
      keyPrefix: networkKey("preprod", ""),
      pauseKey: PREPROD_PAUSE_KEY,
      generationKey: PREPROD_GENERATION_KEY,
      purchaseDiffKey: networkKey("preprod", PURCHASE_DIFF_SYNC_METADATA_KEY),
      settledTurnStatuses: SETTLED_TURN_STATUSES,
    });
    expect((await preprodResetConfig(process.env)).lockTimeoutMs).toBe(
      getEnv().LOCK_TIMEOUT,
    );
  });

  it("hands the plan every tagged table of Prisma's model list", async () => {
    const config = await preprodResetConfig(SPLIT);
    expect(config.taggedTables).toEqual(taggedSharedTables(prismaModels()));
    expect(config.networkTaggedTables).toEqual(
      taggedNetworkTables(prismaModels()),
    );
    expect(config.taggedTables.length).toBeGreaterThan(0);
    expect(config.networkTaggedTables).toContain("task_event_charge");
  });

  it("deletes by one prefix that leaves the pause and the generation", async () => {
    const config = await preprodResetConfig(SPLIT);
    expect(config.keyPrefix).toBe(networkKey("preprod", ""));
    expect(config.pauseKey.startsWith(config.keyPrefix)).toBe(false);
    expect(config.generationKey.startsWith(config.keyPrefix)).toBe(false);
    expect(config.purchaseDiffKey.startsWith(config.keyPrefix)).toBe(true);
  });

  it("counts every turn status outside Core's settled list as live", async () => {
    const { settledTurnStatuses } = await preprodResetConfig(SPLIT);
    const statuses: string[] = Object.values($Enums.SokoBotTurnStatus);
    expect(
      settledTurnStatuses.every((status) => statuses.includes(status)),
    ).toBe(true);
    expect(
      statuses.filter((status) => !settledTurnStatuses.includes(status)),
    ).toEqual(
      expect.arrayContaining([
        "QUEUED",
        "STARTING",
        "RUNNING",
        "CANCEL_REQUESTED",
      ]),
    );
  });
});

describe("the plan's copy of controlOf", () => {
  const generations = [
    undefined,
    null,
    "",
    "0",
    "00",
    "007",
    "5",
    "-1",
    "+1",
    "1.0",
    "1e3",
    "x",
    "9007199254740991",
    "9007199254740992",
  ];
  const pauses = [undefined, null, "open", "paused", "OPEN"];
  const cases = generations.flatMap((generation) =>
    pauses.map((pause) => [generation, pause] as const),
  );

  it("covers 70 combinations", () => {
    expect(cases).toHaveLength(70);
  });

  it.each(cases)(
    "agrees with Core's reader for generation %j and pause %j",
    async (generation, pause) => {
      const rows = [
        ...(pause === undefined
          ? []
          : [{ key: PREPROD_PAUSE_KEY, cursorId: pause }]),
        ...(generation === undefined
          ? []
          : [{ key: PREPROD_GENERATION_KEY, cursorId: generation }]),
      ];
      const db = {
        syncMetadata: { findMany: async () => rows },
      } as unknown as DbClient;
      const core = await readPreprodControl(db);
      let copy: unknown;
      try {
        copy = controlOf(rows, PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY);
      } catch (error) {
        expect(error).toBeInstanceOf(PlanRefusal);
        copy = { state: "unavailable" };
        // Core records why it is unavailable.
        expectCoreLog(
          "error",
          "Could not read the Preprod pause and generation",
        );
      }
      expect(copy).toEqual(core);
    },
  );
});

describe("the command as a process", () => {
  let server: Server;
  let connections: number;
  let port: number;

  beforeEach(async () => {
    connections = 0;
    server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  /** Without Core's other settings; every address it could reach listens here. */
  function command(args: string[], env: Record<string, string> = {}) {
    const listener = `127.0.0.1:${port}`;
    const child = spawn(
      join(import.meta.dirname, "../../node_modules/.bin/tsx"),
      ["scripts/preprod-reset.mts", ...args],
      {
        cwd: join(import.meta.dirname, "../.."),
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          PREPROD_RESET_URL: `postgresql://fixture@${listener}/fixture`,
          DATABASE_URL: `postgresql://fixture@${listener}/core`,
          SENTRY_DSN: `http://key@${listener}/1`,
          OTEL_EXPORTER_OTLP_ENDPOINT: `http://${listener}`,
          ...env,
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    return new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve) =>
        child.on("close", (code) => resolve({ code, stdout, stderr })),
    );
  }

  it.each([
    [
      "an invalid command",
      ["run", "--allow-host", "127.0.0.1"],
      {},
      /^Refused at row 1 \(arguments\): Usage/,
    ],
    [
      "a host not allowed",
      ["plan", "--allow-host", "elsewhere"],
      {},
      /^Refused at row 1 \(database URL\)/,
    ],
    [
      "today's layout",
      ["plan", "--allow-host", "127.0.0.1"],
      { DATABASE_SCHEMA_SHARED: "public" },
      /^Refused at row 2 \(schema names\)/,
    ],
  ])(
    "refuses %s in one line with no connection",
    async (_label, args, env, line) => {
      const { code, stdout, stderr } = await command(args, env);
      expect(code).toBe(1);
      expect(stdout).toBe("");
      expect(stderr.trimEnd().split("\n")).toEqual([
        expect.stringMatching(line),
      ]);
      expect(connections).toBe(0);
    },
    30_000,
  );
});
