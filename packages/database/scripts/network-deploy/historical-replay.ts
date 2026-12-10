import { createHash } from "node:crypto";
import {
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "pg";
import { run } from "../baseline-reference/replay-fixture.js";

/** Only migrations added after the recorded history use file order. */
export function replayOrder(archive: string[], historical: string[]) {
  const remaining = new Set(archive);
  for (const name of historical) {
    if (!remaining.delete(name))
      throw Error("Historical migration is missing or duplicated");
  }
  return [...historical, ...Array.from(remaining).sort()];
}

export async function replayHistoricalMigrations(
  db: Client,
  url: URL,
  archive: string,
  historical: string[],
  stage: string,
) {
  const entries = await readdir(archive, { withFileTypes: true });
  const order = replayOrder(
    entries.filter((e) => e.isDirectory()).map((e) => e.name),
    historical,
  );
  const migrations = join(stage, "migrations");
  await mkdir(stage);
  await mkdir(migrations);
  // The pinned deploy config; artifact.ts would refuse to load beside stale baselines.
  const config = join(stage, "prisma.config.ts");
  await copyFile(
    new URL("./__fixtures__/shared/prisma.config.ts", import.meta.url),
    config,
  );
  await writeFile(
    join(stage, "schema.prisma"),
    'datasource db {\n  provider = "postgresql"\n}\n',
  );
  await copyFile(
    join(archive, "migration_lock.toml"),
    join(migrations, "migration_lock.toml"),
  );

  const checksums: string[] = [];
  for (const [index, name] of order.entries()) {
    const directory = join(migrations, name);
    await cp(join(archive, name), directory, {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
    checksums.push(
      createHash("sha256")
        .update(await readFile(join(directory, "migration.sql")))
        .digest("hex"),
    );
    // Prisma sorts pending directories, so each descent starts a new deploy.
    if (index + 1 === order.length || name > order[index + 1])
      run(
        "pnpm",
        ["exec", "prisma", "migrate", "deploy", "--config", config],
        url,
      );
  }

  const { rows } = await db.query<{
    migration_name: string;
    checksum: string;
    completed: boolean;
  }>(`
    SELECT migration_name, checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AS completed
    FROM public._prisma_migrations ORDER BY started_at, finished_at, migration_name COLLATE "C", id
  `);
  if (
    rows.length !== order.length ||
    rows.some(
      (row, i) =>
        !row.completed ||
        row.migration_name !== order[i] ||
        row.checksum !== checksums[i],
    )
  )
    throw Error("Historical replay ledger differs from staged migrations");
  return order.length;
}
