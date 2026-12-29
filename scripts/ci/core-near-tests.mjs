#!/usr/bin/env node
// Prints Core's PostgreSQL test files closest to the changes since a commit,
// one per line, for the quick check (scripts/ci/quick-check.sh).
//
// Vitest's import graph is no help here: every route test loads the whole app,
// so a one-line route change selects about 360 of the 444 files. This picks
//   - a changed test,
//   - a test that imports a changed file itself,
//   - a test named after a changed file in its folder (`post.ts` selects
//     `post-network-tag.postgres.test.ts`),
//   - ALWAYS below.
// It leaves tests out on purpose; CI runs every file.
//
// Usage: node scripts/ci/core-near-tests.mjs <commit>

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CORE = "apps/core/";
const TEST = ".postgres.test.ts";

// Every route change can break it: a new path parameter needs a value there.
// It caused 6 of the 13 real Core failures in CI from 22 to 29 December 2026.
const ALWAYS = ["src/routes/v1/first-rule.postgres.test.ts"];

const stem = (file) => file.replace(/\.[cm]?[jt]sx?$/, "");

/** `tests` maps each test path to its source; paths are relative to Core. */
export function nearTests(changed, tests) {
  const stems = new Set(
    changed.filter((file) => file.startsWith("src/")).map(stem),
  );
  if (stems.size === 0) return [];
  const near = (test, source) => {
    if (ALWAYS.includes(test) || stems.has(stem(test))) return true;
    for (const [, specifier] of source.matchAll(
      /["']((?:@|\.{1,2})\/[^"']+)["']/g,
    )) {
      const target = stem(
        specifier.startsWith("@/")
          ? `src/${specifier.slice(2)}`
          : path.posix.join(path.posix.dirname(test), specifier),
      );
      if (stems.has(target) || stems.has(`${target}/index`)) return true;
    }
    const name = test.slice(0, -TEST.length);
    return [...stems].some(
      (changedStem) =>
        path.posix.dirname(changedStem) === path.posix.dirname(name) &&
        (name === changedStem ||
          name.startsWith(`${changedStem}-`) ||
          name.startsWith(`${changedStem}.`)),
    );
  };
  return [...tests]
    .filter(([test, source]) => near(test, source))
    .map(([test]) => test);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const git = (...args) =>
    execFileSync("git", args, { encoding: "utf8" }).split("\0").filter(Boolean);
  process.chdir(git("rev-parse", "--show-toplevel")[0].trim());
  const inCore = (files) =>
    files
      .filter((file) => file.startsWith(CORE))
      .map((file) => file.slice(CORE.length));
  const changed = inCore([
    ...git("diff", "--name-only", "--no-renames", "-z", process.argv[2]),
    ...git("ls-files", "-z", "--others", "--exclude-standard"),
  ]);
  const files = inCore(
    git(
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      `${CORE}src`,
    ),
  ).filter((file) => file.endsWith(TEST) && existsSync(CORE + file));
  const tests = new Map(
    files.map((file) => [file, readFileSync(CORE + file, "utf8")]),
  );
  for (const test of nearTests(changed, tests)) console.log(test);
}
