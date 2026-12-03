import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  baselineCommand,
  baselineValue,
  expectRecordedParity,
  recordingBaseline,
  withoutRecordedFields,
  writeRecordedBaseline,
} from "./parity-baseline";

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
    const actual = { balance: 1, statements: ["new"] };
    const expected = { balance: 1, statements: ["old"] };
    vi.stubEnv("PARITY_SQL", undefined);
    expectRecordedParity(actual, expected, { business });
    vi.stubEnv("PARITY_SQL", "1");
    expect(
      failure(() => expectRecordedParity(actual, expected, { business })),
    ).toContain(`results are identical; re-record with ${baselineCommand()}`);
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
});
