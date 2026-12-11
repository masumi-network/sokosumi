import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  baselineDirectory,
  checkBaselineSource,
  sourceInputs,
} from "./check-baseline-source.js";

let root: string;
const git = (...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH } },
  ).trim();
const fileOf = (path: string) =>
  /\.\w+$/.test(path)
    ? path
    : join(path, "20250101000000_first", "migration.sql");

async function record(inputs: Record<string, string>) {
  await mkdir(join(root, baselineDirectory), { recursive: true });
  await writeFile(
    join(root, baselineDirectory, "source.json"),
    JSON.stringify({ commit: git("rev-parse", "HEAD"), inputs }),
  );
}

function check() {
  const lines: string[] = [];
  return {
    code: checkBaselineSource(root, "HEAD", (line) => lines.push(line)),
    lines,
  };
}

let generated: Record<string, string>;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "baseline-source-"));
  for (const path of sourceInputs) {
    await mkdir(join(root, dirname(fileOf(path))), { recursive: true });
    await writeFile(join(root, fileOf(path)), `${path}\n`);
  }
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "inputs");
  generated = Object.fromEntries(
    sourceInputs.map((path) => [path, git("rev-parse", `HEAD:${path}`)]),
  );
});

afterEach(() => rm(root, { recursive: true, force: true }));

it("records every input that shapes the baseline SQL", () => {
  expect(sourceInputs).toEqual([
    "packages/database/prisma/migrations",
    "packages/database/prisma/network-layout",
    "packages/database/prisma/network-tables.json",
    "packages/database/scripts/split-network-layout.sh",
    "packages/database/scripts/network-deploy/baseline-generator.ts",
    "packages/database/scripts/network-deploy/historical-order.json",
    "packages/database/scripts/network-deploy/historical-replay.ts",
    "packages/database/scripts/network-rehearsal/catalog.ts",
    "packages/database/scripts/network-rehearsal/checks.ts",
  ]);
});

it("passes when every recorded input matches the ref", async () => {
  await record(generated);
  expect(check()).toEqual({
    code: 0,
    lines: [`${sourceInputs.length} inputs match HEAD`],
  });
});

it.each(sourceInputs)("names %s when its recorded id differs", async (path) => {
  await record({ ...generated, [path]: "0".repeat(40) });
  const { code, lines } = check();
  expect(code).toBe(1);
  expect(lines.filter((line) => line.startsWith("changed"))).toEqual([
    `changed since generation: ${path}`,
  ]);
});

it.each(sourceInputs)(
  "names %s when it changed at the ref after generation",
  async (path) => {
    await record(generated);
    await writeFile(join(root, fileOf(path)), "changed\n");
    git("commit", "-qam", "change");
    const { code, lines } = check();
    expect(code).toBe(1);
    expect(lines).toContain(`changed since generation: ${path}`);
  },
);

it("names an input the source does not record", async () => {
  const [missing, ...rest] = sourceInputs;
  await record(Object.fromEntries(rest.map((path) => [path, generated[path]])));
  expect(check().lines).toContain(`changed since generation: ${missing}`);
});

it("passes with nothing to check while no baselines are committed", () => {
  expect(check()).toEqual({
    code: 0,
    lines: ["no Network baselines committed"],
  });
});

it("passes with nothing to check when the target has no recorded source", async () => {
  await mkdir(join(root, baselineDirectory), { recursive: true });
  expect(check()).toEqual({
    code: 0,
    lines: ["no Network baselines committed"],
  });
});
