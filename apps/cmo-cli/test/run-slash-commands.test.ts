import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runCmoCli } from "../src/cli/run.js";
import { CmoHarness } from "../src/harness/engine.js";

let workDir = "";

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "cmo-cli-slash-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(workDir, { recursive: true, force: true });
});

async function inputFor(argv: string[]): Promise<string> {
  const executeInput = vi
    .spyOn(CmoHarness.prototype, "executeInput")
    .mockResolvedValue({ kind: "system", text: "" });
  const code = await runCmoCli({
    argv,
    io: { stdout: () => {}, stderr: () => {}, isTTY: false },
    cwd: workDir,
    configStore: { configPath: join(workDir, "config.json") },
    fetchImpl: vi.fn() as unknown as typeof fetch,
  });
  expect(code).toBe(0);
  return executeInput.mock.lastCall![0];
}

it("runs a subcommand as the slash command of the same name", async () => {
  expect(await inputFor(["status"])).toBe("/status");
  expect(await inputFor(["Posts", "--no-open"])).toBe("/posts");
});

it("runs an alias as the slash command it names, with its arguments", async () => {
  expect(await inputFor(["strategy"])).toBe("/plan");
  expect(await inputFor(["chat", "last", "week"])).toBe("/history last week");
});

it("sends any other words to Cuso as a prompt", async () => {
  expect(await inputFor(["toString"])).toBe("toString");
});
