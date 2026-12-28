import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MIGRATION_PREFIX,
  sortUniqueMigrationRoots,
} from "./migration-prefix-uniqueness.js";

// Last migration on main when the check was introduced. Applied SQL is fixed.
export const LOCK_TIMEOUT_CUTOFF = "20261126114236";
const VIOLATION_SUFFIX = " needs a lock timeout.\n";

export function findLockTimeoutViolations(
  migrationsDir: string,
  cutoff = LOCK_TIMEOUT_CUTOFF,
): string[] {
  const violations: string[] = [];
  for (const entry of readdirSync(migrationsDir, { withFileTypes: true })) {
    const stamp = MIGRATION_PREFIX.exec(entry.name)?.[1];
    if (!entry.isDirectory() || !stamp || stamp <= cutoff) {
      continue;
    }

    const file = `${entry.name}/migration.sql`;
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    // A local setting covers DDL in the same uninterrupted DO transaction.
    const doBlock = /^\s*DO\s+(\$[a-z_0-9]*\$)([\s\S]*)\1\s*;\s*$/i.exec(sql);
    const localTimeout =
      doBlock &&
      !doBlock[2].includes(doBlock[1]) &&
      !/\b(?:COMMIT|ROLLBACK)\b/i.test(doBlock[2]) &&
      /\bSET LOCAL lock_timeout\b/i.test(
        doBlock[2].split(/\bALTER TABLE\b/i, 1)[0],
      );
    if (
      /\bALTER TABLE\b/i.test(sql) &&
      !/\bSET lock_timeout\b/i.test(sql) &&
      !localTimeout &&
      !/^[ \t]*-- lock-timeout: not needed,[ \t]*\S/m.test(sql)
    ) {
      violations.push(`${file}${VIOLATION_SUFFIX}A waiting ACCESS EXCLUSIVE lock queues later reads and writes on the table.
Set the timeout before those statements and reset it afterward.
Prisma does not write these lines: add them by hand.
SET lock_timeout = '5s';
RESET lock_timeout;
For an exception, add -- lock-timeout: not needed, <reason> on its own line.
See docs/agents/migrations.md#lock-timeouts.`);
    }
  }
  return violations;
}

export interface MigrationLockTimeoutRoot {
  root: string;
  migrationsDir: string;
  cutoff?: string;
}

export interface MultiRootLockTimeoutViolation {
  root: string;
  file: string;
  message: string;
}

export function findMultiRootLockTimeoutViolations(
  roots: readonly MigrationLockTimeoutRoot[],
): MultiRootLockTimeoutViolation[] {
  return sortUniqueMigrationRoots(roots).flatMap(
    ({ root, migrationsDir, cutoff }) =>
      findLockTimeoutViolations(migrationsDir, cutoff ?? "").map((message) => ({
        root,
        file: message.slice(0, message.indexOf(VIOLATION_SUFFIX)),
        message,
      })),
  );
}
