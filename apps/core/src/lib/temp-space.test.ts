import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ free: null as number | null }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    statfs: async (dir: string) =>
      disk.free === null ? real.statfs(dir) : { bavail: disk.free, bsize: 1 },
  };
});
const warned = vi.hoisted(() => vi.fn());
vi.mock("@/lib/evlog", () => ({ recordCoreWarning: warned }));

import { writeOnce } from "@/lib/ffmpeg";
import {
  DiskFull,
  dropJobTempDir,
  isDiskFull,
  MIN_FREE_TEMP_BYTES,
  requireTempSpace,
  STALE_TEMP_MS,
  sweepStaleTemp,
  takeJobTempDir,
  withJobTempDir,
} from "@/lib/temp-space";

let root: string;
const old = new Date(Date.now() - STALE_TEMP_MS - 60_000);
const UUID = "0f8fad5b-d9cb-469f-a165-70867728950e";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "temp-space-test-"));
  disk.free = null;
  warned.mockClear();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("a job's temp directory", () => {
  it("is gone once the job succeeds", async () => {
    let seen = "";
    const result = await withJobTempDir(
      "edit",
      async (dir) => {
        seen = dir;
        await writeFile(join(dir, "frame.png"), "x");
        return "done";
      },
      root,
    );
    expect(result).toBe("done");
    expect(seen.startsWith(join(root, "core-job-edit-"))).toBe(true);
    expect(await readdir(root)).toEqual([]);
  });

  it("is gone once the job throws", async () => {
    await expect(
      withJobTempDir(
        "edit",
        async (dir) => {
          await writeFile(join(dir, "frame.png"), "x");
          throw new Error("ffmpeg exited with 1");
        },
        root,
      ),
    ).rejects.toThrow("ffmpeg exited with 1");
    expect(await readdir(root)).toEqual([]);
  });

  it("is gone once a timed-out job finally stops", async () => {
    const budget = AbortSignal.timeout(40);
    await expect(
      withJobTempDir(
        "edit",
        async (dir) => {
          await writeFile(join(dir, "part.mp4"), "x");
          // A step that never ends by itself: only its time limit stops it.
          return new Promise<never>((_, reject) => {
            budget.addEventListener("abort", () => reject(budget.reason));
          });
        },
        root,
      ),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    expect(await readdir(root)).toEqual([]);
  });

  it("is refused with DiskFull when the disk has no room, and says how little is left", async () => {
    disk.free = 1024;
    const taking = takeJobTempDir("edit", root);
    await expect(taking).rejects.toBeInstanceOf(DiskFull);
    await expect(taking).rejects.toMatchObject({
      freeBytes: 1024,
      neededBytes: MIN_FREE_TEMP_BYTES,
    });
    expect(await readdir(root)).toEqual([]);
    expect(warned).toHaveBeenCalledWith(
      { operation: "temp_space" },
      expect.objectContaining({
        details: {
          freeBytes: 1024,
          neededBytes: MIN_FREE_TEMP_BYTES,
          swept: 0,
        },
      }),
    );
  });

  it("passes where the platform cannot report free space", async () => {
    await expect(
      requireTempSpace(Number.MAX_SAFE_INTEGER, join(root, "missing")),
    ).resolves.toBeUndefined();
  });
});

describe("sweepStaleTemp", () => {
  const leave = async (name: string, when: Date, file = false) => {
    const entry = join(root, name);
    if (file) await writeFile(entry, "x");
    else {
      await mkdir(entry);
      await writeFile(join(entry, "left.mp4"), "x");
    }
    await utimes(entry, when, when);
    return entry;
  };

  it("removes what a killed invocation left: job directories, browser profiles and half-written downloads", async () => {
    await leave("core-job-commercial-AbC123", old);
    await leave("puppeteer_dev_chrome_profile-XyZ", old);
    await leave(`ffmpeg-bfe8a8fc51153045.${UUID}`, old, true);
    expect(await sweepStaleTemp({ dir: root })).toBe(3);
    expect(await readdir(root)).toEqual([]);
  });

  it("keeps the shared caches, other programs' files and anything still young", async () => {
    await leave("ffmpeg-bfe8a8fc51153045", old, true);
    await leave("caption-fonts-ea67b37f8776eebe", old);
    await leave("chromium", old, true);
    await leave("someone-elses", old);
    await leave("core-job-commercial-young", new Date());
    expect(await sweepStaleTemp({ dir: root })).toBe(0);
    expect((await readdir(root)).length).toBe(5);
  });

  it("never removes a directory a job in this process still holds, however old", async () => {
    const held = await takeJobTempDir("launch-film", root);
    await utimes(held, old, old);
    expect(await sweepStaleTemp({ dir: root })).toBe(0);
    expect(existsSync(held)).toBe(true);
    await dropJobTempDir(held);
    expect(existsSync(held)).toBe(false);
  });

  it("frees room for the next job before it is refused", async () => {
    await leave("core-job-commercial-AbC123", old);
    disk.free = 1024;
    // The sweep runs first; the stand-in disk still reports no room.
    await expect(takeJobTempDir("edit", root)).rejects.toBeInstanceOf(DiskFull);
    expect(await readdir(root)).toEqual([]);
  });
});

describe("writeOnce", () => {
  it("writes the whole file under its final name", async () => {
    const target = join(root, "fonts", "Montserrat-Black.ttf");
    await writeOnce(target, Buffer.from("font"), 0o644);
    expect(await readdir(join(root, "fonts"))).toEqual([
      "Montserrat-Black.ttf",
    ]);
  });

  it("refuses on a full disk before writing, and leaves nothing behind", async () => {
    disk.free = MIN_FREE_TEMP_BYTES;
    const target = join(root, "fonts", "Montserrat-Black.ttf");
    await expect(
      writeOnce(target, Buffer.from("font"), 0o644),
    ).rejects.toBeInstanceOf(DiskFull);
    expect(await readdir(join(root, "fonts"))).toEqual([]);
  });

  it("removes its half-written file when the write fails", async () => {
    // The target is a directory, so the rename over it fails after the write.
    const target = join(root, "fonts", "taken");
    await mkdir(join(target, "inside"), { recursive: true });
    await expect(
      writeOnce(target, Buffer.from("font"), 0o644),
    ).rejects.toThrow();
    expect(await readdir(join(root, "fonts"))).toEqual(["taken"]);
  });
});

describe("isDiskFull", () => {
  it("reads a refused job directory, a failed write and either as a cause", () => {
    expect(isDiskFull(new DiskFull(0, 1))).toBe(true);
    const enospc = Object.assign(new Error("ENOSPC: no space left on device"), {
      code: "ENOSPC",
    });
    expect(isDiskFull(enospc)).toBe(true);
    expect(isDiskFull(new Error("render failed", { cause: enospc }))).toBe(
      true,
    );
  });

  it("does not read other failures as a full disk", () => {
    expect(isDiskFull(new Error("ffmpeg exited with 1"))).toBe(false);
    expect(isDiskFull(Object.assign(new Error("x"), { code: "ENOENT" }))).toBe(
      false,
    );
    expect(isDiskFull("ENOSPC")).toBe(false);
  });
});
