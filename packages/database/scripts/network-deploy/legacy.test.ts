import { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MIGRATE_DEPLOY_RETRY_DELAYS_MS,
  migrateDeployWithRetry,
} from "../../src/helpers/migrate-deploy-retry.js";
import { runDeployAttempt } from "../migrate-deploy.js";
import { refuseLegacyDeployOnPlacedDatabase } from "./legacy.js";

function clientWithQuery(run: () => Promise<unknown>): Pick<Client, "query"> {
  const db = new Client();
  vi.spyOn(db, "query").mockImplementation((() => run()) as never);
  return db;
}

it("returns when the catalog check reports false", async () => {
  const db = clientWithQuery(async () => ({ rows: [{ placed: false }] }));
  await expect(refuseLegacyDeployOnPlacedDatabase(db)).resolves.toBeUndefined();
});

it("propagates a query error", async () => {
  const failure = new Error("connection closed");
  const db = clientWithQuery(async () => {
    throw failure;
  });
  await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toBe(failure);
});

it.each([
  ["empty rows", { rows: [] }],
  ["extra rows", { rows: [{ placed: false }, { placed: false }] }],
  ["missing rows", {}],
  ["undefined result", undefined],
  ["null placed", { rows: [{ placed: null }] }],
  ["string false", { rows: [{ placed: "false" }] }],
  ["numeric zero", { rows: [{ placed: 0 }] }],
  ["missing column", { rows: [{}] }],
  ["true placed", { rows: [{ placed: true }] }],
])("refuses when the catalog check returns %s", async (_label, response) => {
  const db = clientWithQuery(async () => response);
  await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
    /^legacy deploy refused: placed database$/,
  );
});

const PLACED_LINES = [
  "legacy deploy refused: placed database",
  "This database already uses the Network layout. Merge main into this branch after the Network switch has merged, then deploy again.",
].join("\n");

describe("legacy migrate deploy entry", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("runs migrate deploy with zero added output when the placement check succeeds", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let checkSettled = false;
    let checkSettledBeforeDeploy = false;
    const runCheck = vi.fn(async () => {
      await Promise.resolve();
      checkSettled = true;
      return {
        code: 0,
        stdout: "Script executed successfully.\n",
        stderr: "Loaded Prisma config from prisma.config.ts.\n",
        output:
          "Script executed successfully.\n\nLoaded Prisma config from prisma.config.ts.\n",
      };
    });
    const runDeploy = vi.fn(async () => {
      checkSettledBeforeDeploy = checkSettled;
      return {
        code: 0,
        output: "No pending migrations to apply.\n",
      };
    });

    const result = await runDeployAttempt(runCheck, runDeploy);

    expect(result).toEqual({
      code: 0,
      output: "No pending migrations to apply.\n",
    });
    expect(checkSettledBeforeDeploy).toBe(true);
    expect(runDeploy).toHaveBeenCalledTimes(1);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
  });

  it.each([
    [
      "plain marker",
      "Loaded Prisma config from prisma.config.ts.\n\nError: ERROR: SOKOSUMI_LEGACY_DEPLOY_PLACED_DATABASE\n",
    ],
    [
      "ANSI-coloured marker",
      "\u001b[1m\u001b[31mError: \u001b[39m\u001b[22mERROR: SOKOSUMI_LEGACY_DEPLOY_PLACED_DATABASE\n",
    ],
  ])(
    "exits 1 without starting migrate deploy or retrying when placed (%s)",
    async (_label, checkStderr) => {
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const runCheck = vi.fn(async () => ({
        code: 1,
        stdout: "",
        stderr: checkStderr,
        output: `\n${checkStderr}`,
      }));
      const runDeploy = vi.fn(async () => ({ code: 0, output: "" }));
      const wait = vi.fn(async () => {});

      const code = await migrateDeployWithRetry({
        run: () => runDeployAttempt(runCheck, runDeploy),
        wait,
        log: vi.fn(),
        delaysMs: [1, 2],
      });

      expect(code).toBe(1);
      expect(runDeploy).not.toHaveBeenCalled();
      expect(wait).not.toHaveBeenCalled();
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).not.toHaveBeenCalled();
      expect(errors).toHaveBeenCalledWith(PLACED_LINES);
    },
  );

  it.each([
    [
      "plain P1003",
      "Loaded Prisma config from prisma.config.ts.\n\nError: P1003\n\nDatabase `fresh_db` does not exist\n",
    ],
    [
      "ANSI-coloured P1003",
      "\u001b[1m\u001b[31mError: \u001b[39m\u001b[22mP1003\n\nDatabase `fresh_db` does not exist\n",
    ],
  ])(
    "starts migrate deploy with zero added output when the database does not exist (%s)",
    async (_label, checkStderr) => {
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const runCheck = vi.fn(async () => ({
        code: 1,
        stdout: "",
        stderr: checkStderr,
        output: `\n${checkStderr}`,
      }));
      const runDeploy = vi.fn(async () => ({
        code: 0,
        output: "PostgreSQL database fresh_db created\n",
      }));

      const result = await runDeployAttempt(runCheck, runDeploy);

      expect(result).toEqual({
        code: 0,
        output: "PostgreSQL database fresh_db created\n",
      });
      expect(runDeploy).toHaveBeenCalledTimes(1);
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["authentication failure (P1000)", "Error: P1000\n\nAuth failed\n"],
    ["TLS error (P1011)", "Error: P1011\n\nTLS handshake failed\n"],
    ["invalid URL (P1013)", "Error: P1013\n\nInvalid database string\n"],
    ["similar code prefix (P10030)", "Error: P10030\n"],
    ["SQL error", "Error: ERROR: division by zero\n"],
    ["empty output failure", ""],
  ])(
    "starts no migrate deploy and passes through output on %s",
    async (_label, checkStderr) => {
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      const runCheck = vi.fn(async () => ({
        code: 2,
        stdout: "",
        stderr: checkStderr,
        output: `\n${checkStderr}`,
      }));
      const runDeploy = vi.fn(async () => ({ code: 0, output: "" }));
      const wait = vi.fn(async () => {});

      const code = await migrateDeployWithRetry({
        run: () => runDeployAttempt(runCheck, runDeploy),
        wait,
        log: vi.fn(),
        delaysMs: [1, 2],
      });

      expect(code).toBe(2);
      expect(runDeploy).not.toHaveBeenCalled();
      expect(wait).not.toHaveBeenCalled();
      expect(stdout).not.toHaveBeenCalled();
      if (checkStderr) expect(stderr).toHaveBeenCalledWith(checkStderr);
      else expect(stderr).not.toHaveBeenCalled();
    },
  );

  it("retries on P1001, runs deploy once unplaced, and still refuses once placed", async () => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const unreachable = {
      code: 1,
      stdout: "",
      stderr:
        "Loaded Prisma config from prisma.config.ts.\n\nError: P1001\n\nCan't reach database server\n",
      output:
        "\nLoaded Prisma config from prisma.config.ts.\n\nError: P1001\n\nCan't reach database server\n",
    };

    // Unreachable -> unplaced -> deploy runs.
    let attempt = 0;
    const runDeployOk = vi.fn(async () => ({ code: 0, output: "applied" }));
    const okWaits: number[] = [];
    const okCode = await migrateDeployWithRetry({
      run: () =>
        runDeployAttempt(async () => {
          attempt += 1;
          return attempt === 1
            ? unreachable
            : { code: 0, stdout: "", stderr: "", output: "" };
        }, runDeployOk),
      wait: async (ms) => {
        okWaits.push(ms);
      },
      log: vi.fn(),
    });
    expect(okCode).toBe(0);
    expect(runDeployOk).toHaveBeenCalledTimes(1);
    expect(okWaits).toEqual(MIGRATE_DEPLOY_RETRY_DELAYS_MS.slice(0, 1));

    // Unreachable -> placed -> refused, no deploy child.
    attempt = 0;
    const runDeployPlaced = vi.fn(async () => ({ code: 0, output: "" }));
    const placedWaits: number[] = [];
    const placedCode = await migrateDeployWithRetry({
      run: () =>
        runDeployAttempt(async () => {
          attempt += 1;
          return attempt === 1
            ? unreachable
            : {
                code: 1,
                stdout: "",
                stderr:
                  "Error: ERROR: SOKOSUMI_LEGACY_DEPLOY_PLACED_DATABASE\n",
                output:
                  "\nError: ERROR: SOKOSUMI_LEGACY_DEPLOY_PLACED_DATABASE\n",
              };
        }, runDeployPlaced),
      wait: async (ms) => {
        placedWaits.push(ms);
      },
      log: vi.fn(),
    });
    expect(placedCode).toBe(1);
    expect(runDeployPlaced).not.toHaveBeenCalled();
    expect(placedWaits).toEqual(MIGRATE_DEPLOY_RETRY_DELAYS_MS.slice(0, 1));
    expect(errors).toHaveBeenCalledWith(PLACED_LINES);
  });
});
