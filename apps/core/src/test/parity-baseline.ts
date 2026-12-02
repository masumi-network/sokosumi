import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { expect } from "vitest";

function recordingPhase(): string | undefined {
  const run = process.env.PARITY_RECORD_RUN;
  if (process.env.CI !== undefined && (run || process.env.RECORD_BASE === "1"))
    throw new Error(
      "RECORD_BASE is refused when CI is set; parity baselines must be reviewed locally.",
    );
  const testPath = expect.getState().testPath;
  if (!run || !testPath) return undefined;
  const core = fileURLToPath(new URL("../..", import.meta.url));
  const separator = run.indexOf(":");
  if (
    !/^\d+$/.test(run.slice(0, separator)) ||
    run.slice(separator + 1) !== relative(core, testPath)
  )
    return undefined;
  return process.env.PARITY_RECORD_PHASE;
}

export function recordingBaseline(): boolean {
  return recordingPhase() === "write";
}

export function baselineCommand(
  testPath = expect.getState().testPath!,
): string {
  const core = fileURLToPath(new URL("../..", import.meta.url));
  return `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline ${relative(core, testPath)}`;
}

/** Paths are declared by each fixture adapter; no field name is implicitly discarded. */
export function withoutRecordedFields(
  value: unknown,
  paths: readonly string[],
): unknown {
  function visit(item: unknown, remaining: readonly string[][]): unknown {
    if (item === null || typeof item !== "object" || item instanceof Date)
      return item;
    if (Array.isArray(item))
      return item.map((row, i) =>
        visit(
          row,
          remaining
            .filter(([key]) => key === "*" || key === String(i))
            .map((path) => path.slice(1)),
        ),
      );
    return Object.fromEntries(
      Object.entries(item).flatMap(([key, child]) => {
        const matching = remaining
          .filter(([head]) => head === key || head === "*")
          .map((path) => path.slice(1));
        return matching.some((path) => path.length === 0)
          ? []
          : [[key, visit(child, matching)]];
      }),
    );
  }
  return visit(
    value,
    paths.map((path) => path.split(".")),
  );
}

/** A bounded location/type diff: never prints binding values or response bodies. */
function difference(
  actual: unknown,
  expected: unknown,
  path = "$",
  depth = 0,
): string {
  if (isDeepStrictEqual(actual, expected)) return "equal";
  if (
    depth < 8 &&
    actual !== null &&
    expected !== null &&
    typeof actual === "object" &&
    typeof expected === "object"
  ) {
    if (
      Array.isArray(actual) &&
      Array.isArray(expected) &&
      actual.length !== expected.length
    )
      return `${path}: length ${expected.length} -> ${actual.length}`;
    if (Array.isArray(actual) && Array.isArray(expected)) {
      const key = (item: unknown) =>
        JSON.stringify(item, (_key, value) =>
          typeof value === "bigint"
            ? String(value)
            : value !== null &&
                typeof value === "object" &&
                !Array.isArray(value)
              ? Object.fromEntries(
                  Object.entries(value).sort(([a], [b]) =>
                    a.localeCompare(b, "en"),
                  ),
                )
              : value,
        );
      if (isDeepStrictEqual(actual.map(key).sort(), expected.map(key).sort()))
        return `${path}: order changed (${actual.length} entries)`;
    }
    const here = Object.entries(actual);
    const there = new Map(Object.entries(expected));
    for (const [key, value] of here) {
      if (!there.has(key)) return `${path}.${key}: added`;
      if (!isDeepStrictEqual(value, there.get(key)))
        return difference(value, there.get(key), `${path}.${key}`, depth + 1);
      there.delete(key);
    }
    if (there.size) return `${path}.${there.keys().next().value}: removed`;
  }
  return `${path}: differs`;
}

export function expectRecordedParity(
  actual: unknown,
  expected: unknown,
  options: {
    caseName?: string;
    business?: (value: unknown) => unknown;
    part?: "SQL list / bindings / order" | "business result";
  } = {},
): void {
  const caseName =
    options.caseName ?? expect.getState().currentTestName ?? "recorded case";
  const business = options.business;
  const sameBusiness = business
    ? isDeepStrictEqual(business(actual), business(expected))
    : undefined;
  const concurrency = concurrencyProjection(actual);
  const expectedConcurrency = concurrencyProjection(expected);
  const sameConcurrency = isDeepStrictEqual(concurrency, expectedConcurrency);
  const businessDelta = business
    ? changedPaths(business(actual), business(expected))
    : options.part === "SQL list / bindings / order"
      ? []
      : changedPaths(actual, expected);
  const concurrencyDelta = changedPaths(concurrency, expectedConcurrency);
  if (recordingPhase() === "check") {
    const report = process.env.PARITY_RECORD_REPORT;
    if (!report) throw new Error("Missing parity comparison report.");
    if (businessDelta.length || concurrencyDelta.length)
      appendFileSync(
        report,
        JSON.stringify({
          file: relative(
            fileURLToPath(new URL("../..", import.meta.url)),
            expect.getState().testPath!,
          ),
          caseName,
          paths: [...businessDelta, ...concurrencyDelta],
        }) + "\n",
      );
    return;
  }
  const checkFirst =
    "If you did not intend this change, this is a real difference: check the business result first.";
  if (business) {
    expect(
      sameBusiness,
      `${caseName}: business result differs; ${difference(business(actual), business(expected))}\n${checkFirst}`,
    ).toBe(true);
  }
  expect(
    sameConcurrency,
    `${caseName}: transaction grouping / concurrency / locking differs: this can be a real change in what commits together; ${difference(concurrency, expectedConcurrency)}\n${checkFirst}`,
  ).toBe(true);
  const delta = difference(actual, expected);
  const part =
    options.part ??
    (business
      ? /\.(values|bindings|binds)\b/.test(delta)
        ? "bindings"
        : delta.includes(": order changed")
          ? "order"
          : "SQL list"
      : "business result");
  const identical =
    sameBusiness === true
      ? "only the recorded statements changed; results are identical\n"
      : "";
  const guidance =
    part === "business result"
      ? checkFirst
      : `This is a recorded parity baseline from the Network switch. If you changed this code path on purpose, re-record it with: ${baselineCommand()} and commit the fixture. ${checkFirst}`;
  expect(
    isDeepStrictEqual(actual, expected),
    `${caseName}: ${part} differs; ${delta}\n${identical}${guidance}`,
  ).toBe(true);
}

/** Preserve transaction membership and write/lock order without read positions. */
export function recordedWriteSkeleton<T extends { text: string }>(
  statements: readonly T[],
  digest: (statement: T) => string,
): string[][] {
  const groups: string[][] = [[]];
  for (const statement of statements) {
    const text = statement.text.trim();
    if (text === "BEGIN" || text.startsWith("BEGIN ")) groups.push([]);
    const locking = [
      "FOR UPDATE",
      "FOR NO KEY UPDATE",
      "FOR SHARE",
      "FOR KEY SHARE",
    ].some((marker) => text.includes(marker));
    if (!text.startsWith("SELECT ") || locking)
      groups.at(-1)!.push(digest(statement));
    if (["COMMIT", "ROLLBACK"].includes(text)) groups.push([]);
  }
  return groups;
}

/** Fixed recorded contract paths and literal driver markers, not a SQL parser. */
function concurrencyProjection(value: unknown): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  // shortcut: WITH may read or write; keep it protected until recordings include the driver command.
  const isWrite = (text: string) =>
    ["INSERT ", "UPDATE ", "DELETE ", "WITH "].some((prefix) =>
      text.startsWith(prefix),
    );
  const isLock = (text: string) =>
    ["FOR UPDATE", "FOR NO KEY UPDATE", "FOR SHARE", "FOR KEY SHARE"].some(
      (marker) => text.includes(marker),
    );
  function visit(item: unknown, path: string, recorded = false): void {
    if (item === null || typeof item !== "object") return;
    if (Array.isArray(item)) {
      if (recorded) {
        const statements = item.flatMap((entry) => {
          if (typeof entry === "string")
            return [{ text: entry, values: undefined, transaction: undefined }];
          if (!entry || typeof entry !== "object") return [];
          const text = entry.sql ?? entry.text;
          return typeof text === "string"
            ? [
                {
                  text,
                  values: entry.values ?? entry.bindings ?? entry.binds,
                  transaction: entry.transaction,
                },
              ]
            : [];
        });
        const contracts = statements.filter(
          ({ text }) =>
            ["BEGIN", "COMMIT", "ROLLBACK"].some(
              (marker) => text === marker || text.startsWith(`${marker} `),
            ) ||
            text.startsWith("SET TRANSACTION ") ||
            isWrite(text) ||
            isLock(text),
        );
        if (contracts.length)
          result[`${path}.grouping`] = contracts.map(
            ({ text, values, transaction }) => ({
              text,
              transaction,
              ...(isLock(text) ? { values } : {}),
            }),
          );
        if (statements.some(({ text }) => text === "ROLLBACK")) {
          let writeIndex = 0;
          for (const entry of statements)
            if (isWrite(entry.text))
              result[`${path}.rolledBack.${writeIndex++}.bindings`] =
                entry.values;
        }
      }
      item.forEach((entry, index) =>
        visit(entry, `${path}.${index}`, recorded),
      );
      return;
    }
    for (const [key, child] of Object.entries(item)) {
      const next = path ? `${path}.${key}` : key;
      if (key === "writeSkeleton") result[next] = child;
      else if (key === "txBoundaries" && "writeSkeleton" in item) continue;
      else if (key === "txBoundaries" && Array.isArray(child)) {
        // shortcut: digest-only fixtures lack individual writes; keep relative boundaries conservative until they record write identities.
        const first = child[0]?.index ?? 0;
        result[next] = child.map((entry) => ({
          ...entry,
          index:
            typeof entry.index === "number" ? entry.index - first : entry.index,
        }));
      } else if (key === "sendOrder" && Array.isArray(child)) {
        // Counts change when a read is added; transaction/flow order still stays protected.
        result[next] = child.map((entry) =>
          typeof entry === "string" ? entry.replace(/^\d+ /, "") : entry,
        );
      } else if (key === "fanOut" && Array.isArray(child)) {
        result[next] = child.filter(
          (entry) =>
            !entry ||
            typeof entry !== "object" ||
            !("reads" in entry) ||
            Object.keys(entry).some(
              (field) =>
                !["reads", "connections", "sentBeforeAnyAnswered"].includes(
                  field,
                ),
            ),
        );
      } else if (
        key === "outsideTransactions" &&
        child &&
        typeof child === "object" &&
        !Array.isArray(child)
      ) {
        result[next] = Object.fromEntries(
          Object.entries(child).filter(
            ([text]) => isWrite(text) || isLock(text),
          ),
        );
      } else if (["fanOut", "sentBeforeAnswered"].includes(key))
        result[next] = child;
      else if (key === "transactions" && Array.isArray(child) && recorded) {
        result[`${next}.length`] = child.length;
        visit(child, next, true);
      } else
        visit(
          child,
          next,
          recorded || ["statements", "sql", "lookup", "outside"].includes(key),
        );
    }
  }
  visit(value, "");
  return result;
}

function changedPaths(
  actual: unknown,
  expected: unknown,
  path = "$",
): string[] {
  if (isDeepStrictEqual(actual, expected)) return [];
  if (
    actual !== null &&
    expected !== null &&
    typeof actual === "object" &&
    typeof expected === "object" &&
    !(actual instanceof Date) &&
    !(expected instanceof Date)
  ) {
    if (Array.isArray(actual) !== Array.isArray(expected)) return [path];
    const here = actual as Record<string, unknown>;
    const there = expected as Record<string, unknown>;
    const paths = [
      ...new Set([...Object.keys(here), ...Object.keys(there)]),
    ].flatMap((key) =>
      key in here && key in there
        ? changedPaths(here[key], there[key], `${path}.${key}`)
        : [`${path}.${key}`],
    );
    return paths.length ? paths : [path];
  }
  return [path];
}

/** Capture adapters supply stable ordering; preserve their case, array and transaction order. */
export function writeRecordedBaseline(
  path: string | URL,
  value: unknown,
): void {
  if (!recordingBaseline())
    throw new Error(
      "Writing a baseline requires the file-scoped record-parity-baseline command.",
    );
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function baselineValue(
  path: string | URL,
  observed: unknown,
  keys: readonly string[] = [],
): unknown {
  const recording = recordingBaseline();
  const base: Record<string, unknown> = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : {};
  if (!recording)
    return keys.reduce<unknown>(
      (value, key) => (value as Record<string, unknown>)?.[key],
      base,
    );
  if (keys.length === 0) writeRecordedBaseline(path, observed);
  else {
    let target = base;
    for (const key of keys.slice(0, -1)) {
      target[key] ??= {};
      target = target[key] as Record<string, unknown>;
    }
    target[keys.at(-1)!] = observed;
    writeRecordedBaseline(path, base);
  }
  return observed;
}

export function baselineText(path: string | URL, observed: string): string {
  if (recordingBaseline()) {
    writeRecordedBaseline(path, JSON.parse(observed));
    return observed;
  }
  return readFileSync(path, "utf8");
}
