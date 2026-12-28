/**
 * Drive folder rows, slice 2: the backfill and the drift report. Both only
 * read Blob. The backfill only inserts, skipping rows already there.
 * Never run `--apply` against production without the owner's explicit yes.
 *
 *   pnpm --filter @sokosumi/core data-migration:drive-folders backfill --count    # catalog SQL only, no Blob, no writes
 *   pnpm --filter @sokosumi/core data-migration:drive-folders backfill            # dry run: rows it would insert, per scope
 *   pnpm --filter @sokosumi/core data-migration:drive-folders backfill --apply    # insert
 *   pnpm --filter @sokosumi/core data-migration:drive-folders drift [--sample=20] # read-only report
 *
 * Options: `--no-blob` skips the Blob walk (catalog and data rooms only),
 * `--batch=<n>` sets rows per insert statement (50). Prints JSON that names
 * folders by ids and path hashes only; a failure prints its kind and code.
 */
import process from "node:process";
import prisma from "../src/lib/db/prisma";
import {
  describeDriveFoldersError,
  runDriveFoldersCommand,
} from "../src/services/drive-folder-backfill.command";

try {
  const output = await runDriveFoldersCommand(process.argv.slice(2));
  console.log(JSON.stringify(output, null, 2));
} catch (error) {
  console.error(describeDriveFoldersError(error));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
