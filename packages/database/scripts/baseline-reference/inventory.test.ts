import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import {
  checkLegacyLedger,
  migrationInventoryProblems,
  reviewedMigrations,
} from "./replay-fixture.js";

const root = fileURLToPath(new URL("../../prisma/migrations", import.meta.url));
const INVENTORY = "packages/database/scripts/baseline-reference/inventory.tsv";

it("matches every migration input to its reviewed decision", () => {
  expect(migrationInventoryProblems(root, reviewedMigrations())).toEqual([]);
});

const sha = (content: string) =>
  createHash("sha256").update(content).digest("hex");
const reviewed = (path: string, content: string) => [
  path,
  sha(content),
  "Schema only. Skip.",
  "—",
];

// A shared base plus two branches that each add one migration and its own row.
function migrationsFixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sokosumi-inventory-")));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const add = (path: string, content: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
    return reviewed(path, content);
  };
  const base = [
    add("20250101000000_base/migration.sql", "CREATE TABLE a ();"),
    add("migration_lock.toml", 'provider = "postgresql"\n'),
  ];
  const a = add("20260101000000_a/migration.sql", "CREATE TABLE b ();");
  const b = add("20260102000000_b/migration.sql", "CREATE TABLE c ();");
  return { dir, base, a, b };
}

const repairLine = (row: string[]) =>
  `${row[0]}: no reviewed row. Append this row to ${INVENTORY} after replacing both review fields:\n${row[0]}\t${row[1]}\t<reviewed decision and effect>\t<reviewed statement locations or —>`;

it("composes independently reviewed additions and names the exact repair for a missing row", () => {
  const { dir, base, a, b } = migrationsFixture();
  // Both branches merged: either row order passes, with no total or combined digest to refresh.
  expect(migrationInventoryProblems(dir, [...base, a, b])).toEqual([]);
  expect(migrationInventoryProblems(dir, [...base, b, a])).toEqual([]);
  // Either row missing fails with its own repair line, whichever branch dropped it.
  expect(migrationInventoryProblems(dir, [...base, b])).toEqual([
    repairLine(a),
  ]);
  expect(migrationInventoryProblems(dir, [...base, a])).toEqual([
    repairLine(b),
  ]);
  // A missing row plus an orphan row keeps the total but still fails.
  const orphan = reviewed("20260103000000_gone/migration.sql", "SELECT 1;");
  expect(migrationInventoryProblems(dir, [...base, a, orphan])).toEqual([
    repairLine(b),
    `${orphan[0]}: row for a missing file`,
  ]);
});

it("rejects changed bytes, missing files, duplicate or malformed rows and unfilled review fields", () => {
  const { dir, base, a, b } = migrationsFixture();
  const rows = [...base, a, b];
  writeFileSync(join(dir, a[0]), "CREATE TABLE b (id int);");
  expect(migrationInventoryProblems(dir, rows)).toEqual([
    `${a[0]}: bytes changed (reviewed ${a[1]}, now ${sha("CREATE TABLE b (id int);")})`,
  ]);
  writeFileSync(join(dir, a[0]), "CREATE TABLE b ();");
  rmSync(join(dir, "migration_lock.toml"));
  expect(migrationInventoryProblems(dir, rows)).toEqual([
    "migration_lock.toml: row for a missing file",
  ]);
  writeFileSync(join(dir, "migration_lock.toml"), 'provider = "postgresql"\n');
  expect(migrationInventoryProblems(dir, [...rows, b])).toEqual([
    `${b[0]}: duplicate row`,
  ]);
  expect(
    migrationInventoryProblems(dir, [...base, a, b.slice(0, 3)]),
  ).toContain(`${b[0]}: malformed row`);
  for (const field of [2, 3])
    for (const value of [
      "",
      "<reviewed decision and effect>",
      "<reviewed statement locations or —>",
    ]) {
      const unfilled = b.with(field, value);
      expect(migrationInventoryProblems(dir, [...base, a, unfilled])).toEqual([
        `${b[0]}: review field not filled`,
      ]);
    }
});

it("checks the complete legacy ledger against every reviewed migration", async () => {
  const rows = reviewedMigrations();
  const ledger = rows
    .filter(([path]) => path.endsWith("/migration.sql"))
    .map(([path, checksum]) => ({ name: path.split("/")[0], checksum }));
  const db = (completed: typeof ledger) => ({
    query: async () => ({ rows: completed }),
  });
  // The inventory's row order is presentation, not authority.
  await checkLegacyLedger(db(ledger) as never, [...rows].reverse());
  await expect(
    checkLegacyLedger(db(ledger.slice(1)) as never, rows),
  ).rejects.toThrow();
  await expect(
    checkLegacyLedger(
      db([...ledger, { name: "20991231000000_extra", checksum: "0" }]) as never,
      rows,
    ),
  ).rejects.toThrow();
  await expect(
    checkLegacyLedger(
      db(
        ledger.map((entry, index) =>
          index ? entry : { ...entry, checksum: "0" },
        ),
      ) as never,
      rows,
    ),
  ).rejects.toThrow();
});
