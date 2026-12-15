import type { DriveBlobStore } from "@/lib/drive-blob";
import {
  driveBlobStores,
  reportDriveFolderDrift,
  runDriveFolderBackfill,
} from "@/services/drive-folder-backfill.service";

/** `scripts/drive-folders.mts`: parses the arguments, runs, returns JSON. */

export const DRIVE_FOLDERS_USAGE =
  "Usage: data-migration:drive-folders backfill [--count | --apply] [--no-blob] [--batch=<n>]\n" +
  "       data-migration:drive-folders drift [--no-blob] [--sample=<n>]";

/** A mistake in the arguments: its message holds no data, so it is printed. */
export class DriveFoldersUsageError extends Error {}

function usage(message: string): never {
  throw new DriveFoldersUsageError(`${message}\n${DRIVE_FOLDERS_USAGE}`);
}

function parse(argv: readonly string[]) {
  const [command, ...rest] = argv.filter((arg) => arg !== "--");
  const flags = new Set<string>();
  const values = new Map<string, number>();
  for (const arg of rest) {
    const match = /^--(batch|sample)=(\d+)$/.exec(arg);
    if (match) values.set(match[1]!, Number(match[2]));
    else if (["--count", "--apply", "--no-blob"].includes(arg)) flags.add(arg);
    else usage(`Unknown option ${arg}`);
  }
  const allowed =
    command === "backfill"
      ? ["--count", "--apply", "--no-blob", "batch"]
      : command === "drift"
        ? ["--no-blob", "sample"]
        : usage(`Unknown command ${command ?? "(none)"}`);
  for (const name of [...flags, ...values.keys()]) {
    if (!allowed.includes(name)) usage(`${name} is not a ${command} option`);
  }
  if (flags.has("--count") && flags.has("--apply"))
    usage("Choose --count or --apply, not both");
  const batch = values.get("batch") ?? 50;
  if (batch < 1) usage("--batch must be at least 1");
  return {
    command,
    count: flags.has("--count"),
    apply: flags.has("--apply"),
    // --count is SQL only.
    blob: !flags.has("--no-blob") && !flags.has("--count"),
    batch,
    sample: values.get("sample") ?? 20,
  };
}

export async function runDriveFoldersCommand(
  argv: readonly string[],
  stores: () => DriveBlobStore[] = driveBlobStores,
): Promise<Record<string, unknown>> {
  const options = parse(argv);
  const blobStores = options.blob ? stores() : null;
  if (options.command === "drift") {
    return {
      ...(await reportDriveFolderDrift({
        blobStores,
        sampleSize: options.sample,
      })),
    };
  }
  const result = await runDriveFolderBackfill({
    dryRun: !options.apply,
    rowsPerBatch: options.batch,
    blobStores,
  });
  if (options.count) {
    return {
      mode: "count (catalog only, nothing written)",
      catalog: result.catalog,
      ownerless: result.ownerless,
    };
  }
  return {
    mode: options.apply
      ? "apply"
      : "dry-run (nothing written; --apply inserts)",
    ...result,
  };
}

/**
 * What the script prints for a failure. Error messages can carry pathnames,
 * owner names or query text, so only the error's kind and code are shown;
 * a usage mistake is ours and safe to print.
 */
export function describeDriveFoldersError(error: unknown): string {
  if (error instanceof DriveFoldersUsageError) return error.message;
  const name = error instanceof Error ? error.name : typeof error;
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code: unknown }).code)
      : undefined;
  return JSON.stringify({ error: name, ...(code ? { code } : {}) });
}
