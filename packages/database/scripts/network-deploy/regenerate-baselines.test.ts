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
import { replayHistoricalMigrations } from "./historical-replay.js";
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
vi.mock("./historical-replay.js", () => ({
  replayHistoricalMigrations: vi.fn().mockResolvedValue(1),
}));
vi.mock("./baseline-generator.js", () => ({ generateBaselines: vi.fn() }));
const fsFault = vi.hoisted(() => ({
  beforeRename: undefined as ((from: string, to: string) => void) | undefined,
}));
vi.mock("node:fs/promises", async () => {
  const actual =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  return {
    ...actual,
    rename: async (
      from: Parameters<typeof actual.rename>[0],
      to: Parameters<typeof actual.rename>[1],
    ) => {
      fsFault.beforeRename?.(String(from), String(to));
      return actual.rename(from, to);
    },
  };
});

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
      // Background maintenance outlives the commit and removes its lock file
      // while a test copies this repository.
      "-c",
      "maintenance.auto=false",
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
  fsFault.beforeRename = undefined;
  root = await mkdtemp(join(tmpdir(), "regenerate-baselines-"));
  for (const path of sourceInputs) {
    const file = /\.\w+$/.test(path)
      ? path
      : join(path, "20250101000000_first", "migration.sql");
    await mkdir(join(root, dirname(file)), { recursive: true });
    await writeFile(
      join(root, file),
      path.endsWith("/historical-order.json")
        ? JSON.stringify(["20250101000000_first"])
        : `${path}\n`,
    );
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
  fsFault.beforeRename = undefined;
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
  expect(replayHistoricalMigrations).toHaveBeenCalledWith(
    expect.anything(),
    expect.any(URL),
    expect.stringContaining("/source/packages/database/prisma/migrations"),
    ["20250101000000_first"],
    expect.any(String),
  );
  const after = await snapshot(target);
  for (const side of ["shared", "network"])
    expect(
      after[`/${side}/migrations/20260101000000_baseline/migration.sql`],
    ).toBe(`-- ${side}\n`);
});

it("leaves no empty target behind when the first run fails to move a history", async () => {
  vi.mocked(generateBaselines).mockImplementation((_db, outDir, name) =>
    writeHistories(outDir, name, ["shared"]),
  );
  await expect(regenerate()).rejects.toThrow("ENOENT");
  await expect(readdir(join(root, baselineDirectory))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(
    (await readdir(join(root, "packages/database"))).filter((name) =>
      name.startsWith(".regenerate-"),
    ),
  ).toEqual([]);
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

it("finishes remaining put-backs and keeps the work folder when a put-back fails", async () => {
  const target = join(root, baselineDirectory);
  await writeHistories(
    target,
    "20260101000000_baseline",
    undefined,
    " committed",
  );
  await writeFile(join(target, "source.json"), "committed\n");
  // The output lacks the Network history, so restoration runs; deny putting Shared back.
  vi.mocked(generateBaselines).mockImplementation((_db, outDir, name) =>
    writeHistories(outDir, name, ["shared"]),
  );
  fsFault.beforeRename = (from, to) => {
    if (from.endsWith("/committed/shared") && to === join(target, "shared")) {
      throw Object.assign(new Error("put-back failed"), { code: "EACCES" });
    }
  };
  const error = await regenerate().then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(Error);
  const [work] = (await readdir(join(root, "packages/database"))).filter(
    (name) => name.startsWith(".regenerate-"),
  );
  expect(work).toBeDefined();
  const kept = join(root, "packages/database", work ?? "");
  expect(error instanceof Error ? error.message : "").toContain(kept);
  expect(await snapshot(target)).toEqual({
    "/network/migrations/20260101000000_baseline/migration.sql":
      "-- network committed\n",
    "/source.json": "committed\n",
  });
  expect(await snapshot(kept)).toMatchObject({
    "/committed/shared/migrations/20260101000000_baseline/migration.sql":
      "-- shared committed\n",
  });
});
