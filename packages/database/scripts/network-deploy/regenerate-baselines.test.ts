import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { generateBaselines } from "./baseline-generator.js";
import { baselineDirectory, sourceInputs } from "./check-baseline-source.js";
import { regenerateBaselines } from "./regenerate-baselines.js";

const server = vi.hoisted(() => ({
  query: vi.fn(),
  create: vi.fn(),
  close: vi.fn(),
  run: vi.fn(),
}));
vi.mock("../baseline-reference/replay-fixture.js", () => ({
  ReplayFixture: {
    open: async () => ({
      admin: { query: server.query },
      create: server.create,
      close: server.close,
    }),
  },
  connect: async () => ({ end: async () => {} }),
  run: server.run,
}));
vi.mock("./baseline-generator.js", () => ({ generateBaselines: vi.fn() }));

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

async function snapshot(directory: string) {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  }).catch(() => []);
  const files: Record<string, string> = {};
  for (const entry of entries.filter((entry) => entry.isFile())) {
    const path = join(entry.parentPath, entry.name);
    files[path.slice(directory.length)] = await readFile(path, "utf8");
  }
  return files;
}

async function writeHistories(
  outDir: string,
  name: string,
  sides = ["shared", "network"],
  text = "",
) {
  for (const side of sides) {
    await mkdir(join(outDir, side, "migrations", name), { recursive: true });
    await writeFile(
      join(outDir, side, "migrations", name, "migration.sql"),
      `-- ${side}${text}\n`,
    );
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "regenerate-baselines-"));
  for (const path of sourceInputs) {
    const file = /\.\w+$/.test(path)
      ? path
      : join(path, "20250101000000_first", "migration.sql");
    await mkdir(join(root, dirname(file)), { recursive: true });
    await writeFile(join(root, file), `${path}\n`);
  }
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "inputs");
  server.query.mockResolvedValue({ rows: [{ major: 17, version: "17.0" }] });
  server.create.mockResolvedValue(new URL("postgresql://127.0.0.1/reference"));
  vi.mocked(generateBaselines).mockImplementation((_db, outDir, name) =>
    writeHistories(outDir, name),
  );
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

const regenerate = () =>
  regenerateBaselines(
    "HEAD",
    "postgresql://127.0.0.1/postgres",
    root,
    () => {},
  );

it("refuses a server of another major before it builds or writes anything", async () => {
  await writeHistories(
    join(root, baselineDirectory),
    "20260101000000_baseline",
  );
  const before = await snapshot(root);
  server.query.mockResolvedValue({ rows: [{ major: 18, version: "18.0" }] });
  await expect(regenerate()).rejects.toThrow("PostgreSQL 17 required");
  expect(server.create).not.toHaveBeenCalled();
  expect(server.run).not.toHaveBeenCalled();
  expect(await snapshot(root)).toEqual(before);
});

it("keeps the committed baselines byte-unchanged when generation fails", async () => {
  await writeHistories(
    join(root, baselineDirectory),
    "20260101000000_baseline",
  );
  const before = await snapshot(root);
  vi.mocked(generateBaselines).mockImplementation(async (_db, outDir, name) => {
    await writeHistories(outDir, `${name}_partial`);
    throw Error("generation failed");
  });
  await expect(regenerate()).rejects.toThrow("generation failed");
  expect(await snapshot(root)).toEqual(before);
  expect(server.close).toHaveBeenCalled();
});

it("puts every committed entry back and fails when a move into the target fails", async () => {
  const target = join(root, baselineDirectory);
  await writeHistories(
    target,
    "20260101000000_baseline",
    undefined,
    " committed",
  );
  await writeFile(join(target, "source.json"), "committed\n");
  const before = await snapshot(root);
  // The output lacks the Network history, so moving it into the target fails.
  vi.mocked(generateBaselines).mockImplementation((_db, outDir, name) =>
    writeHistories(outDir, name, ["shared"]),
  );
  await expect(regenerate()).rejects.toThrow("ENOENT");
  expect(await snapshot(root)).toEqual(before);
});

it("refreshes both committed histories", async () => {
  const target = join(root, baselineDirectory);
  await writeHistories(target, "20260101000000_baseline", undefined, " old");
  await regenerate();
  const after = await snapshot(target);
  for (const side of ["shared", "network"])
    expect(
      after[`/${side}/migrations/20260101000000_baseline/migration.sql`],
    ).toBe(`-- ${side}\n`);
});

it("gives byte-equal output on a second run and keeps the first run's name", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-09T10:20:30Z") });
  await regenerate();
  const first = await snapshot(join(root, baselineDirectory));
  vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
  await regenerate();
  expect(await snapshot(join(root, baselineDirectory))).toEqual(first);
  expect(Object.keys(first)).toContain(
    "/shared/migrations/20261209102030_baseline/migration.sql",
  );
  expect(JSON.parse(first["/source.json"])).toEqual({
    commit: git("rev-parse", "HEAD"),
    inputs: Object.fromEntries(
      sourceInputs.map((path) => [path, git("rev-parse", `HEAD:${path}`)]),
    ),
    legacyCount: 1,
    postgres: "17.0",
  });
});

it.each(sourceInputs.filter((path) => /\.(ts|json)$/.test(path)))(
  "refuses when the running %s differs from the ref",
  async (path) => {
    await writeFile(join(root, path), "changed\n");
    await expect(regenerate()).rejects.toThrow(`merge it first: ${path}`);
    expect(server.query).not.toHaveBeenCalled();
  },
);
