import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  it("explains SQL-only drift without printing bindings", () => {
    const business = (value: unknown) =>
      withoutRecordedFields(value, ["statements"]);
    expect(() =>
      expectRecordedParity(
        { balance: "10", statements: [{ values: ["bound-secret"] }] },
        { balance: "10", statements: [] },
        { business, caseName: "grant" },
      ),
    ).toThrow("only the recorded statements changed; results are identical");
    try {
      expectRecordedParity(
        { statements: ["bound-secret"] },
        { statements: [] },
        { business },
      );
    } catch (error) {
      expect(String(error)).not.toContain("bound-secret");
      expect(String(error)).toContain(baselineCommand());
    }
  });
  it("labels changed balances as business differences", () => {
    expect(() =>
      expectRecordedParity(
        { balance: "9", statements: [] },
        { balance: "10", statements: [] },
        { business: (value) => withoutRecordedFields(value, ["statements"]) },
      ),
    ).toThrow("business result differs");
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
  vi.stubEnv("CI", undefined);
  vi.stubEnv("RECORD_BASE", "1");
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
  vi.stubEnv("CI", undefined);
  vi.stubEnv("RECORD_BASE", "1");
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

it("classifies a changed business timestamp without discarding its value", () => {
  expect(() =>
    expectRecordedParity(
      { at: new Date(1), statements: [] },
      { at: new Date(2), statements: [] },
      { business: (value) => withoutRecordedFields(value, ["statements"]) },
    ),
  ).toThrow("business result differs");
});

it("distinguishes statement order from changed bindings without printing values", () => {
  const business = (value: unknown) =>
    withoutRecordedFields(value, ["statements"]);
  expect(() =>
    expectRecordedParity(
      { result: 1, statements: [{ sql: "one" }, { sql: "two" }] },
      { result: 1, statements: [{ sql: "two" }, { sql: "one" }] },
      { business },
    ),
  ).toThrow("order differs");
  for (const binding of ["values", "bindings", "binds"]) {
    expect(() =>
      expectRecordedParity(
        { result: 1, statements: [{ sql: "one", [binding]: ["secret-a"] }] },
        { result: 1, statements: [{ sql: "one", [binding]: ["secret-b"] }] },
        { business },
      ),
    ).toThrow("bindings differs");
  }
});
