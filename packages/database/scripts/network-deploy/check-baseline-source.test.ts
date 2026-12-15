import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  baselineDirectory,
  baselineName,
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

function check(ref = "HEAD") {
  const lines: string[] = [];
  return {
    code: checkBaselineSource(root, ref, (line) => lines.push(line)),
    lines,
  };
}

const [legacyTree] = sourceInputs;
const mustNotExist = `${legacyTree} must not exist after the Network switch; see packages/database/AGENTS.md.`;
const removeTree = () => rm(join(root, legacyTree), { recursive: true });
async function plant() {
  await mkdir(join(root, legacyTree, "x"), { recursive: true });
  await writeFile(join(root, legacyTree, "x", "migration.sql"), "SELECT 1;\n");
}
async function baseWithoutTree() {
  git("rm", "-rq", legacyTree);
  git("commit", "-qm", "remove the legacy tree");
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
  await removeTree();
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

it("fails when the ref does not resolve, never reading it as a base without the tree", async () => {
  await record(generated);
  await removeTree();
  expect(check("refs/heads/missing")).toEqual({
    code: 1,
    lines: ["refs/heads/missing does not resolve"],
  });
});

it("still compares every input while the base holds the tree", async () => {
  await record({ ...generated, [sourceInputs[1]]: "0".repeat(40) });
  await removeTree();
  const { code, lines } = check();
  expect(code).toBe(1);
  expect(lines).toContain(`changed since generation: ${sourceInputs[1]}`);
});

it("ignores later generator changes when the base holds no tree", async () => {
  await record({ ...generated, [sourceInputs[1]]: "0".repeat(40) });
  await baseWithoutTree();
  expect(check()).toEqual({
    code: 0,
    lines: [`HEAD holds no ${legacyTree}: historical inputs are frozen`],
  });
});

it("fails on a planted legacy folder while the base holds the tree", async () => {
  await record(generated);
  await removeTree();
  await plant();
  expect(check()).toEqual({
    code: 1,
    lines: [mustNotExist, `${sourceInputs.length} inputs match HEAD`],
  });
});

it("fails on a planted legacy folder when the base holds no tree", async () => {
  await record(generated);
  await baseWithoutTree();
  await plant();
  expect(check()).toEqual({
    code: 1,
    lines: [
      mustNotExist,
      `HEAD holds no ${legacyTree}: historical inputs are frozen`,
    ],
  });
});

it("freezes the cutover files while each history grows", async () => {
  await record(generated);
  await baseWithoutTree();
  const roots = ["network", "shared"].map((side) =>
    join(root, baselineDirectory, side, "migrations"),
  );
  for (const dir of roots) {
    await mkdir(join(dir, baselineName), { recursive: true });
    await writeFile(join(dir, baselineName, "migration.sql"), "SELECT 1;");
  }
  git("add", ".");
  git("commit", "-qm", "cutover");
  for (const dir of roots) {
    await mkdir(join(dir, "20261214120000_next"));
    await writeFile(
      join(dir, "20261214120000_next", "migration.sql"),
      "SELECT 2;",
    );
  }
  expect(check().code).toBe(0);
  for (const dir of roots) {
    const file = join(dir, baselineName, "migration.sql");
    await writeFile(file, "SELECT 3;");
    expect(check().code).toBe(1);
    await writeFile(file, "SELECT 1;");
  }
  await rm(join(root, baselineDirectory, "source.json"));
  expect(check().code).toBe(1);
});
