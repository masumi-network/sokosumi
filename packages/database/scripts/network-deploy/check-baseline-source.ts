import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const repositoryRoot = fileURLToPath(
  new URL("../../../..", import.meta.url),
);
// Not under prisma/: the legacy config merges every .prisma file there into one schema.
export const baselineName = "20261209055118_baseline";
export const baselineDirectory = "packages/database/network-migrations";
// A git object id names a file's bytes, or every path and byte of a tree.
export const sourceInputs = [
  "packages/database/prisma/migrations",
  "packages/database/prisma/network-layout",
  "packages/database/prisma/network-tables.json",
  "packages/database/scripts/split-network-layout.sh",
  "packages/database/scripts/network-deploy/baseline-generator.ts",
  "packages/database/scripts/network-deploy/historical-order.json",
  "packages/database/scripts/network-deploy/historical-replay.ts",
  "packages/database/scripts/network-rehearsal/catalog.ts",
  "packages/database/scripts/network-rehearsal/checks.ts",
];
const [legacyTree] = sourceInputs;

export function git(root: string, args: string[]) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

/** Each input's object id at `revision`; an input the revision lacks is absent. */
export function inputIds(root: string, revision: string) {
  const ids: Record<string, string> = {};
  for (const path of sourceInputs) {
    try {
      ids[path] = git(root, ["rev-parse", "--verify", `${revision}:${path}`]);
    } catch {}
  }
  return ids;
}

export function checkBaselineSource(
  root: string,
  ref: string,
  log: (line: string) => void,
) {
  const directory = join(root, baselineDirectory);
  try {
    git(root, ["rev-parse", "--verify", `${ref}^{commit}`]);
  } catch {
    log(`${ref} does not resolve`);
    return 1;
  }
  // Freeze the registration inputs, while allowing append-only migrations.
  if (
    git(root, [
      "ls-tree",
      "--name-only",
      ref,
      "--",
      baselineDirectory + "/source.json",
    ])
  ) {
    const frozen = [
      "source.json",
      ...["shared", "network"].map(
        (side) => `${side}/migrations/${baselineName}/migration.sql`,
      ),
    ];
    for (const file of frozen) {
      const path = join(baselineDirectory, file);
      if (
        !existsSync(join(root, path)) ||
        git(root, ["hash-object", path]) !==
          git(root, ["rev-parse", ref + ":" + path])
      ) {
        log("Changed Network baseline: " + path);
        return 1;
      }
    }
  }
  if (!existsSync(join(directory, "source.json"))) {
    log("no Network baselines committed");
    return 0;
  }
  const recorded = JSON.parse(
    readFileSync(join(directory, "source.json"), "utf8"),
  ).inputs;
  const present = existsSync(join(root, legacyTree));
  if (present)
    log(
      `${legacyTree} must not exist after the Network switch; see packages/database/AGENTS.md.`,
    );
  const current = inputIds(root, ref);
  // A base without the legacy tree is past the switch: nothing to compare.
  if (!current[legacyTree]) {
    log(`${ref} holds no ${legacyTree}: historical inputs are frozen`);
    return present ? 1 : 0;
  }
  const changed = sourceInputs.filter(
    (path) => !current[path] || recorded?.[path] !== current[path],
  );
  for (const path of changed) log(`changed since generation: ${path}`);
  if (changed.length) {
    log(
      `${changed.length} of ${sourceInputs.length} inputs differ from ${ref}: run scripts/network-deploy/regenerate-baselines.ts ${ref}`,
    );
    return 1;
  }
  log(`${sourceInputs.length} inputs match ${ref}`);
  return present ? 1 : 0;
}

if (import.meta.main)
  process.exitCode = checkBaselineSource(
    repositoryRoot,
    process.argv[2] ?? "origin/main",
    console.info,
  );
