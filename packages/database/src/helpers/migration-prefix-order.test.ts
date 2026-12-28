import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  findMigrationOrderViolations,
  findMultiRootMigrationOrderViolations,
  type MigrationRootOrderInput,
  newestMigration,
} from "./migration-prefix-order.js";
import { MIGRATION_PREFIX } from "./migration-prefix-uniqueness.js";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const historyRoots = [
  "network-migrations/shared/migrations",
  "network-migrations/network/migrations",
];
const baseRefVariable = "MIGRATION_ORDER_BASE_REF";
const baseRef = process.env[baseRefVariable];

// `./` resolves the path from `cwd`. `--full-tree` stops ls-tree from also
// filtering the listing by `cwd`, which would empty it. `-d` keeps folders
// only, as the head listing does. `-z` prints each name as it is; without
// it, git quotes non-ASCII names.
function listMigrationFolders(
  ref: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  relDir: string,
): string[] {
  return execFileSync(
    "git",
    ["ls-tree", "-d", "-z", "--full-tree", "--name-only", `${ref}:./${relDir}`],
    { cwd, env, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
}

/** A root's folders at `ref`, or null when that commit holds no such root. A ref that does not resolve throws. */
function baseFolders(
  ref: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  relDir: string,
): string[] | null {
  execFileSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    cwd,
    env,
    stdio: "ignore",
  });
  try {
    execFileSync("git", ["cat-file", "-e", `${ref}:./${relDir}`], {
      cwd,
      env,
      stdio: "ignore",
    });
  } catch {
    return null;
  }
  return listMigrationFolders(ref, cwd, env, relDir);
}

/** A base that holds none of the roots removed nothing, so every head folder is new; one that holds only some throws. */
function historyViolations(
  roots: (Omit<MigrationRootOrderInput, "baseFolders"> & {
    baseFolders: readonly string[] | null;
  })[],
) {
  const held = roots.filter((root) => root.baseFolders !== null);
  if (held.length === 0)
    return roots.flatMap(({ root, headFolders }) =>
      headFolders
        .filter((folder) => !MIGRATION_PREFIX.test(folder))
        .sort()
        .map((folder) => ({ root, folder, reason: "unstamped" as const })),
    );
  if (held.length < roots.length)
    throw new Error("The base holds only some of the migration roots.");
  return findMultiRootMigrationOrderViolations(
    held as MigrationRootOrderInput[],
  );
}

describe("findMigrationOrderViolations", () => {
  const base = [
    "20260101120000_one",
    "20260102120000_two",
    "migration_lock.toml",
  ];

  it("accepts a new folder stamped after the newest base folder", () => {
    expect(
      findMigrationOrderViolations([...base, "20260103120000_three"], base),
    ).toEqual([]);
    expect(
      findMigrationOrderViolations([...base, "20260102120001_same_day"], base),
    ).toEqual([]);
  });

  it("ignores folders already on the base, however old", () => {
    expect(findMigrationOrderViolations(base, base)).toEqual([]);
  });

  it("rejects a new folder stamped before the newest base folder", () => {
    expect(
      findMigrationOrderViolations([...base, "20260101130000_late"], base),
    ).toEqual([{ folder: "20260101130000_late", reason: "not-after-base" }]);
  });

  it("rejects a new folder that reuses the newest base stamp", () => {
    expect(
      findMigrationOrderViolations([...base, "20260102120000_twin"], base),
    ).toEqual([{ folder: "20260102120000_twin", reason: "not-after-base" }]);
  });

  it("finds the newest base folder whatever the input order", () => {
    const unsorted = [
      "20260102120000_two",
      "migration_lock.toml",
      "20260101120000_one",
    ];
    expect(
      findMigrationOrderViolations(
        [...unsorted, "20260101130000_late"],
        unsorted,
      ),
    ).toEqual([{ folder: "20260101130000_late", reason: "not-after-base" }]);
  });

  it("rejects a new folder without a 14-digit stamp and underscore", () => {
    expect(
      findMigrationOrderViolations(
        [
          ...base,
          "notes",
          "2026010312000a_letter",
          "202601031200001_long",
          "2026-01-03_dashes",
        ],
        base,
      ),
    ).toEqual([
      { folder: "2026-01-03_dashes", reason: "unstamped" },
      { folder: "202601031200001_long", reason: "unstamped" },
      { folder: "2026010312000a_letter", reason: "unstamped" },
      { folder: "notes", reason: "unstamped" },
    ]);
  });

  it("rejects renaming a base folder to a fresh stamp", () => {
    expect(
      findMigrationOrderViolations(
        ["20260102120000_two", "20260103120000_one"],
        base,
      ),
    ).toEqual([{ folder: "20260101120000_one", reason: "removed" }]);
  });

  it("rejects deleting or renaming the newest base folder", () => {
    const newestRemoved = [{ folder: "20260102120000_two", reason: "removed" }];
    expect(findMigrationOrderViolations(["20260101120000_one"], base)).toEqual(
      newestRemoved,
    );
    expect(
      findMigrationOrderViolations(
        ["20260101120000_one", "20260103120000_two"],
        base,
      ),
    ).toEqual(newestRemoved);
  });

  it("throws when the base lists no stamped folder", () => {
    for (const emptyBase of [[], ["migration_lock.toml"]]) {
      expect(() =>
        findMigrationOrderViolations(["20260101120000_one"], emptyBase),
      ).toThrow("The base lists no stamped migration folder.");
    }
  });

  it("lists every stamped base folder as removed from an empty head, in name order", () => {
    expect(findMigrationOrderViolations([], [...base].reverse())).toEqual([
      { folder: "20260101120000_one", reason: "removed" },
      { folder: "20260102120000_two", reason: "removed" },
    ]);
  });
});

describe("newestMigration", () => {
  it("skips entries without a stamp", () => {
    expect(newestMigration(["migration_lock.toml", "20260101120000_one"])).toBe(
      "20260101120000_one",
    );
    expect(newestMigration(["migration_lock.toml"])).toBeUndefined();
  });
});

// scripts/ci/__tests__/migration-order-step.test.mjs checks the rest of the
// step. This test fails when the name read below drifts from the one CI sets.
describe("the Test Packages step", () => {
  it("runs this file with the base ref set", () => {
    const script = readFileSync(
      join(packageRoot, "../../scripts/ci/migration-order.sh"),
      "utf8",
    );
    const command = script
      .split("\n")
      .find((line) => line.trimStart().startsWith(`${baseRefVariable}=`));
    expect(command).toContain("pnpm --filter @sokosumi/database");
    expect(command).toContain(
      relative(packageRoot, fileURLToPath(import.meta.url)),
    );
  });
});

describe("listMigrationFolders", () => {
  // A git hook exports GIT_DIR and GIT_INDEX_FILE, which would point these
  // commands at the caller's repo. The caller's config can also ignore or
  // sign files. So git runs here without any of that. The bogus GIT_DIR
  // makes this test fail if the filter ever lets one through.
  const callerEnv = { ...process.env, GIT_DIR: "/nonexistent/.git" };
  const env = {
    ...Object.fromEntries(
      Object.entries(callerEnv).filter(([key]) => !key.startsWith("GIT_")),
    ),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };

  it("skips files, so a stamped file on the base is not a removal", () => {
    const repo = mkdtempSync(join(tmpdir(), "migration-order-"));
    try {
      const migrations = join(repo, historyRoots[0]);
      mkdirSync(join(migrations, "20260101120000_one"), { recursive: true });
      writeFileSync(join(migrations, "20260101120000_one/migration.sql"), "");
      writeFileSync(join(migrations, "20260102120000_file.sql"), "");
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo, env, stdio: "ignore" });
      git("init", "-q");
      // `-f`: git reads a default ignore file even with its config off.
      git("add", "-f", ".");
      git("commit", "-q", "-m", "base");
      expect(listMigrationFolders("HEAD", repo, env, historyRoots[0])).toEqual([
        "20260101120000_one",
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("lists folders from a non-default migration root", () => {
    const repo = mkdtempSync(join(tmpdir(), "migration-order-root-"));
    try {
      const shared = join(repo, "prisma/shared/migrations");
      mkdirSync(join(shared, "20261207000000_baseline"), { recursive: true });
      writeFileSync(join(shared, "20261207000000_baseline/migration.sql"), "");
      writeFileSync(join(shared, "migration_lock.toml"), "");
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo, env, stdio: "ignore" });
      git("init", "-q");
      git("add", "-f", ".");
      git("commit", "-q", "-m", "base");
      expect(
        listMigrationFolders("HEAD", repo, env, "prisma/shared/migrations"),
      ).toEqual(["20261207000000_baseline"]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  /** A one-commit repository holding `folders` under each named root. */
  function baseRepo(
    roots: Record<string, string[]>,
    run: (repo: string) => void,
  ) {
    const repo = mkdtempSync(join(tmpdir(), "migration-order-history-"));
    try {
      writeFileSync(join(repo, "README"), "");
      for (const [root, folders] of Object.entries(roots))
        for (const folder of folders) {
          mkdirSync(join(repo, root, folder), { recursive: true });
          writeFileSync(join(repo, root, folder, "migration.sql"), "");
        }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo, env, stdio: "ignore" });
      git("init", "-q");
      git("add", "-f", ".");
      git("commit", "-q", "-m", "base");
      run(repo);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }
  const [shared, network] = historyRoots;
  const baseline = ["20261209055118_baseline"];
  const read = (repo: string, heads: Record<string, string[]>) =>
    historyViolations(
      historyRoots.map((root) => ({
        root,
        headFolders: heads[root] ?? [],
        baseFolders: baseFolders("HEAD", repo, env, root),
      })),
    );

  it("throws on a base ref that does not resolve, never reading it as a base without the roots", () => {
    baseRepo({}, (repo) => {
      expect(() => baseFolders("no-such-ref", repo, env, shared)).toThrow();
    });
  });

  it("counts nothing removed and every head folder new on a base without the roots, so only an unstamped folder is a violation", () => {
    baseRepo({}, (repo) => {
      expect(read(repo, { [shared]: baseline, [network]: baseline })).toEqual(
        [],
      );
      expect(
        read(repo, { [shared]: baseline, [network]: [...baseline, "notes"] }),
      ).toEqual([{ root: network, folder: "notes", reason: "unstamped" }]);
    });
  });

  it("throws on a base that holds only one of the two roots", () => {
    baseRepo({ [shared]: baseline }, (repo) => {
      expect(() =>
        read(repo, { [shared]: baseline, [network]: baseline }),
      ).toThrow("The base holds only some of the migration roots.");
    });
  });

  it("reports a removed or misordered folder in either root when the base holds both", () => {
    baseRepo({ [shared]: baseline, [network]: baseline }, (repo) => {
      expect(read(repo, { [shared]: baseline, [network]: baseline })).toEqual(
        [],
      );
      expect(
        read(repo, {
          [shared]: [...baseline, "20260101000000_too_old"],
          [network]: [],
        }),
      ).toEqual([
        { root: network, folder: baseline[0], reason: "removed" },
        {
          root: shared,
          folder: "20260101000000_too_old",
          reason: "not-after-base",
        },
      ]);
    });
  });
});

describe("findMultiRootMigrationOrderViolations", () => {
  it("checks each root against its own newest base stamp", () => {
    const sharedBase = ["20261207000000_baseline", "20261209000000_shared_new"];
    const networkBase = ["20261207000000_baseline"];
    expect(
      findMultiRootMigrationOrderViolations([
        { root: "shared", headFolders: sharedBase, baseFolders: sharedBase },
        {
          root: "network",
          headFolders: [...networkBase, "20261208000000_network_only"],
          baseFolders: networkBase,
        },
      ]),
    ).toEqual([]);
  });

  it("tags out-of-order, unstamped, and removed violations by root in root order", () => {
    const sharedBase = ["20261207000000_baseline"];
    const networkBase = ["20261207000000_baseline", "20261208000000_net_two"];
    expect(
      findMultiRootMigrationOrderViolations([
        {
          root: "shared",
          headFolders: [...sharedBase, "notes"],
          baseFolders: sharedBase,
        },
        {
          root: "network",
          headFolders: [
            "20261207000000_baseline",
            "20261207120000_too_old",
            "20261209000000_renamed",
          ],
          baseFolders: networkBase,
        },
      ]),
    ).toEqual([
      {
        root: "network",
        folder: "20261207120000_too_old",
        reason: "not-after-base",
      },
      {
        root: "network",
        folder: "20261208000000_net_two",
        reason: "removed",
      },
      { root: "shared", folder: "notes", reason: "unstamped" },
    ]);
  });

  it("throws on empty roots, duplicate root names, or an empty base in any root", () => {
    const valid = ["20261207000000_baseline"];
    expect(() => findMultiRootMigrationOrderViolations([])).toThrow(
      /At least one migration root/,
    );
    expect(() =>
      findMultiRootMigrationOrderViolations([
        { root: "", headFolders: valid, baseFolders: valid },
      ]),
    ).toThrow(/non-empty/);
    expect(() =>
      findMultiRootMigrationOrderViolations([
        { root: "shared", headFolders: valid, baseFolders: valid },
        { root: "shared", headFolders: valid, baseFolders: valid },
      ]),
    ).toThrow(/Duplicate migration root: shared/);
    expect(() =>
      findMultiRootMigrationOrderViolations([
        { root: "shared", headFolders: valid, baseFolders: valid },
        { root: "network", headFolders: valid, baseFolders: [] },
      ]),
    ).toThrow("The base lists no stamped migration folder.");
  });
});

// CI sets MIGRATION_ORDER_BASE_REF to the PR merge commit's first parent, the
// merge group's base SHA, or on workflow_dispatch to the default branch tip.
// Locally, run `pnpm migration:order` to fetch and compare with `origin/main`.
// If the branch is behind main, merge `origin/main` first. The head side
// reads the working tree, including untracked migration folders.
describe.skipIf(!baseRef)("both histories against the base ref", () => {
  it("adds only stamped folders after the base's newest in each root and keeps the rest", () => {
    const roots = historyRoots.map((root) => ({
      root,
      headFolders: readdirSync(join(packageRoot, root), {
        withFileTypes: true,
      })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name),
      baseFolders: baseFolders(baseRef ?? "", packageRoot, process.env, root),
    }));
    expect(
      historyViolations(roots),
      [
        `Base: ${baseRef}. Newest per root: ${roots.map(({ root, baseFolders }) => `${root} ${baseFolders ? newestMigration(baseFolders) : "(not on the base)"}`).join(", ")}.`,
        "not-after-base, unstamped: rename the folder to <stamp>_<name>, with a 14-digit stamp above that newest one. `date -u +%Y%m%d%H%M%S` gives one when the clock is past it.",
        "removed: restore the folder. Applied migrations keep their names. To undo one, add a new migration.",
        "A Preview that applied the old name needs `/reset-db <network>` on the PR.",
      ].join("\n"),
    ).toEqual([]);
  });
});
