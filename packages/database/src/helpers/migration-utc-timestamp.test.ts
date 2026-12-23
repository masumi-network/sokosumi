import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Last migration on main when the check was introduced. Applied SQL is fixed.
const CUTOFF = "20261223004410";

// A time that gets stored: after DEFAULT, assignment, THEN, ELSE, RETURN or a
// list comma. Comparisons (`<= now()`) store nothing.
const LOCAL_TIME_WRITE =
  /(?:\bDEFAULT\b|\bTHEN\b|\bELSE\b|\bRETURN\b|(?<![<>!])=|,)[\s(]*(?:(?:now|clock_timestamp|statement_timestamp|transaction_timestamp)\s*\(\s*\)|(?:CURRENT_TIMESTAMP|LOCALTIMESTAMP)\b(?:\s*\(\d\))?)(?![\s)]*AT\s+TIME\s+ZONE\s+'UTC')/i;

// shortcut: reads text, not column types; parse the SQL if the exceptions pile up.
function writesLocalTime(sql: string): boolean {
  if (/^[ \t]*-- utc: not needed,[ \t]*\S/m.test(sql)) return false;
  const checked = sql
    .replace(/--.*$/gm, "")
    .replace(/\bCREATE TABLE\b[^;]*;/gi, "")
    .replace(/^.*\btimestamptz\b.*$/gim, "");
  return LOCAL_TIME_WRITE.test(checked);
}

it.each([
  `ALTER TABLE "a" ADD COLUMN "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;`,
  `ALTER TABLE "a" ALTER COLUMN "at" SET DEFAULT now();`,
  `UPDATE "a" SET "at" = now();`,
  `INSERT INTO "a" ("id", "at") VALUES (1, CURRENT_TIMESTAMP(3));`,
  `NEW."at" := CASE WHEN NEW."on"\n    THEN clock_timestamp() END;`,
])("flags %s", (sql) => {
  expect(writesLocalTime(sql)).toBe(true);
});

it.each([
  `ALTER TABLE "a" ADD COLUMN "at" TIMESTAMP(3) DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC');`,
  `NEW."at" := clock_timestamp() AT TIME ZONE 'UTC';`,
  `CREATE TABLE "a" (\n    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP\n);`,
  `deadline CONSTANT timestamptz := clock_timestamp() + interval '1s';`,
  `IF clock_timestamp() > deadline THEN RAISE; END IF;`,
  `DELETE FROM "a" WHERE "at" <= now();`,
  `-- DEFAULT now() would be local time`,
  `-- utc: not needed, timestamptz column\nUPDATE "a" SET "at" = now();`,
])("accepts %s", (sql) => {
  expect(writesLocalTime(sql)).toBe(false);
});

it("requires UTC in new migrations of both Network histories", () => {
  const violations = ["shared", "network"].flatMap((history) => {
    const root = join(
      import.meta.dirname,
      "../../network-migrations",
      history,
      "migrations",
    );
    return readdirSync(root, { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && entry.name.slice(0, 14) > CUTOFF,
      )
      .filter((entry) =>
        writesLocalTime(
          readFileSync(join(root, entry.name, "migration.sql"), "utf8"),
        ),
      )
      .map((entry) => `${history}/${entry.name}`);
  });
  expect(
    violations,
    "Write CURRENT_TIMESTAMP AT TIME ZONE 'UTC'. See docs/agents/migrations.md#ci-checks-on-migration-text.",
  ).toEqual([]);
});
