import type * as childProcessModule from "node:child_process";
import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  MIGRATE_DEPLOY_RETRY_DELAYS_MS,
  migrateDeployWithRetry,
} from "../src/helpers/migrate-deploy-retry.js";
import { PLACED_MARKER, runDeployAttempt } from "./migrate-deploy.js";

let onSpawnChild: ((child: childProcessModule.ChildProcess) => void) | null =
  null;

vi.mock("node:child_process", async () => {
  const actual =
    await vi.importActual<typeof childProcessModule>("node:child_process");
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => {
      const child = actual.spawn(...args);
      onSpawnChild?.(child);
      return child;
    },
  };
});

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const tsxBin = path.join(packageRoot, "node_modules/.bin/tsx");
const deployScript = path.join(packageRoot, "scripts/migrate-deploy.ts");
const childDeadline = 30_000;

const PLACED_LINES = [
  "legacy deploy refused: placed database",
  "This database already uses the Network layout. Merge main into this branch after the Network switch has merged, then deploy again.",
].join("\n");

function createControlledPrisma() {
  const dir = mkdtempSync(path.join(tmpdir(), "sokosumi-legacy-check-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const recordPath = path.join(dir, "migrate-started");
  const prismaPath = path.join(dir, "prisma");
  writeFileSync(
    prismaPath,
    `#!${process.execPath}
const fs = require("node:fs");
const net = require("node:net");

if (process.argv[2] !== "db") {
  fs.writeFileSync(${JSON.stringify(recordPath)}, "started");
  process.exit(0);
}

const mode = process.env.CHECK_MODE;
if (mode === "stdout-marker") {
  process.stdout.end("Error: ERROR: " + ${JSON.stringify(PLACED_MARKER)} + "\\n", () => {
    process.exit(1);
  });
} else if (mode === "signal") {
  process.kill(process.pid, "SIGKILL");
} else if (mode === "early-marker-then-more") {
  const trailing = "more check output\\n".repeat(16_384);
  process.stdout.end(
    "Error: ERROR: " + ${JSON.stringify(PLACED_MARKER)} + "\\n" + trailing,
    () => {
      process.exit(1);
    },
  );
} else if (mode === "split-marker") {
  const chunks = JSON.parse(process.env.CHECK_CHUNKS ?? "[]");
  const socket = net.createConnection(
    Number(process.env.CHECK_CONTROL_PORT),
    "127.0.0.1",
  );
  let index = 0;
  let pending = "";
  socket.on("data", (data) => {
    pending += data.toString("utf8");
    while (pending.includes("\\n")) {
      pending = pending.slice(pending.indexOf("\\n") + 1);
      if (index < chunks.length) {
        process.stdout.write(chunks[index++]);
      } else {
        socket.end();
        process.stdout.end(() => process.exit(1));
      }
    }
  });
} else {
  process.exit(1);
}
`,
  );
  chmodSync(prismaPath, 0o755);
  return { dir, recordPath };
}

async function runEntryWithControlledPrisma(
  stubDir: string,
  extraEnv: Record<string, string>,
) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env.PATH = `${stubDir}${path.delimiter}${env.PATH ?? ""}`;
  Object.assign(env, extraEnv);
  try {
    const { stdout, stderr } = await execFileAsync(tsxBin, [deployScript], {
      cwd: packageRoot,
      env,
      timeout: childDeadline,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    return {
      code: typeof failure.code === "number" ? failure.code : 1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

describe("legacy migrate deploy entry", () => {
  afterEach(() => {
    onSpawnChild = null;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("the committed placement read carries the entry's marker", () => {
    const read = readFileSync(
      new URL("read-network-placement.sql", import.meta.url),
      "utf8",
    );
    expect(read).toContain(PLACED_MARKER);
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

  it.each([
    [
      "another Prisma code",
      "Error: P1000\n\nAuthentication failed\nError: P1003\n",
    ],
    [
      "a SQL error",
      "Error: ERROR: relation missing\nError: P1003\n\nDatabase `x` does not exist\n",
    ],
  ])(
    "starts no migrate deploy when the first Prisma error header is %s",
    async (_label, checkStderr) => {
      vi.spyOn(process.stderr, "write").mockReturnValue(true);
      const runDeploy = vi.fn(async () => ({ code: 0, output: "" }));

      const result = await runDeployAttempt(
        async () => ({
          code: 1,
          stdout: "",
          stderr: checkStderr,
          output: `\n${checkStderr}`,
        }),
        runDeploy,
      );

      expect(result.code).toBe(1);
      expect(runDeploy).not.toHaveBeenCalled();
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

  it(
    "refuses with the two refusal lines and never starts migrate deploy when the placed marker arrives on stdout",
    async () => {
      const { dir, recordPath } = createControlledPrisma();
      const result = await runEntryWithControlledPrisma(dir, {
        CHECK_MODE: "stdout-marker",
      });

      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe(`${PLACED_LINES}\n`);
      expect(existsSync(recordPath)).toBe(false);
    },
    childDeadline,
  );

  it(
    "treats a placement check ended by a signal as a failed read and never starts migrate deploy",
    async () => {
      const { dir, recordPath } = createControlledPrisma();
      const result = await runEntryWithControlledPrisma(dir, {
        CHECK_MODE: "signal",
      });

      expect(result.code).toBe(1);
      expect(result.stderr).not.toContain("legacy deploy refused");
      expect(existsSync(recordPath)).toBe(false);
    },
    childDeadline,
  );

  it(
    "refuses when the placed marker arrives in an early stdout chunk followed by more output",
    async () => {
      const { dir, recordPath } = createControlledPrisma();
      const result = await runEntryWithControlledPrisma(dir, {
        CHECK_MODE: "early-marker-then-more",
      });

      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe(`${PLACED_LINES}\n`);
      expect(existsSync(recordPath)).toBe(false);
    },
    childDeadline,
  );

  it(
    "refuses when the placed marker is split across multiple stdout chunks",
    async () => {
      const { dir, recordPath } = createControlledPrisma();
      const chunks = [
        "Error: ERROR: SOKOSUMI_LEGACY_",
        "DEPLOY_PLACED_",
        "DATABASE\n",
      ];
      const expectedLengths = chunks.map(
        (_, i) => chunks.slice(0, i + 1).join("").length,
      );

      let controlSocket: Socket | null = null;
      const server = createServer((socket) => {
        controlSocket = socket;
        socket.write("next\n");
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      onTestFinished(() => {
        controlSocket?.destroy();
        return new Promise<void>((resolve) => server.close(() => resolve()));
      });
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;

      // Register after the entry attaches its stdout listener so each chunk is
      // processed by the entry before the child writes the next one.
      let received = "";
      let acked = 0;
      onSpawnChild = (child) => {
        onSpawnChild = null;
        queueMicrotask(() => {
          child.stdout?.on("data", (chunk: Buffer) => {
            received += chunk.toString("utf8");
            while (
              acked < expectedLengths.length &&
              received.length >= expectedLengths[acked]
            ) {
              acked += 1;
              controlSocket?.write("next\n");
            }
          });
        });
      };

      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.stubEnv("PATH", `${dir}${path.delimiter}${process.env.PATH ?? ""}`);
      vi.stubEnv("CHECK_MODE", "split-marker");
      vi.stubEnv("CHECK_CONTROL_PORT", String(port));
      vi.stubEnv("CHECK_CHUNKS", JSON.stringify(chunks));

      const code = await migrateDeployWithRetry({
        run: () => runDeployAttempt(),
        wait: vi.fn(async () => {}),
        log: vi.fn(),
        delaysMs: [1, 2],
      });

      expect(code).toBe(1);
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).not.toHaveBeenCalled();
      expect(errors).toHaveBeenCalledWith(PLACED_LINES);
      expect(existsSync(recordPath)).toBe(false);
    },
    childDeadline,
  );
});
