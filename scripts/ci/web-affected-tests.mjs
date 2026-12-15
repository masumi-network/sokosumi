#!/usr/bin/env node
// Runs Web's unit suite, or only the tests a pull request can affect.
//
// Run from apps/web (its `test:ci`). Without WEB_TESTS_CHANGED_SINCE it runs
// every test, as before. With it (a commit, set by `Test Web` on pull
// requests only) it diffs that commit against HEAD and runs:
//   - every test whose import graph reaches a changed file (Vitest `related`),
//   - every test that reads files from disk ("scanner" tests: they check
//     source they never import, so the import graph cannot see their inputs),
//   - everything, when a changed file is configuration, a setup file, a
//     deleted or renamed module, or when the changes select no test at all.
//
// Plain `vitest --changed` is not safe here: Web resolves most workspace
// packages (`@sokosumi/net`, `@sokosumi/core-client`, …) to their built
// `dist`, so a change in `packages/net/src` matches no module in the graph and
// selects nothing. This maps a package change to that package's `dist` files,
// which Turbo builds before `test:ci` runs. The self-check below fails the run
// if any package Web depends on stops selecting a test.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const WEB_ROOT = path.join(REPO_ROOT, "apps/web");

// A change here can alter how any test resolves, compiles or runs.
const RUN_ALL = [
  /(^|\/)package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^\.npmrc$/,
  /^\.nvmrc$/,
  /^patches\//,
  /(^|\/)tsconfig[^/]*\.json$/,
  /(^|\/)vitest\.[^/]*$/,
  /(^|\/)turbo\.json$/,
  /^\.github\//,
  /^apps\/web\/src\/test\/setup[^/]*$/,
  /^apps\/web\/\.env/,
  /^scripts\/ci\/web-affected-tests/,
];

const CODE = /\.(?:[cm]?[jt]sx?|json|css)$/;
const PACKAGE_TEST_ONLY = /(\.test\.[^/]+$|\/__tests__\/|\/__fixtures__\/)/;
const FS_READER =
  /from "(?:node:)?fs(?:\/promises)?"|require\("(?:node:)?fs(?:\/promises)?"\)|import\.meta\.glob/;

/** The reason a change set must run every test, or null. */
export function runAllReason(changes, webPackageDirs) {
  for (const { status, path: file, from } of changes) {
    const hit = RUN_ALL.find((pattern) => pattern.test(file));
    if (hit) return `${file} matches ${hit}`;
    // A test importing a removed module fails only when it runs.
    for (const gone of status === "D" ? [file] : status === "R" ? [from] : []) {
      if (isWebCode(gone, webPackageDirs))
        return `${gone} was ${status === "D" ? "deleted" : "renamed"}`;
    }
  }
  return null;
}

/** True for source Web's tests can import: Web itself or a package it depends on. */
export function isWebCode(file, webPackageDirs) {
  if (!CODE.test(file)) return false;
  if (/^apps\/web\/(src|agents|e2e)\//.test(file)) return true;
  const dir = packageDir(file);
  return (
    dir !== null && webPackageDirs.has(dir) && !PACKAGE_TEST_ONLY.test(file)
  );
}

function packageDir(file) {
  const match = /^packages\/[^/]+/.exec(file);
  return match ? match[0] : null;
}

/** Parses `git diff --name-status -M`. */
export function parseNameStatus(output) {
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, first, second] = line.split("\t");
      const code = status[0];
      return code === "R" || code === "C"
        ? { status: code, from: first, path: second }
        : { status: code, path: first };
    });
}

/** Workspace package dirs Web reaches through `workspace:` dependencies. */
export function webPackageDirs(repoRoot = REPO_ROOT) {
  const byName = new Map();
  for (const dir of readdirSync(path.join(repoRoot, "packages"))) {
    const file = path.join(repoRoot, "packages", dir, "package.json");
    if (existsSync(file))
      byName.set(
        JSON.parse(readFileSync(file, "utf8")).name,
        `packages/${dir}`,
      );
  }
  const dirs = new Set();
  const visit = (manifestPath) => {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    for (const [name, version] of Object.entries({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    })) {
      const dir = byName.get(name);
      if (!String(version).startsWith("workspace:") || !dir || dirs.has(dir))
        continue;
      dirs.add(dir);
      visit(path.join(repoRoot, dir, "package.json"));
    }
  };
  visit(path.join(repoRoot, "apps/web/package.json"));
  return dirs;
}

/**
 * Absolute module paths Vitest should treat as changed. A package file also
 * stands for the package's whole `dist`, the form Web imports it in.
 */
export function relatedModules(changes, dirs, repoRoot = REPO_ROOT) {
  const modules = new Set();
  for (const { status, path: file } of changes) {
    if (status === "D" || !isWebCode(file, dirs)) continue;
    modules.add(path.join(repoRoot, file));
    const dir = packageDir(file);
    if (dir)
      for (const built of listFiles(path.join(repoRoot, dir, "dist")))
        modules.add(built);
  }
  return [...modules];
}

function listFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.[cm]?js$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** Web modules that read the filesystem; every test reaching one always runs. */
function fsReaders() {
  const readers = [];
  for (const top of ["src", "agents", "e2e"]) {
    const root = path.join(WEB_ROOT, top);
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
      const file = path.join(entry.parentPath, entry.name);
      if (FS_READER.test(readFileSync(file, "utf8"))) readers.push(file);
    }
  }
  return readers;
}

async function affected(vitest, related) {
  vitest.config.related = related;
  const specs = await vitest.getRelevantTestSpecifications();
  return new Set(specs.map((spec) => spec.moduleId));
}

/**
 * Fails when a source change in Web or in any package it depends on selects
 * no test: the `dist` mapping above, or Vitest's graph, stopped reaching it.
 */
async function selfCheck(vitest, dirs) {
  const empty = [];
  for (const dir of ["apps/web/src", ...dirs]) {
    const tracked = execFileSync("git", ["-C", REPO_ROOT, "ls-files", dir], {
      encoding: "utf8",
    });
    const changes = parseNameStatus(tracked.replace(/^/gm, "M\t"));
    if ((await affected(vitest, relatedModules(changes, dirs))).size === 0)
      empty.push(dir);
  }
  if (empty.length > 0) {
    throw new Error(
      `Affected-test selection returned no test for a source change in: ${empty.join(", ")}. ` +
        "Web imports these packages, so a change there must select the tests that import them. " +
        "Check how Web resolves the package (vitest.config.mts aliases, the package's exports) and that its dist is built.",
    );
  }
}

async function main() {
  const since = process.env.WEB_TESTS_CHANGED_SINCE;
  const { startVitest, createVitest } = await import("vitest/node");
  const options = { run: true, watch: false };

  if (!since) {
    await startVitest("test", [], options);
    return;
  }

  const diff = execFileSync(
    "git",
    ["-C", REPO_ROOT, "diff", "--name-status", "-M", since, "HEAD"],
    {
      encoding: "utf8",
    },
  );
  const changes = parseNameStatus(diff);
  const dirs = webPackageDirs();
  let reason = runAllReason(changes, dirs);
  let files = [];

  if (!reason) {
    const vitest = await createVitest("test", options);
    try {
      await selfCheck(vitest, dirs);
      const changed = await affected(vitest, relatedModules(changes, dirs));
      const scanners = await affected(vitest, fsReaders());
      const webCode = changes.some(({ path: file }) => isWebCode(file, dirs));
      if (webCode && changed.size === 0) {
        reason = "the changed Web code selected no test";
        console.log(
          `::warning title=Web tests::${reason}; running every test.`,
        );
      }
      files = [...new Set([...changed, ...scanners])].sort();
      console.log(
        `Web tests: ${changed.size} affected by ${changes.length} changed files, plus ${scanners.size} scanner tests.`,
      );
    } finally {
      await vitest.close();
    }
  }

  if (reason) {
    console.log(`Web tests: running every test (${reason}).`);
    await startVitest("test", [], options);
    return;
  }
  // Absolute paths, so a filter cannot also match a same-named file elsewhere.
  await startVitest("test", files, options);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
