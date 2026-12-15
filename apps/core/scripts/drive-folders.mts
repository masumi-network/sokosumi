/**
 * Drive folder rows, slice 2: the backfill and the drift report. Both only
 * read Blob (`list`). The backfill only inserts, skipping rows already there.
 * Never run `--apply` against production without the owner's explicit yes.
 *
 *   pnpm --filter @sokosumi/core data-migration:drive-folders backfill            # dry run: rows it would insert, per scope
 *   pnpm --filter @sokosumi/core data-migration:drive-folders backfill --count    # SQL counts only, no Blob, no writes
 *   pnpm --filter @sokosumi/core data-migration:drive-folders backfill --apply    # insert
 *   pnpm --filter @sokosumi/core data-migration:drive-folders drift [--sample=20] # read-only report, JSON
 *
 * Options: `--no-blob` skips the Blob walk (catalog and data rooms only),
 * `--batch=<n>` sets stores per catalog statement and rows per Blob insert (50).
 * Output names folders by ids and path hashes only.
 */
import process from "node:process";
import prisma from "../src/lib/db/prisma";
import {
  backfillBlobFolders,
  backfillCatalogFolders,
  countCatalogFolders,
  driveBlobStores,
  reportDriveFolderDrift,
  walkDriveBlobFolders,
} from "../src/services/drive-folder-backfill.service";

const USAGE =
  "Usage: data-migration:drive-folders backfill [--count | --apply] [--no-blob] [--batch=<n>]\n" +
  "       data-migration:drive-folders drift [--no-blob] [--sample=<n>]";

function parse(argv: string[]) {
  const [command, ...rest] = argv.filter((arg) => arg !== "--");
  const flags = new Set<string>();
  const values = new Map<string, number>();
  for (const arg of rest) {
    const match = /^--(batch|sample)=(\d+)$/.exec(arg);
    if (match) values.set(match[1]!, Number(match[2]));
    else if (["--count", "--apply", "--no-blob"].includes(arg)) flags.add(arg);
    else throw new Error(`Unknown option ${arg}\n${USAGE}`);
  }
  const allowed =
    command === "backfill"
      ? ["--count", "--apply", "--no-blob", "batch"]
      : command === "drift"
        ? ["--no-blob", "sample"]
        : null;
  if (!allowed) throw new Error(USAGE);
  for (const name of [...flags, ...values.keys()]) {
    if (!allowed.includes(name))
      throw new Error(`${name} is not a ${command} option\n${USAGE}`);
  }
  if (flags.has("--count") && flags.has("--apply"))
    throw new Error("Choose --count or --apply, not both");
  const batch = values.get("batch") ?? 50;
  if (batch < 1) throw new Error("--batch must be at least 1");
  return {
    command,
    count: flags.has("--count"),
    apply: flags.has("--apply"),
    blob: !flags.has("--no-blob"),
    batch,
    sample: values.get("sample") ?? 20,
  };
}

async function walkBlob() {
  const started = Date.now();
  const walk = await walkDriveBlobFolders(driveBlobStores());
  console.error(
    `Blob: listed ${walk.blobs} objects, ${walk.folders.size} folders, in ${Date.now() - started} ms`,
  );
  return walk;
}

async function main() {
  const options = parse(process.argv.slice(2));
  const dryRun = !options.apply;

  if (options.command === "drift") {
    const walk = options.blob ? await walkBlob() : null;
    const report = await reportDriveFolderDrift({
      blob: walk?.folders ?? null,
      blobsListed: walk?.blobs,
      sampleSize: options.sample,
    });
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (options.count) {
    console.log(
      JSON.stringify({ catalog: await countCatalogFolders() }, null, 2),
    );
    return;
  }

  // Walk Blob before writing, so a Blob failure leaves the database untouched.
  const walk = options.blob ? await walkBlob() : null;
  const catalog = await backfillCatalogFolders({
    dryRun,
    storesPerBatch: options.batch,
  });
  const blob = walk
    ? await backfillBlobFolders(walk.folders, {
        dryRun,
        rowsPerBatch: options.batch,
      })
    : null;
  console.log(
    JSON.stringify(
      {
        mode: dryRun ? "dry-run (nothing written; --apply inserts)" : "apply",
        catalog,
        blob,
      },
      null,
      2,
    ),
  );
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
