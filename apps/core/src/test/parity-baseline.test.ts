import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  baselineUpdate,
  baselineValue,
  expectRecordedParity,
  recordingBaseline,
  withoutRecordedFields,
  writeRecordedBaseline,
} from "./parity-baseline";
import listed from "./parity-baseline-files.json" with { type: "json" };

it("lists every test that uses a parity recording", () => {
  const core = fileURLToPath(new URL("../..", import.meta.url));
  const suites = Object.keys(listed);
  const callers = globSync("src/**/*.test.ts", { cwd: core }).filter((file) => {
    if (
      [
        "src/test/parity-baseline.test.ts",
        "src/test/spend-comparison.test.ts",
      ].includes(file)
    )
      return false;
    const source = readFileSync(join(core, file), "utf8");
    return /from\s+["'][^"']*\/parity-baseline["']|\b(?:expectRecordedParity|baselineValue|baselineText|writeRecordedBaseline|comparingRecordedSql|recordingBaseline|inspectParityStatements|baseFile)\s*(?:\(|as\s+\w+)/.test(
      source,
    );
  });
  const changes = [
    ...callers
      .filter((file) => !suites.includes(file))
      .map((file) => `Add ${file} to parity-baseline-files.json`),
    ...suites
      .filter((file) => !callers.includes(file))
      .map((file) => `Remove ${file} from parity-baseline-files.json`),
  ];
  expect(changes).toEqual([]);
});

it("lists existing fixtures for each recorded suite", () => {
  const core = fileURLToPath(new URL("../..", import.meta.url));
  for (const [suite, fixtures] of Object.entries(listed)) {
    expect(fixtures, suite).not.toHaveLength(0);
    for (const file of fixtures) {
      expect(
        statSync(join(core, file), { throwIfNoEntry: false })?.isFile(),
        file,
      ).toBe(true);
    }
  }
});

it("prints the exact recorder command and every fixture for a suite", () => {
  const file = "src/routes/v1/jobs/reads.postgres.test.ts";
  const testPath = fileURLToPath(new URL(`../../${file}`, import.meta.url));
  const update = baselineUpdate(testPath);
  expect(update.split("\n")).toContain(
    `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline ${file}`,
  );
  expect(update).toContain("apps/core/src/routes/v1/jobs/reads.base.json");
  expect(update).toContain(
    "apps/core/src/routes/v1/jobs/reads-original-task.base.json",
  );
});

afterEach(() => vi.unstubAllEnvs());

function enableRecording() {
  vi.stubEnv("CI", undefined);
  vi.stubEnv("RECORD_BASE", "1");
  vi.stubEnv(
    "PARITY_RECORD_RUN",
    `${process.pid}:${relative(fileURLToPath(new URL("../..", import.meta.url)), expect.getState().testPath!)}`,
  );
}
function failure(work: () => void): string {
  try {
    work();
  } catch (error) {
    return String(error);
  }
  throw new Error("Expected the parity comparison to fail.");
}

describe("recorded parity baseline", () => {
  it("refuses explicit and empty CI values when recording is enabled", () => {
    vi.stubEnv("RECORD_BASE", "1");
    for (const ci of ["true", "", "false"]) {
      vi.stubEnv("CI", ci);
      expect(recordingBaseline).toThrow(
        "RECORD_BASE is refused when CI is set",
      );
    }
  });
  it("does not enable recording by default", () => {
    vi.stubEnv("RECORD_BASE", undefined);
    expect(recordingBaseline()).toBe(false);
  });
  it("preserves business fields whose names resemble SQL", () => {
    const data = {
      statements: ["select"],
      rows: { count: 2, values: ["kept"], sql: "a business value" },
    };
    expect(withoutRecordedFields(data, ["statements"])).toEqual({
      rows: data.rows,
    });
  });
  it("checks business results on every run and SQL only on request", () => {
    const business = (value: unknown) =>
      withoutRecordedFields(value, ["statements"]);
    const actual = {
      balance: 1,
      statements: [{ values: ["new-private-binding"] }],
    };
    const expected = {
      balance: 1,
      statements: [{ values: ["old-private-binding"] }],
    };
    vi.stubEnv("PARITY_SQL", undefined);
    expectRecordedParity(actual, expected, { business });
    vi.stubEnv("PARITY_SQL", "1");
    const message = failure(() =>
      expectRecordedParity(actual, expected, { business }),
    );
    expect(message).toContain(`Business results match.\n${baselineUpdate()}`);
    expect(message).toContain("$.statements[0].values[0]");
    expect(message).not.toContain("private-binding");
    for (const mode of [undefined, "1"]) {
      vi.stubEnv("PARITY_SQL", mode);
      const message = failure(() =>
        expectRecordedParity({ ...actual, balance: 2 }, expected, { business }),
      );
      expect(message).not.toContain("test:record-baseline");
      expect(message).toContain("expected");
    }
  });
});

it("the command refuses recording in CI before connecting to PostgreSQL", () => {
  const script = fileURLToPath(
    new URL("../../scripts/record-parity-baseline.mts", import.meta.url),
  );
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", script, "src/lib/credits/grant.postgres.test.ts"],
    { env: { ...process.env, CI: "true", RECORD_BASE: "1" }, encoding: "utf8" },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("RECORD_BASE is refused when CI is set");
});

it("writes identical bytes and preserves case, array and transaction order", () => {
  enableRecording();
  const directory = mkdtempSync(join(tmpdir(), "parity-baseline-"));
  try {
    const path = join(directory, "fixture.json");
    writeRecordedBaseline(path, { b: [2, 1], a: "value" });
    const first = readFileSync(path);
    writeRecordedBaseline(path, { b: [2, 1], a: "value" });
    expect(readFileSync(path)).toEqual(first);
    expect(JSON.parse(first.toString())).toEqual({ a: "value", b: [2, 1] });
  } finally {
    rmSync(directory, { recursive: true });
  }
});

it("updates only the selected case and refuses CI before touching its bytes", () => {
  enableRecording();
  const directory = mkdtempSync(join(tmpdir(), "parity-case-"));
  try {
    const path = join(directory, "fixture.json");
    writeRecordedBaseline(path, {
      today: { kept: { balance: "12" }, changed: { balance: "9" } },
    });
    baselineValue(path, { balance: "10" }, ["today", "changed"]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      today: { kept: { balance: "12" }, changed: { balance: "10" } },
    });
    const before = readFileSync(path);
    vi.stubEnv("CI", "true");
    expect(() =>
      baselineValue(path, { balance: "0" }, ["today", "kept"]),
    ).toThrow("RECORD_BASE is refused");
    expect(readFileSync(path)).toEqual(before);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

it("RECORD_BASE alone and a token naming another file cannot write", () => {
  vi.stubEnv("CI", undefined);
  vi.stubEnv("RECORD_BASE", "1");
  vi.stubEnv("PARITY_RECORD_RUN", undefined);
  expect(recordingBaseline()).toBe(false);
  enableRecording();
  vi.stubEnv("PARITY_RECORD_RUN", `${process.pid}:src/other.postgres.test.ts`);
  expect(recordingBaseline()).toBe(false);
  expect(() => writeRecordedBaseline("unused.json", {})).toThrow("file-scoped");
});

it("reports raw business and SQL changes per case, including a historical write", async () => {
  const { recordingSummary } = await import(
    "../../scripts/parity-recording-summary"
  );
  const before = Buffer.from(
    JSON.stringify({
      kept: { rows: [{ id: "<id 2>" }], statements: ["old"] },
      rollback: { rows: [{ status: "waiting" }], statements: [] },
      stable: { rows: [], statements: [] },
    }),
  );
  const after = Buffer.from(
    JSON.stringify({
      kept: { rows: [{ id: "<id 1>" }], statements: ["new"] },
      rollback: { rows: [{ status: "awake" }], statements: [] },
      stable: { rows: [], statements: [] },
    }),
  );
  expect(recordingSummary("grant.base.json", before, after)).toEqual({
    business: ["rollback"],
    sql: ["kept"],
  });
  const taskSpend = (observed: string, outcome: string) =>
    Buffer.from(
      JSON.stringify({
        today: {
          "wakes the task": { paused: { statements: [observed] } },
          "returns the result": { result: { statements: [outcome] } },
        },
      }),
    );
  expect(
    recordingSummary(
      "task-credits-spend.base.json",
      taskSpend("old", "old"),
      taskSpend("new", "new"),
    ),
  ).toEqual({
    business: ["today / returns the result"],
    sql: ["today / wakes the task"],
  });
});
