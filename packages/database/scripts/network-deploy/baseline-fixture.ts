import { cpSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "./artifact.js";
import { baselineName } from "./check-baseline-source.js";

// Cutover proofs must replay exactly the two histories registered on switch day.
export function copyBaselines(work: string) {
  const dir = join(work, "cutover");
  for (const side of ["shared", "network"]) {
    for (const file of [
      "prisma.config.ts",
      "schema.prisma",
      "migrations/migration_lock.toml",
      `migrations/${baselineName}/migration.sql`,
    ]) {
      cpSync(
        join(packageRoot, "network-migrations", side, file),
        join(dir, side, file),
      );
    }
  }
  return dir;
}
