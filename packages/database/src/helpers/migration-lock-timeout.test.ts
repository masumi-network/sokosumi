import {
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findLockTimeoutViolations,
  findMultiRootLockTimeoutViolations,
} from "./migration-lock-timeout.js";

const historyRoots = [
  "network-migrations/shared/migrations",
  "network-migrations/network/migrations",
].map((root) => join(import.meta.dirname, "../..", root));
const alterTable = 'ALTER TABLE "example" ADD COLUMN "new" TEXT;';

function checkMigration(sql: string, name = "20261126114237_alter"): string[] {
  using dir = mkdtempDisposableSync(join(tmpdir(), "migration-lock-timeout-"));
  const folder = join(dir.path, name);
  mkdirSync(folder);
  writeFileSync(join(folder, "migration.sql"), sql);
  return findLockTimeoutViolations(dir.path);
}

it.each([
  ["without a lock timeout", "", 1],
  ["with a lock timeout", "SET lock_timeout = '5s';", 0],
  ["with an exception reason", "-- lock-timeout: not needed, validation", 0],
  ["with a blank exception reason", "-- lock-timeout: not needed, \t", 1],
])("checks a new ALTER TABLE %s", (_case, prefix, count) => {
  expect(checkMigration(`${prefix}\n${alterTable}`)).toHaveLength(count);
});

it("accepts a local timeout within the single statement that changes the table", () => {
  const local = "SET LOCAL lock_timeout = '50ms';";
  const block = `DO $ddl$ BEGIN ${local} ${alterTable} END $ddl$;`;
  expect(checkMigration(block)).toEqual([]);
  expect(checkMigration(block.replace(local, `${local} COMMIT;`))).toHaveLength(
    1,
  );
  expect(
    checkMigration(`DO $$ BEGIN ${alterTable} ${local} END $$;`),
  ).toHaveLength(1);
  expect(checkMigration(`${local}\n${alterTable}`)).toHaveLength(1);
  expect(checkMigration(`${block}\n${alterTable}`)).toHaveLength(1);
  expect(
    checkMigration(`${block}\nDO $ddl$ BEGIN ${alterTable} END $ddl$;`),
  ).toHaveLength(1);
});

it("ignores migrations at or before the cutoff", () => {
  expect(checkMigration(alterTable, "20261126114235_older")).toEqual([]);
  expect(checkMigration(alterTable, "20261126114236_at_cutoff")).toEqual([]);
});

it("accepts a new migration without ALTER TABLE", () => {
  expect(checkMigration("SELECT 1;")).toEqual([]);
});

it("accepts the network column migration as an example for future migrations", () => {
  const sql = readFileSync(
    join(
      import.meta.dirname,
      "__fixtures__/lock-timeout-example/migration.sql",
    ),
    "utf8",
  );
  expect(checkMigration(sql)).toEqual([]);
});

// The baseline, the first folder of each history, builds an empty database; every later folder needs the timeouts.
it("requires lock timeouts for migrations after the baseline in both Network histories", () => {
  const violations = findMultiRootLockTimeoutViolations(
    historyRoots.map((migrationsDir) => ({
      root: migrationsDir,
      migrationsDir,
      cutoff: readdirSync(migrationsDir)
        .filter((name) => /^\d{14}_/.test(name))
        .sort()[0]
        ?.slice(0, 14),
    })),
  );
  if (violations.length > 0) {
    throw new Error(violations.map(({ message }) => message).join("\n\n"));
  }
});

describe("findMultiRootLockTimeoutViolations", () => {
  it("checks multiple roots independently without inheriting the legacy cutoff", () => {
    using base = mkdtempDisposableSync(join(tmpdir(), "migration-lock-multi-"));
    const shared = join(base.path, "shared");
    const network = join(base.path, "network");
    mkdirSync(join(shared, "20261126114235_early"), { recursive: true });
    writeFileSync(
      join(shared, "20261126114235_early/migration.sql"),
      alterTable,
    );
    mkdirSync(join(network, "20261207000000_baseline"), { recursive: true });
    writeFileSync(
      join(network, "20261207000000_baseline/migration.sql"),
      alterTable,
    );
    mkdirSync(join(network, "20261208000000_unguarded"), { recursive: true });
    writeFileSync(
      join(network, "20261208000000_unguarded/migration.sql"),
      alterTable,
    );

    const violations = findMultiRootLockTimeoutViolations([
      { root: "shared", migrationsDir: shared },
      { root: "network", migrationsDir: network, cutoff: "20261207000000" },
    ]);
    expect(violations).toMatchObject([
      { root: "network", file: "20261208000000_unguarded/migration.sql" },
      { root: "shared", file: "20261126114235_early/migration.sql" },
    ]);
  });

  it("throws on empty roots, duplicate roots, missing directories, or missing migration.sql", () => {
    using base = mkdtempDisposableSync(join(tmpdir(), "migration-lock-err-"));
    const missingSql = join(base.path, "missing-sql");
    mkdirSync(join(missingSql, "20261208000000_empty"), { recursive: true });

    expect(() => findMultiRootLockTimeoutViolations([])).toThrow(
      /At least one migration root/,
    );
    expect(() =>
      findMultiRootLockTimeoutViolations([
        { root: "", migrationsDir: base.path },
      ]),
    ).toThrow(/non-empty/);
    expect(() =>
      findMultiRootLockTimeoutViolations([
        { root: "shared", migrationsDir: base.path },
        { root: "shared", migrationsDir: base.path },
      ]),
    ).toThrow(/Duplicate migration root: shared/);
    expect(() =>
      findMultiRootLockTimeoutViolations([
        { root: "shared", migrationsDir: join(base.path, "nonexistent") },
      ]),
    ).toThrow(/ENOENT/);
    expect(() =>
      findMultiRootLockTimeoutViolations([
        { root: "shared", migrationsDir: missingSql },
      ]),
    ).toThrow(/ENOENT/);
  });
});
