import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { expect } from "vitest";

export function recordingBaseline(): boolean {
  if (process.env.RECORD_BASE !== "1") return false;
  if (process.env.CI !== undefined)
    throw new Error(
      "RECORD_BASE is refused when CI is set; parity baselines must be reviewed locally.",
    );
  return true;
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
  const hash = (value: unknown) =>
    createHash("sha256")
      .update(
        JSON.stringify(value, (_key, item) =>
          typeof item === "bigint" ? String(item) : item,
        ) ?? "undefined",
      )
      .digest("hex")
      .slice(0, 10);
  return `${path}: changed (${hash(expected)} -> ${hash(actual)}; values redacted)`;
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
  const guidance = `This is a recorded parity baseline from the Network switch. If you changed this code path on purpose, re-record it with: ${baselineCommand()} and commit the fixture. If you did not, this is a real difference: check the business result first.`;
  if (business) {
    expect(
      sameBusiness,
      `${caseName}: business result differs; ${difference(business(actual), business(expected))}\n${guidance}`,
    ).toBe(true);
  }
  const delta = difference(actual, expected);
  const part =
    options.part ??
    (business
      ? /\.(values|bindings|binds)\b/.test(delta)
        ? "bindings"
        : delta.includes(": order changed") ||
            /\.(ordered|parallel|sendOrder|sentBeforeAnswered|txBoundaries|inOrder|after)\b/.test(
              delta,
            )
          ? "order"
          : "SQL list"
      : "business result");
  const identical =
    sameBusiness === true
      ? "only the recorded statements changed; results are identical\n"
      : "";
  expect(
    isDeepStrictEqual(actual, expected),
    `${caseName}: ${part} differs; ${delta}\n${identical}${guidance}`,
  ).toBe(true);
}

/** Capture adapters supply stable ordering; preserve their case, array and transaction order. */
export function writeRecordedBaseline(
  path: string | URL,
  value: unknown,
): void {
  if (!recordingBaseline())
    throw new Error("Writing a baseline requires RECORD_BASE=1.");
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function writeRecordedBaselineText(
  path: string | URL,
  json: string,
): void {
  writeRecordedBaseline(path, JSON.parse(json));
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
    writeFileSync(path, observed);
    return observed;
  }
  return readFileSync(path, "utf8");
}
