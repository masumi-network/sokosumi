import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../../../..", import.meta.url));
const DIRECTORIES = [
  "apps/core/src",
  "packages/database/src",
  "packages/database/scripts",
];

// The three clients share connections, so a search_path set on one is seen by
// the others. Production SQL never touches it; it names schemas instead.
// A file that must mention it goes here, with its reason.
const ALLOWED: Record<string, string> = {
  "apps/core/src/test/network-statement-invariants.ts":
    "test helper only: recognizes exact transaction-local fixture controls without executing them",
  "apps/core/src/test/statement-log.ts":
    "test helper only: private planning connection, never a pooled or production connection",
  "apps/core/src/test/split-layout.ts":
    "test fixtures only: `withFixtureSchemas` sets a transaction-local path for a fixture's writes",
  "packages/database/scripts/network-deploy/drift.ts":
    "standalone registration check only: reads the session's default path without changing it and sets an empty transaction-local path so every name is read with its schema, on the caller's dedicated connections inside a read-only transaction",
  "packages/database/scripts/network-rehearsal/catalog.ts":
    "standalone rehearsal only: reads role settings for catalog comparison and sets a transaction-local path to deparse definitions on its dedicated connection to the caller's isolated database",
  "packages/database/scripts/network-rehearsal/checks.ts":
    "standalone rehearsal only: reads application login paths and sets a transaction-local path for the write smoke on its dedicated connection to the caller's isolated database",
  "packages/database/scripts/network-rehearsal/empty-catalog.ts":
    "standalone bootstrap only: sets the session path to pg_catalog on its own read-only connection to the operator's template database, and reads it on the placement session",
  "packages/database/scripts/network-rehearsal/move.ts":
    "standalone rehearsal only: sets a transaction-local path to replay catalog definitions into Preprod on its dedicated connection to the caller's isolated database",
  "packages/database/scripts/network-rehearsal/outcome.ts":
    "standalone rehearsal only: reads the path without setting it to compare it with the path the mover set on its dedicated connection to the caller's isolated database",
  "packages/database/scripts/network-rehearsal/placement-session.ts":
    "standalone placement session only: sets the session path to pg_catalog on its own dedicated pg.Client connection to the admitted destination, never a pooled or Core connection",
  "packages/database/scripts/network-rehearsal/record.ts":
    "standalone placement session only: verifies the catalog path on the dedicated placement connection",
  "packages/database/scripts/network-rehearsal/runner.ts":
    "standalone rehearsal only: sets the session path to pg_catalog on its own `pg.Client` connections to the caller's isolated database for the rehearsal and lock sampler",
  "packages/database/scripts/network-rehearsal/wipe.ts":
    "standalone wipe witness only: reads the session path to require pg_catalog on the dedicated writer connection without setting it",
};

function mentionsSearchPath(text: string): boolean {
  return /search_path/i.test(text);
}

function productionFiles(directory: string): string[] {
  return readdirSync(join(ROOT, directory), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && /\.[cm]?ts$/.test(entry.name))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)))
    .filter(
      (file) =>
        !/\.test\.[cm]?ts$/.test(file) &&
        !file.includes("/__tests__/") &&
        !file.includes("/generated/"),
    );
}

describe("search_path on the shared pool", () => {
  it.each([
    "await tx.$executeRawUnsafe(`SET LOCAL search_path TO x`);",
    "SELECT set_config('SEARCH_PATH', 'x', true)",
    "// search_path",
  ])("finds a mention: %s", (source) => {
    expect(mentionsSearchPath(source)).toBe(true);
  });

  it("passes a file that names its schemas", () => {
    expect(mentionsSearchPath('SELECT key FROM "mainnet"."Lock"')).toBe(false);
  });

  it("is never mentioned in production code of Core or the database package", () => {
    const found = DIRECTORIES.flatMap(productionFiles).filter(
      (file) =>
        !(file in ALLOWED) &&
        mentionsSearchPath(readFileSync(join(ROOT, file), "utf8")),
    );
    expect(found, "Name the schema in the SQL instead.").toEqual([]);
  });
});
