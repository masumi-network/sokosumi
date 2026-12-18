import { mkdtemp, readdir, rm, stat, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { recordCoreWarning } from "@/lib/evlog";

/**
 * The instance's temp directory is small (500 MB on Vercel) and outlives an
 * invocation: Chromium and ffmpeg unpack into it once, and every media job
 * works in a directory of its own beside them. A directory a killed
 * invocation left behind stays until the instance dies, so each job sweeps
 * the stale ones before it starts and removes its own when it ends.
 */
const JOB_DIR_PREFIX = "core-job-";

/** What a killed browser leaves: its profile, with up to 32 MB of cache. */
const BROWSER_PROFILE_PREFIX = "puppeteer_dev_chrome_profile-";

/** A pinned download that never reached its rename (`lib/ffmpeg.ts`). */
const PARTIAL_DOWNLOAD = /\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Longer than any invocation runs (800 s), so nothing live is this old. */
export const STALE_TEMP_MS = 15 * 60_000;

/** Below this a job would fail on its first write: it is deferred instead. */
export const MIN_FREE_TEMP_BYTES = 16 * 1024 * 1024;

/**
 * The temp directory has no room for the job. The instance's condition, not
 * the job's fault: the job is retried, on this instance once space is freed
 * or on another.
 */
export class DiskFull extends Error {
  readonly code = "ENOSPC";
  constructor(
    readonly freeBytes: number,
    readonly neededBytes: number,
  ) {
    super("The instance's temp directory is full");
    this.name = "DiskFull";
  }
}

/** Whether `error`, or a cause of it, is a write that found the disk full. */
export function isDiskFull(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if ((current as NodeJS.ErrnoException).code === "ENOSPC") return true;
    current = current.cause;
  }
  return false;
}

/** Free bytes in the temp directory, or null where the platform cannot say. */
export async function tempFreeBytes(dir = tmpdir()): Promise<number | null> {
  try {
    const { bavail, bsize } = await statfs(dir);
    return bavail * bsize;
  } catch {
    return null;
  }
}

const live = new Set<string>();

function isLeftover(name: string): boolean {
  return (
    name.startsWith(JOB_DIR_PREFIX) ||
    name.startsWith(BROWSER_PROFILE_PREFIX) ||
    PARTIAL_DOWNLOAD.test(name)
  );
}

/**
 * Removes what earlier invocations left in the temp directory: job
 * directories, browser profiles and half-written downloads older than
 * `STALE_TEMP_MS`. Never a directory a job in this process still holds.
 * Returns how many entries went.
 */
export async function sweepStaleTemp(
  options: { dir?: string; now?: number } = {},
): Promise<number> {
  const dir = options.dir ?? tmpdir();
  const now = options.now ?? Date.now();
  const names = await readdir(dir).catch(() => [] as string[]);
  let removed = 0;
  await Promise.all(
    names.filter(isLeftover).map(async (name) => {
      const entry = path.join(dir, name);
      if (live.has(entry)) return;
      const age = await stat(entry).then(
        (found) => now - found.mtimeMs,
        () => null,
      );
      if (age === null || age < STALE_TEMP_MS) return;
      await rm(entry, { recursive: true, force: true }).then(
        () => removed++,
        () => undefined,
      );
    }),
  );
  return removed;
}

/**
 * Throws `DiskFull` unless the temp directory has `neededBytes` free, after
 * sweeping what earlier invocations left. Unknown free space passes.
 */
export async function requireTempSpace(
  neededBytes = MIN_FREE_TEMP_BYTES,
  dir = tmpdir(),
): Promise<void> {
  const before = await tempFreeBytes(dir);
  if (before === null || before >= neededBytes) return;
  const swept = await sweepStaleTemp({ dir });
  const free = (await tempFreeBytes(dir)) ?? before;
  if (free >= neededBytes) return;
  recordCoreWarning(
    { operation: "temp_space" },
    {
      message: "The instance's temp directory is full",
      why: "A media job found too little free space, even after stale job directories were removed",
      fix: "The job is retried. If this repeats on fresh instances, something unpacked into the temp directory grew: compare freeBytes after a cold start.",
      details: { freeBytes: free, neededBytes, swept },
    },
  );
  throw new DiskFull(free, neededBytes);
}

/**
 * A directory of the job's own in the temp directory. Sweeps stale leftovers
 * first and refuses with `DiskFull` when there is no room. Give it back with
 * `dropJobTempDir` in a `finally`.
 */
export async function takeJobTempDir(
  name: string,
  dir = tmpdir(),
): Promise<string> {
  await sweepStaleTemp({ dir });
  await requireTempSpace(MIN_FREE_TEMP_BYTES, dir);
  const taken = await mkdtemp(path.join(dir, `${JOB_DIR_PREFIX}${name}-`));
  live.add(taken);
  return taken;
}

/** Removes a job's directory. Never throws: it runs in `finally`. */
export async function dropJobTempDir(taken: string): Promise<void> {
  live.delete(taken);
  await rm(taken, { recursive: true, force: true }).catch(() => undefined);
}

/** Runs `work` in a job directory that is gone when it settles. */
export async function withJobTempDir<T>(
  name: string,
  work: (dir: string) => Promise<T>,
  dir = tmpdir(),
): Promise<T> {
  const taken = await takeJobTempDir(name, dir);
  try {
    return await work(taken);
  } finally {
    await dropJobTempDir(taken);
  }
}
