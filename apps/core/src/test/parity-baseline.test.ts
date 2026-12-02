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
  recordedWriteSkeleton,
  recordingBaseline,
  withoutRecordedFields,
  writeRecordedBaseline,
} from "./parity-baseline";

afterEach(() => vi.unstubAllEnvs());

function enableRecording(phase = "write") {
  vi.stubEnv("CI", undefined);
  vi.stubEnv("RECORD_BASE", "1");
  vi.stubEnv(
    "PARITY_RECORD_RUN",
    `${process.pid}:${relative(fileURLToPath(new URL("../..", import.meta.url)), expect.getState().testPath!)}`,
  );
  vi.stubEnv("PARITY_RECORD_PHASE", phase);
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
    const message = failure(() =>
      expectRecordedParity(
        { statements: ["SELECT bound-secret"] },
        { statements: [] },
        { business },
      ),
    );
    expect(message).not.toContain("bound-secret");
    expect(message).toContain(baselineCommand());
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
      { result: 1, statements: [{ sql: "SELECT one" }, { sql: "SELECT two" }] },
      { result: 1, statements: [{ sql: "SELECT two" }, { sql: "SELECT one" }] },
      { business },
    ),
  ).toThrow("order differs");
  for (const binding of ["values", "bindings", "binds"]) {
    expect(() =>
      expectRecordedParity(
        {
          result: 1,
          statements: [{ sql: "SELECT one", [binding]: ["secret-a"] }],
        },
        {
          result: 1,
          statements: [{ sql: "SELECT one", [binding]: ["secret-b"] }],
        },
        { business },
      ),
    ).toThrow("bindings differs");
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

it("prints check-first guidance without a command or reversible values for business changes", () => {
  const message = failure(() =>
    expectRecordedParity(
      { balance: "9" },
      { balance: "10" },
      { business: (value) => value },
    ),
  );
  expect(message).toContain("business result differs; $.balance: differs");
  expect(message).toContain("check the business result first");
  expect(message).not.toContain("test:record-baseline");
  expect(message).not.toContain("values redacted");
});

it.each(["inOrder", "ordered", "after"])(
  "does not confuse %s with a changed order",
  (key) => {
    const message = failure(() =>
      expectRecordedParity(
        { lookup: { [key]: [{ sql: "SELECT 1" }] } },
        { lookup: { [key]: [] } },
        { business: (value) => withoutRecordedFields(value, ["lookup"]) },
      ),
    );
    expect(message).toContain("SQL list differs");
    expect(message).not.toContain(": order differs");
  },
);

it.each([
  [
    { statements: { transactions: [[{ sql: "BEGIN" }, { sql: "COMMIT" }]] } },
    { statements: { transactions: [] } },
  ],
  [
    { sql: [{ text: "BEGIN" }, { text: "ROLLBACK" }] },
    { sql: [{ text: "BEGIN" }, { text: "COMMIT" }] },
  ],
  [{ txBoundaries: ["BEGIN", "COMMIT"] }, { txBoundaries: [] }],
  [{ fanOut: [1] }, { fanOut: [2] }],
  [{ sendOrder: [1, 2] }, { sendOrder: [2, 1] }],
  [{ sentBeforeAnswered: [true] }, { sentBeforeAnswered: [false] }],
  [
    { statements: [{ sql: "SELECT 1 FOR UPDATE", values: ["secret-a"] }] },
    { statements: [{ sql: "SELECT 1 FOR UPDATE", values: ["secret-b"] }] },
  ],
  [
    {
      statements: {
        transactions: [
          [
            { sql: "BEGIN" },
            { sql: "UPDATE x", values: ["secret-a"] },
            { sql: "ROLLBACK" },
          ],
        ],
      },
    },
    {
      statements: {
        transactions: [
          [
            { sql: "BEGIN" },
            { sql: "UPDATE x", values: ["secret-b"] },
            { sql: "ROLLBACK" },
          ],
        ],
      },
    },
  ],
])(
  "protects transaction / concurrency / locking contracts %#",
  (actual, expected) => {
    const message = failure(() =>
      expectRecordedParity(actual, expected, { business: () => ({}) }),
    );
    expect(message).toContain(
      "transaction grouping / concurrency / locking differs: this can be a real change in what commits together",
    );
    expect(message).not.toContain("results are identical");
    expect(message).not.toContain("test:record-baseline");
    expect(message).not.toContain("secret-");
  },
);

it("the command comparison pass collects every business case without writing fixtures", () => {
  enableRecording("check");
  const directory = mkdtempSync(join(tmpdir(), "parity-check-"));
  try {
    const report = join(directory, "report.jsonl");
    vi.stubEnv("PARITY_RECORD_REPORT", report);
    expect(recordingBaseline()).toBe(false);
    expectRecordedParity(
      { balance: 9, statements: [] },
      { balance: 10, statements: [] },
      {
        caseName: "first",
        business: (value) => withoutRecordedFields(value, ["statements"]),
      },
    );
    expectRecordedParity(
      { sql: [{ text: "BEGIN" }] },
      { sql: [] },
      { caseName: "second", business: () => ({}) },
    );
    const entries = readFileSync(report, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(entries.map((entry) => entry.caseName)).toEqual(["first", "second"]);
    expect(entries[0].paths).toEqual(["$.balance"]);
    expect(entries[1].paths.join()).toContain("$.sql.grouping");
    expectRecordedParity(
      { rows: [] },
      { rows: {} },
      { caseName: "type", business: (value) => value },
    );
    expect(
      JSON.parse(readFileSync(report, "utf8").trim().split("\n").at(-1)!).paths,
    ).toEqual(["$.rows"]);
    expect(() =>
      writeRecordedBaseline(join(directory, "fixture.json"), {}),
    ).toThrow("file-scoped");
  } finally {
    rmSync(directory, { recursive: true });
  }
});

it("an added read's send-order count is statements-only while changed grouping stays protected", () => {
  const business = (value: unknown) =>
    withoutRecordedFields(value, ["sendOrder"]);
  expect(() =>
    expectRecordedParity(
      { sendOrder: ["2 call in transaction 0"] },
      { sendOrder: ["1 call in transaction 0"] },
      { business },
    ),
  ).toThrow("only the recorded statements changed");
  const message = failure(() =>
    expectRecordedParity(
      { sendOrder: ["1 call outside"] },
      { sendOrder: ["1 call in transaction 0"] },
      { business },
    ),
  );
  expect(message).toContain(
    "transaction grouping / concurrency / locking differs",
  );
});

it("ignores added reads inside a transaction but protects write membership and lock order", () => {
  const write = { sql: "UPDATE credit SET amount = $1", values: ["1"] };
  const lock = { sql: "SELECT id FROM credit FOR UPDATE", values: ["id"] };
  const begin = { sql: "BEGIN" },
    commit = { sql: "COMMIT" };
  const expected = {
    statements: {
      transactions: [[begin, lock, write, commit]],
      outsideTransactions: [],
    },
  };
  const business = () => ({});
  expect(() =>
    expectRecordedParity(
      {
        statements: {
          transactions: [[begin, { sql: "SELECT 1" }, lock, write, commit]],
          outsideTransactions: [],
        },
      },
      expected,
      { business },
    ),
  ).toThrow("only the recorded statements changed");
  for (const actual of [
    {
      statements: {
        transactions: [[begin, write, commit]],
        outsideTransactions: [],
      },
    },
    {
      statements: {
        transactions: [[begin, write, lock, commit]],
        outsideTransactions: [],
      },
    },
    {
      statements: {
        transactions: [[begin, lock, commit]],
        outsideTransactions: [write],
      },
    },
    {
      statements: {
        transactions: [
          [begin, lock, commit],
          [begin, write, commit],
        ],
        outsideTransactions: [],
      },
    },
  ]) {
    const message = failure(() =>
      expectRecordedParity(actual, expected, { business }),
    );
    expect(message).toContain(
      "transaction grouping / concurrency / locking differs",
    );
    expect(message).not.toContain("test:record-baseline");
  }
});

it("ignores a uniform boundary offset but conservatively protects digest-only transaction lengths", () => {
  const expected = {
    txBoundaries: [
      { index: 10, text: "BEGIN" },
      { index: 20, text: "COMMIT" },
    ],
  };
  const business = () => ({});
  expect(() =>
    expectRecordedParity(
      {
        txBoundaries: [
          { index: 11, text: "BEGIN" },
          { index: 21, text: "COMMIT" },
        ],
      },
      expected,
      { business },
    ),
  ).toThrow("only the recorded statements changed");
  expect(() =>
    expectRecordedParity(
      {
        txBoundaries: [
          { index: 10, text: "BEGIN" },
          { index: 21, text: "COMMIT" },
        ],
      },
      expected,
      { business },
    ),
  ).toThrow("transaction grouping / concurrency / locking differs");
});

it("read-only fan-out is statements-only while concurrent writes stay protected", () => {
  const business = () => ({});
  expect(() =>
    expectRecordedParity(
      { fanOut: [{ reads: 4, connections: 3, sentBeforeAnyAnswered: false }] },
      { fanOut: [{ reads: 3, connections: 3, sentBeforeAnyAnswered: true }] },
      { business },
    ),
  ).toThrow("only the recorded statements changed");
  expect(() =>
    expectRecordedParity(
      { fanOut: [{ writes: 2 }] },
      { fanOut: [{ writes: 1 }] },
      { business },
    ),
  ).toThrow("transaction grouping / concurrency / locking differs");
});

it.each(["FOR UPDATE", "FOR NO KEY UPDATE", "FOR SHARE", "FOR KEY SHARE"])(
  "protects %s locks in outside-transaction maps",
  (lock) => {
    expect(() =>
      expectRecordedParity(
        { statements: { outsideTransactions: { [`SELECT 1 ${lock}`]: 1 } } },
        { statements: { outsideTransactions: {} } },
        { business: () => ({}) },
      ),
    ).toThrow("transaction grouping / concurrency / locking differs");
  },
);

it.each([
  "WITH found AS (...) INSERT INTO credit",
  "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
  "BEGIN ISOLATION LEVEL SERIALIZABLE",
])("keeps opaque CTE / transaction contracts protected: %s", (sql) => {
  expect(() =>
    expectRecordedParity(
      { statements: [{ sql }] },
      { statements: [] },
      { business: () => ({}) },
    ),
  ).toThrow("transaction grouping / concurrency / locking differs");
});

it("write skeletons ignore reads while detecting swaps across unchanged transaction boundaries", () => {
  const begin = { text: "BEGIN" },
    commit = { text: "COMMIT" };
  const a = { text: "UPDATE a SET amount = $1", values: ["1"] };
  const b = { text: "UPDATE b SET amount = $1", values: ["2"] };
  const lock = { text: "SELECT id FROM a FOR UPDATE" };
  const raw = [begin, lock, a, commit, begin, b, commit];
  const digest = (statement: { text: string }) => JSON.stringify(statement);
  const expected = {
    txBoundaries: [0, 3, 4, 6],
    writeSkeleton: recordedWriteSkeleton(raw, digest),
    statementsOrdered: "base",
  };
  const business = (value: unknown) =>
    withoutRecordedFields(value, [
      "txBoundaries",
      "writeSkeleton",
      "statementsOrdered",
    ]);
  const withRead = [
    begin,
    { text: "SELECT 1" },
    lock,
    a,
    commit,
    begin,
    b,
    commit,
  ];
  expect(() =>
    expectRecordedParity(
      {
        ...expected,
        txBoundaries: [0, 4, 5, 7],
        writeSkeleton: recordedWriteSkeleton(withRead, digest),
        statementsOrdered: "read added",
      },
      expected,
      { business },
    ),
  ).toThrow("only the recorded statements changed");
  for (const mutation of [
    [begin, lock, b, commit, begin, a, commit],
    [begin, lock, { text: "DELETE FROM a" }, commit, begin, b, commit],
    [begin, a, lock, commit, begin, b, commit],
  ]) {
    const message = failure(() =>
      expectRecordedParity(
        {
          ...expected,
          writeSkeleton: recordedWriteSkeleton(mutation, digest),
          statementsOrdered: "changed",
        },
        expected,
        { business },
      ),
    );
    expect(message).toContain(
      "transaction grouping / concurrency / locking differs",
    );
    expect(message).not.toContain("test:record-baseline");
  }
});

it("protects indexed writes and their pending peers while reads may move", () => {
  const queries = [
    { sql: "begin-digest", contract: "write", pending: [] as number[] },
    { sql: "read-digest", contract: null, pending: [] as number[] },
    { sql: "write-a-digest", contract: "write", pending: [] as number[] },
    { sql: "write-b-digest", contract: "write", pending: [] as number[] },
    { sql: "commit-digest", contract: "write", pending: [] as number[] },
  ];
  const expected = { queries, transactions: [[0, 1, 2, 3, 4]] };
  const business = () => ({});
  for (const actual of [
    { queries, transactions: [[0, 1, 2, 4]] },
    { queries, transactions: [[0, 1, 3, 2, 4]] },
    {
      ...expected,
      queries: queries.map((query, i) =>
        i === 3 ? { ...query, pending: [2] } : query,
      ),
    },
    {
      ...expected,
      queries: [
        ...queries,
        { sql: "new-write", contract: "write", pending: [] },
      ],
    },
  ]) {
    expect(() => expectRecordedParity(actual, expected, { business })).toThrow(
      "transaction grouping / concurrency / locking differs",
    );
  }
  expect(() =>
    expectRecordedParity(
      { queries, transactions: [[0, 2, 3, 1, 4]] },
      expected,
      { business },
    ),
  ).toThrow("only the recorded statements changed");
});

it("protects dictionary SQL in execution order rather than dictionary order", () => {
  const sql = ["BEGIN", "SELECT 1", "UPDATE a SET x = 1", "COMMIT"];
  const expected = { sql, ticks: [{ sequence: [0, 1, 2, 3] }] };
  expect(() =>
    expectRecordedParity(
      { sql, ticks: [{ sequence: [0, 2, 1, 3] }] },
      expected,
      { business: () => ({}) },
    ),
  ).toThrow("only the recorded statements changed");
  expect(() =>
    expectRecordedParity(
      { sql, ticks: [{ sequence: [0, 1, 3, 2] }] },
      expected,
      { business: () => ({}) },
    ),
  ).toThrow("transaction grouping / concurrency / locking differs");
});

it.each(["ordered", "parallel", "statements", "statementsOrdered"])(
  "conservatively protects opaque %s without a write skeleton",
  (key) => {
    expect(() =>
      expectRecordedParity(
        { [key]: "new-digest" },
        { [key]: "old-digest" },
        { business: () => ({}) },
      ),
    ).toThrow("transaction grouping / concurrency / locking differs");
  },
);

it("does not mistake hash-shaped read bindings for statement digests", () => {
  const read = {
    sql: "SELECT price WHERE unit = $1",
    values: ["a".repeat(64)],
  };
  expect(() =>
    expectRecordedParity(
      { lookup: [{ sql: "SELECT 1" }, read] },
      { lookup: [read] },
      { business: () => ({}) },
    ),
  ).toThrow("only the recorded statements changed");
});

it.each([
  { raw: { statementDigests: ["changed"] } },
  { statements: [{ sha256: "changed", bindings: [] }] },
  { statements: [{ sql: "a".repeat(64), values: [] }] },
])("protects opaque array statement identities %#", (actual) => {
  expect(() =>
    expectRecordedParity(actual, {}, { business: () => ({}) }),
  ).toThrow("transaction grouping / concurrency / locking differs");
});

it.each(["queries", "log", "driver", "statements"])(
  "finds writes on a %s read path without relying on the container name",
  (key) => {
    expect(() =>
      expectRecordedParity(
        { [key]: [{ text: "SELECT 1" }, { text: "UPDATE x SET y = 1" }] },
        { [key]: [{ text: "SELECT 1" }] },
        { business: () => ({}) },
      ),
    ).toThrow("transaction grouping / concurrency / locking differs");
  },
);

it.each([
  { statements: [{ sql: "UPDATE x SET y = $1", values: ["changed"] }] },
  { statements: [{ sql: "a".repeat(64), bindings: ["changed"] }] },
  { statements: [{ sha256: "opaque", bindings: ["changed"] }] },
  {
    queries: [
      { sql: "opaque", contract: "write", values: ["changed"], pending: [] },
    ],
    transactions: [],
  },
])("protects changed write or opaque-statement bindings %#", (actual) => {
  const expected = JSON.parse(
    JSON.stringify(actual).replaceAll("changed", "original"),
  );
  const message = failure(() =>
    expectRecordedParity(actual, expected, { business: () => ({}) }),
  );
  expect(message).toContain(
    "transaction grouping / concurrency / locking differs",
  );
  expect(message).not.toContain("original");
});

it("reports a new case before calling a historical business adapter", () => {
  enableRecording("check");
  const directory = mkdtempSync(join(tmpdir(), "parity-new-case-"));
  try {
    const report = join(directory, "report.jsonl");
    vi.stubEnv("PARITY_RECORD_REPORT", report);
    const business = vi.fn(() => {
      throw new Error("historical case only");
    });
    expectRecordedParity({ rows: [] }, undefined, {
      caseName: "added",
      business,
    });
    expect(business).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(report, "utf8"))).toMatchObject({
      caseName: "added",
      paths: ["$: new case"],
    });
  } finally {
    rmSync(directory, { recursive: true });
  }
});

it.each([
  "pg_advisory_xact_lock",
  "pg_try_advisory_lock_shared",
  "pg_advisory_unlock_all",
])("protects advisory lock operation %s", (name) => {
  expect(() =>
    expectRecordedParity(
      { sql: [{ text: `SELECT ${name}(1)` }] },
      { sql: [] },
      { business: () => ({}) },
    ),
  ).toThrow("transaction grouping / concurrency / locking differs");
});

it.each([
  { statementPrefixes: ["SELECT other"], statementCount: 1 },
  { statementPrefixes: undefined, statementCount: 2 },
])(
  "keeps prefix-only and count-only SQL captures conservative %#",
  (actual) => {
    const expected = {
      statementPrefixes: actual.statementPrefixes
        ? ["SELECT original"]
        : undefined,
      statementCount: 1,
    };
    expect(() =>
      expectRecordedParity(actual, expected, { business: () => ({}) }),
    ).toThrow("transaction grouping / concurrency / locking differs");
  },
);

it.each([
  "UPDATE x SET y = 1",
  "LOCK TABLE x IN SHARE MODE",
  "SELECT 1 FOR UPDATE",
])(
  "protects a new contract statement in a read-only queries path: %s",
  (sql) => {
    expect(() =>
      expectRecordedParity(
        { queries: [{ sql: "SELECT 1" }, { sql }] },
        { queries: [{ sql: "SELECT 1" }] },
        { business: () => ({}) },
      ),
    ).toThrow("transaction grouping / concurrency / locking differs");
  },
);
