import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once as onceEvent } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { getEnv } from "@/config/env";
import { joinHeavyHold } from "@/lib/heavy-work";
import { MIN_FREE_TEMP_BYTES, requireTempSpace } from "@/lib/temp-space";

interface PinnedFile {
  url: string;
  sha256: string;
}

/**
 * The linux-x64 build of ffmpeg-static b6.1.1, with libass and libx264, as
 * our copy in the public mainnet Blob store. The deployed function does not
 * ship it: 80 MB unzipped for a step that runs once per talking video.
 */
const FFMPEG_BUILD: PinnedFile = {
  url: "https://igcd4cnfvuav1zto.public.blob.vercel-storage.com/vendor/ffmpeg-static/b6.1.1/ffmpeg-linux-x64.gz",
  sha256: "bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa",
};

/** Montserrat Black (SIL Open Font License), the caption typeface. */
const CAPTION_FONT: PinnedFile = {
  url: "https://igcd4cnfvuav1zto.public.blob.vercel-storage.com/vendor/fonts/Montserrat-Black.ttf",
  sha256: "ea67b37f8776eebea135cd1fe9adeaf6f9427683e8dc11ab8398b6be5f102c60",
};
export const CAPTION_FONT_FAMILY = "Montserrat Black";

const DOWNLOAD_TIMEOUT_MS = 60_000;

/** Fetches a pinned file once per instance and returns its verified bytes. */
async function fetchPinned(file: PinnedFile): Promise<Buffer> {
  const response = await fetch(file.url, {
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new Error(`Download of ${file.url} failed (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== file.sha256)
    throw new Error(`${file.url} does not match its pinned hash`);
  return bytes;
}

/**
 * Writes `bytes` to `target` by rename, so a concurrent run never sees half
 * a file. Refuses with `DiskFull` before writing when the temp directory has
 * no room, and never leaves the half-written file behind: on a full disk it
 * would hold the space every later attempt needs.
 */
export async function writeOnce(
  target: string,
  bytes: Buffer,
  mode: number,
): Promise<void> {
  const dir = path.dirname(target);
  await mkdir(dir, { recursive: true });
  await requireTempSpace(bytes.length + MIN_FREE_TEMP_BYTES, dir);
  const partial = `${target}.${randomUUID()}`;
  try {
    await writeFile(partial, bytes, { mode });
    await rename(partial, target);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
}

function once<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= load().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}

/** `FFMPEG_PATH` when set (local machines), else the pinned build (Vercel). */
const ffmpegBinary = once(async () => {
  const local = getEnv().FFMPEG_PATH;
  if (local) return local;
  if (process.platform !== "linux" || process.arch !== "x64")
    throw new Error("Set FFMPEG_PATH to an ffmpeg built with libass.");
  const target = path.join(
    tmpdir(),
    `ffmpeg-${FFMPEG_BUILD.sha256.slice(0, 16)}`,
  );
  if (!existsSync(target))
    await writeOnce(target, gunzipSync(await fetchPinned(FFMPEG_BUILD)), 0o755);
  return target;
});

/** A directory holding the caption font, for libass's `fontsdir`. */
export const captionFontsDir = once(async () => {
  const dir = path.join(
    tmpdir(),
    `caption-fonts-${CAPTION_FONT.sha256.slice(0, 16)}`,
  );
  const target = path.join(dir, "Montserrat-Black.ttf");
  if (!existsSync(target))
    await writeOnce(target, await fetchPinned(CAPTION_FONT), 0o644);
  return dir;
});

/** Runs ffmpeg and rejects with the end of its error output when it fails. */
const stopAt = new AsyncLocalStorage<AbortSignal>();

/**
 * Runs `work` so that no FFmpeg it starts spawns once `signal` has aborted:
 * an aborted step's later stages never start beside the next step.
 */
export function ffmpegUntil<T>(
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> {
  return signal ? stopAt.run(signal, work) : work();
}

export async function runFfmpeg(
  args: string[],
  options: {
    cwd: string;
    timeoutMs: number;
    /** Written to ffmpeg's input (`pipe:0`) chunk by chunk, as it reads. */
    stdin?: AsyncIterable<Uint8Array>;
  },
): Promise<void> {
  await runFfmpegLogged(args, options, "error");
}

/**
 * Runs ffmpeg at log level `info` and returns its log: the input's header
 * (duration, streams) and what filters such as `metadata=print` write.
 */
export function readFfmpegLog(
  args: string[],
  options: { cwd: string; timeoutMs: number },
): Promise<string> {
  return runFfmpegLogged(["-nostats", ...args], options, "info");
}

async function runFfmpegLogged(
  args: string[],
  options: {
    cwd: string;
    timeoutMs: number;
    stdin?: AsyncIterable<Uint8Array>;
  },
  logLevel: "error" | "info",
): Promise<string> {
  // Inside a heavy step, the process holds the slot until it exits, even when
  // the step was aborted and released first (`lib/heavy-work.ts`).
  const leaveHeavy = joinHeavyHold();
  try {
    const { ensureBundledFontconfig } = await import("@/lib/fontconfig");
    ensureBundledFontconfig();
    const binary = await ffmpegBinary();
    stopAt.getStore()?.throwIfAborted();
    return await runChild(binary, args, options, options.stdin, logLevel);
  } finally {
    leaveHeavy?.();
  }
}

function runChild(
  binary: string,
  args: string[],
  options: { cwd: string; timeoutMs: number },
  stdin: AsyncIterable<Uint8Array> | undefined,
  logLevel: "error" | "info",
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(
      binary,
      ["-v", logLevel, ...(stdin ? [] : ["-nostdin"]), "-y", ...args],
      {
        cwd: options.cwd,
        stdio: [stdin ? "pipe" : "ignore", "ignore", "pipe"],
        timeout: options.timeoutMs,
      },
    );
    const errors: Buffer[] = [];
    let feedError: unknown;
    const closed = new AbortController();
    child.stderr?.on("data", (chunk: Buffer) => errors.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      closed.abort();
      if (feedError !== undefined) reject(feedError);
      else if (code === 0) resolve(Buffer.concat(errors).toString());
      else
        reject(
          new Error(
            `ffmpeg exited with ${code}: ${Buffer.concat(errors).toString().slice(-400)}`,
          ),
        );
    });
    if (stdin && child.stdin) {
      const pipe = child.stdin;
      // ffmpeg closing its input early is reported by its exit code, not by
      // the broken pipe the feed then meets.
      let pipeBroke = false;
      pipe.on("error", () => {
        pipeBroke = true;
      });
      void (async () => {
        try {
          for await (const chunk of stdin) {
            if (pipe.destroyed) break;
            if (!pipe.write(chunk))
              await onceEvent(pipe, "drain", { signal: closed.signal });
          }
          pipe.end();
        } catch (error) {
          if (!closed.signal.aborted && !pipeBroke) {
            feedError = error;
            child.kill();
          }
        }
      })();
    }
  });
}
