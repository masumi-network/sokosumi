import { access, chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const binary = vi.hoisted(() => ({ path: "" }));
vi.mock("@/config/env", () => ({
  getEnv: () => ({ FFMPEG_PATH: binary.path }),
}));
vi.mock("@/lib/fontconfig", () => ({ ensureBundledFontconfig: () => {} }));

let cwd: string;
/** A stand-in for ffmpeg: a shell script that reads its input the way the test says. */
async function standIn(name: string, script: string): Promise<string> {
  const file = join(cwd, name);
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
  return file;
}

beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), "ffmpeg-stdin-"));
  // `ffmpegBinary` resolves once: one binary that behaves by its last argument.
  binary.path = await standIn(
    "ffmpeg",
    'for last; do :; done\ncase "$last" in\n  reads) cat > /dev/null ;;\n  dies) echo "broken input" >&2; exit 3 ;;\n  lingers) sleep 0.3 ;;\n  touches) touch spawned ;;\nesac',
  );
});
afterAll(async () => {
  await rm(cwd, { recursive: true, force: true });
});

const frame = new Uint8Array(64 * 1024);

it("feeds frames to ffmpeg one at a time and finishes when the feed ends", async () => {
  const { runFfmpeg } = await import("./ffmpeg");
  let fed = 0;
  await runFfmpeg(["reads"], {
    cwd,
    timeoutMs: 10_000,
    stdin: (async function* () {
      for (; fed < 40; fed += 1) yield frame;
    })(),
  });
  expect(fed).toBe(40);
});

it("stops ffmpeg and fails with the feed's own error when a frame cannot be drawn", async () => {
  const { runFfmpeg } = await import("./ffmpeg");
  const startedAt = Date.now();
  await expect(
    runFfmpeg(["reads"], {
      cwd,
      timeoutMs: 30_000,
      stdin: (async function* () {
        yield frame;
        throw new Error("Drawing scene s3 timed out");
      })(),
    }),
  ).rejects.toThrow("Drawing scene s3 timed out");
  // Killed at once, not left reading until its timeout.
  expect(Date.now() - startedAt).toBeLessThan(10_000);
});

it("fails with ffmpeg's exit when ffmpeg dies while frames are still being fed", async () => {
  const { runFfmpeg } = await import("./ffmpeg");
  let fed = 0;
  await expect(
    runFfmpeg(["dies"], {
      cwd,
      timeoutMs: 30_000,
      stdin: (async function* () {
        for (; fed < 10_000; fed += 1) {
          yield frame;
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
      })(),
    }),
  ).rejects.toThrow("ffmpeg exited with 3: broken input");
  // The feed stopped with it: it did not go on drawing every frame.
  expect(fed).toBeLessThan(10_000);
});

it("holds the heavy step's slot until the process exits, past the step's release", async () => {
  const { runFfmpeg } = await import("./ffmpeg");
  const { tryTakeHeavySlot } = await import("./heavy-work");
  const step = tryTakeHeavySlot()!;
  const running = step.run(() =>
    runFfmpeg(["lingers"], { cwd, timeoutMs: 10_000 }),
  );
  // The step is aborted and releases while its FFmpeg still runs.
  step.release();
  expect(tryTakeHeavySlot()).toBeNull();
  await running;
  const after = tryTakeHeavySlot();
  expect(after).not.toBeNull();
  after?.release();
});

it("starts no later stage once the step's signal aborted", async () => {
  const { ffmpegUntil, runFfmpeg } = await import("./ffmpeg");
  const step = new AbortController();
  await expect(
    ffmpegUntil(step.signal, async () => {
      await runFfmpeg(["lingers"], { cwd, timeoutMs: 10_000 });
      step.abort(new Error("step aborted"));
      await runFfmpeg(["touches"], { cwd, timeoutMs: 10_000 });
    }),
  ).rejects.toThrow("step aborted");
  await expect(access(join(cwd, "spawned"))).rejects.toThrow();
});
