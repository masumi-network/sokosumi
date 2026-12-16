export {
  fieldsInEachCase,
  sqlFieldsFor,
  withoutRecordedFields,
} from "./recorded-fields";

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { expect } from "vitest";
import listed from "./parity-baseline-files.json" with { type: "json" };

const core = fileURLToPath(new URL("../..", import.meta.url));
const fixtures: Partial<Record<string, readonly string[]>> = listed;

export function recordingBaseline(): boolean {
  const run = process.env.PARITY_RECORD_RUN;
  if (process.env.CI !== undefined && (run || process.env.RECORD_BASE === "1"))
    throw new Error(
      "RECORD_BASE is refused when CI is set; parity baselines must be reviewed locally.",
    );
  const testPath = expect.getState().testPath;
  if (!run || !testPath || process.env.RECORD_BASE !== "1") return false;
  const separator = run.indexOf(":");
  return (
    /^\d+$/.test(run.slice(0, separator)) &&
    run.slice(separator + 1) === relative(core, testPath)
  );
}

export function baselineUpdate(testPath = expect.getState().testPath!): string {
  const file = relative(core, testPath).replaceAll("\\", "/");
  return [
    "For an intentional SQL change, point DATABASE_URL at an empty local PostgreSQL template built with `pnpm --filter @sokosumi/database prisma:apply-baselines <url>` and run:",
    `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline ${file}`,
    "Review and commit the fixture files changed by the recorder:",
    ...(fixtures[file] ?? []).map((path) => `  apps/core/${path}`),
  ].join("\n");
}

export function comparingRecordedSql(): boolean {
  return process.env.PARITY_SQL === "1";
}

/** Report the first five changed paths without printing SQL or bindings. */
function changedPaths(actual: unknown, expected: unknown): string[] {
  const paths: string[] = [];
  function visit(a: unknown, b: unknown, path: string) {
    if (paths.length === 5 || isDeepStrictEqual(a, b)) return;
    if (
      a &&
      b &&
      typeof a === "object" &&
      typeof b === "object" &&
      Array.isArray(a) === Array.isArray(b) &&
      !(a instanceof Date || b instanceof Date)
    ) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const child = Array.isArray(a) ? `${path}[${key}]` : `${path}.${key}`;
        if (!Object.hasOwn(a, key) || !Object.hasOwn(b, key)) paths.push(child);
        else visit(Reflect.get(a, key), Reflect.get(b, key), child);
        if (paths.length === 5) break;
      }
    } else paths.push(path);
  }
  visit(actual, expected, "$");
  return paths;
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
  const name =
    options.caseName ?? expect.getState().currentTestName ?? "recorded case";
  const business =
    options.business ??
    (options.part === "SQL list / bindings / order"
      ? () => undefined
      : (value: unknown) => value);
  const observed = business(actual);
  const saved = expected === undefined ? undefined : business(expected);
  expect(expected, name).toBeDefined();
  expect(observed, name).toStrictEqual(saved);
  if (comparingRecordedSql() && !isDeepStrictEqual(actual, expected))
    throw new Error(
      `${name}: recorded parity baseline of the Network switch. Business results match.\n${baselineUpdate()}\nChanged paths: ${changedPaths(actual, expected).join(", ")}`,
    );
}

/** Non-SELECT commands remain conservative, including opaque CTE statements. */
export function recordedStatementContract(
  text: string,
): "lock" | "write" | "boundary" | null {
  const sql = text.trim().replace(/\s+/g, " ").toUpperCase();
  if (
    [
      "FOR UPDATE",
      "FOR NO KEY UPDATE",
      "FOR SHARE",
      "FOR KEY SHARE",
      "PG_ADVISORY_LOCK",
      "PG_ADVISORY_XACT_LOCK",
      "PG_TRY_ADVISORY_LOCK",
      "PG_TRY_ADVISORY_XACT_LOCK",
      "PG_ADVISORY_UNLOCK",
    ].some((marker) => sql.includes(marker)) ||
    sql.startsWith("LOCK ")
  )
    return "lock";
  if (sql === "SELECT" || sql.startsWith("SELECT ")) return null;
  if (
    ["BEGIN", "COMMIT", "ROLLBACK"].some(
      (marker) => sql === marker || sql.startsWith(`${marker} `),
    )
  )
    return "boundary";
  // shortcut: unknown commands (including WITH) may write; require acceptance until the driver records their command.
  return "write";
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
    if (recordedStatementContract(text)) groups.at(-1)!.push(digest(statement));
    if (["COMMIT", "ROLLBACK"].includes(text)) groups.push([]);
  }
  return groups;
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
  const parsed = JSON.parse(observed);
  if (recordingBaseline()) {
    writeRecordedBaseline(path, parsed);
    return observed;
  }
  return readFileSync(path, "utf8");
}
