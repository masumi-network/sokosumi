#!/usr/bin/env node
// Runs Web's unit suite, or only the tests a pull request can affect.
//
// Run from apps/web (its `test:ci`). Without WEB_TESTS_CHANGED_SINCE it runs
// every test, as before. With it (a commit, set by `Test Web` on pull
// requests only) it diffs that commit against HEAD and runs:
//   - every test whose import graph reaches a changed file (Vitest `related`),
//   - every test that reaches a module reading the disk or importing a
//     computed path ("always-run" tests: the import graph cannot see what they
//     read or load),
//   - everything, in every other case. It fails closed: a change it cannot
//     classify, a deleted or renamed module, config, setup files, CSS, Web
//     files outside src/agents/e2e/messages, an error while selecting, or a
//     change to Web code that selects no test all run the whole suite.
//
// Plain `vitest --changed` is not safe here: Web resolves most workspace
// packages (`@sokosumi/net`, `@sokosumi/core-client`, …) to their built
// `dist`, so a change in `packages/net/src` matches no module in the graph and
// selects nothing. This maps a package change to that package's `dist` files,
// which Turbo builds before `test:ci` runs. The self-check below fails the job
// (after running every test) if any package Web depends on stops selecting one.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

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
  /^scripts\/ci\/web-affected-tests/,
  // Web's setupFiles and what they import, loaded before every test.
  /^apps\/web\/src\/test\/setup[^/]*$/,
  /^packages\/utils\/src\/test-console\.ts$/,
];

// Files the Vitest graph tracks by import: source and JSON (messages included).
const GRAPHED_WEB =
  /^apps\/web\/(?:(?:src|agents|e2e)\/.+\.(?:[cm]?[jt]sx?|json)|messages\/[^/]+\.json)$/;
const GRAPHED_PACKAGE = /\.(?:[cm]?[jt]sx?|json)$/;
const PACKAGE_TEST_ONLY = /(\.test\.[^/]+$|\/__tests__\/|\/__fixtures__\/)/;

// A module that reads the disk or spawns a process: the graph cannot see its
// inputs. Matches the specifier in `from`, `import()`, `require()` and
// `createRequire` alike.
const DISK =
  /["'](?:node:)?(?:fs|fs\/promises|child_process|module)["']|["'](?:fast-glob|globby|tinyglobby|glob)["']|import\.meta\.glob/;
// Treat comments between the loader and its arguments and quoted loader
// names as ambiguous, even when they occur inside a comment.
const LOADER = String.raw`\b(?:import|require|importActual|importMock|requireActual|requireMock|mock|doMock|unmock|doUnmock)\b`;
const TYPE_ARGUMENT = String.raw`(?:\s*<(?:[^<>]|<(?:[^<>]|<[^<>]*>)*>)*>)?`;
const LITERAL_CALL = String.raw`\(\s*(?:"[^"\\\n]*"|'[^'\\\n]*')\s*[,)]`;
const COMPUTED_IMPORT = [
  new RegExp(String.raw`${LOADER}["'\x60]\s*[\]/]`),
  new RegExp(
    String.raw`${LOADER}(?!${TYPE_ARGUMENT}\s*${LITERAL_CALL})\s*[(/<?]`,
  ),
  /\b(?:require|import\.meta)\s*(?:\.(?!url\b)|\[)/,
  // `new URL(path, import.meta.url)` with a computed path, as read by `fs`.
  /\bnew\s+URL\s*\((?!\s*["'][^"'`\n]*["']\s*,)[^;]*?import\.meta\.url/,
];

/** True when the graph cannot see what this module reads or loads. */
export function alwaysRuns(source) {
  return (
    DISK.test(source) || COMPUTED_IMPORT.some((pattern) => pattern.test(source))
  );
}

function packageDir(file) {
  const match = /^packages\/[^/]+/.exec(file);
  return match ? match[0] : null;
}

/** Inside Web or a package Web depends on. */
function inWebReach(file, dirs) {
  return file.startsWith("apps/web/") || dirs.has(packageDir(file));
}

/**
 * How one changed path affects Web's tests: "all" (run every test),
 * "select" (the graph finds its tests), or "ignore" (Web cannot reach it).
 */
export function classify({ status, path: file, from }, dirs) {
  for (const candidate of [file, from].filter(Boolean)) {
    if (RUN_ALL.some((pattern) => pattern.test(candidate)))
      return { kind: "all", reason: `${candidate} is configuration` };
  }
  const paths = [file, from].filter(Boolean);
  if (!paths.some((candidate) => inWebReach(candidate, dirs)))
    return { kind: "ignore" };
  // A test importing a removed or moved module fails only when it runs.
  if (status !== "M" && status !== "A")
    return { kind: "all", reason: `${from ?? file} was ${status}` };
  if (file.startsWith("apps/web/"))
    return GRAPHED_WEB.test(file)
      ? { kind: "select" }
      : { kind: "all", reason: `${file} is not tracked by the import graph` };
  return GRAPHED_PACKAGE.test(file)
    ? { kind: "select" }
    : { kind: "all", reason: `${file} is not tracked by the import graph` };
}

/** The reason a change set must run every test, or null. */
export function runAllReason(changes, dirs) {
  for (const change of changes) {
    const result = classify(change, dirs);
    if (result.kind === "all") return result.reason;
  }
  return null;
}

/**
 * Parses `git diff --name-status -M -z`. NUL-separated, so git never quotes a
 * path (it does without `-z` for spaces and non-ASCII names).
 */
export function parseNameStatus(output) {
  const fields = output.split("\0").filter(Boolean);
  const changes = [];
  for (let index = 0; index < fields.length; ) {
    const code = fields[index++][0];
    if (code === "R" || code === "C")
      changes.push({
        status: code,
        from: fields[index++],
        path: fields[index++],
      });
    else changes.push({ status: code, path: fields[index++] });
  }
  return changes;
}

const CLI_MANIFEST = "apps/cli/package.json";

function versionOnly(before, after) {
  return (
    typeof before.version === "string" &&
    typeof after.version === "string" &&
    before.version !== after.version &&
    isDeepStrictEqual({ ...before, version: after.version }, after)
  );
}

// Files outside their own workspace that Test Web tests read from disk. The
// shadow selection keeps Web for a change to one; it is not a list of every
// crossing.
export const WEB_DISK_INPUTS = new Set([
  "apps/web/src/app/globals.css",
  "apps/cmo/src/app/globals.css",
  "packages/utils/src/index.ts",
]);

export function shadowSelection(input) {
  try {
    const { changes, readManifest, dirs, core, full } = input;
    if (
      !(
        dirs instanceof Set &&
        dirs.has("apps/web") &&
        core instanceof Set &&
        core.has("apps/core")
      )
    )
      return { skip: [], reason: "unreadable input graph" };
    if (!changes.length) return { skip: [], reason: "empty diff" };
    const skip = new Set(["web", "core", "core-postgres", "packages"]);
    for (const change of changes) {
      const file = change.path;
      if (!["M", "A"].includes(change.status) || change.from || full(file))
        return { skip: [], reason: "shared or unsupported change" };
      const dir = file.split("/").slice(0, 2).join("/");
      const pkg = packageDir(file);
      if (file === CLI_MANIFEST) {
        if (
          change.status !== "M" ||
          !versionOnly(readManifest("base"), readManifest("head"))
        )
          return { skip: [], reason: "CLI configuration" };
      } else if (
        !(
          /^apps\/(web|cmo|cmo-cli|cmo-website|core|cli)\/(src|public|messages)\/.+\.(?:[cm]?[jt]sx?|css|json)$/.test(
            file,
          ) ||
          (/^packages\/[^/]+\/src\/.+\.(?:[cm]?[jt]sx?|css|json)$/.test(file) &&
            (dirs.has(dir) || core.has(dir))) ||
          /^apps\/cli\/(CHANGELOG\.md|\.release-please-manifest\.json)$/.test(
            file,
          )
        )
      )
        return { skip: [], reason: "unknown input" };
      if (dirs.has(dir) || WEB_DISK_INPUTS.has(file)) skip.delete("web");
      if (pkg) skip.delete("packages");
      // Raw SQL preparation walks Core source outside the test import graph.
      // Keep both jobs for disk data, except the isolated CLI release metadata.
      if (
        core.has(dir) ||
        (file.endsWith(".json") &&
          file !== CLI_MANIFEST &&
          file !== "apps/cli/.release-please-manifest.json")
      ) {
        skip.delete("core");
        skip.delete("core-postgres");
      }
    }
    return { skip: [...skip] };
  } catch {
    return { skip: [], reason: "unreadable diff or input graph" };
  }
}

/** Paths as `git ls-files -z` lists them, with their Git status. */
export function listedAs(status, output) {
  return output
    .split("\0")
    .filter(Boolean)
    .map((file) => ({ status, path: file }));
}

/**
 * Changes from `since` to the working tree, plus untracked files: whatever
 * the run tests is what gets classified, committed or not.
 */
export function changedSince(since, repoRoot = REPO_ROOT) {
  const git = (...args) =>
    execFileSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" });
  return [
    ...parseNameStatus(git("diff", "--name-status", "-M", "-z", since)),
    ...listedAs("?", git("ls-files", "-z", "--others", "--exclude-standard")),
  ];
}

// Each changed source file is checked on its own; past this many, run all.
export const MAX_SOURCE_CHECKS = 40;

/** Workspace package dirs Web reaches through `workspace:` dependencies. */
export function webPackageDirs(repoRoot = REPO_ROOT) {
  return workspaceDirs(repoRoot, ["apps/web"]);
}

export function workspaceDirs(repoRoot, roots) {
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
      if (!String(version).startsWith("workspace:") || dirs.has(dir)) continue;
      if (!dir) throw new Error(`Missing workspace dependency ${name}`);
      dirs.add(dir);
      visit(path.join(repoRoot, dir, "package.json"));
    }
  };
  for (const root of roots) visit(path.join(repoRoot, root, "package.json"));
  return dirs;
}

/**
 * Absolute module paths Vitest should treat as changed. A package source file
 * also stands for the package's whole `dist`, the form Web imports it in.
 */
export function relatedModules(changes, dirs, repoRoot = REPO_ROOT) {
  const modules = new Set();
  for (const change of changes) {
    if (classify(change, dirs).kind !== "select") continue;
    modules.add(path.join(repoRoot, change.path));
    const dir = packageDir(change.path);
    if (dir && !PACKAGE_TEST_ONLY.test(change.path))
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

/** Web modules whose tests always run (see `alwaysRuns`). */
export function alwaysRunModules(webRoot = WEB_ROOT) {
  const modules = [];
  for (const top of ["src", "agents", "e2e"]) {
    const root = path.join(webRoot, top);
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !/\.[cm]?[jt]sx?$/.test(entry.name)) continue;
      const file = path.join(entry.parentPath, entry.name);
      if (alwaysRuns(readFileSync(file, "utf8"))) modules.push(file);
    }
  }
  return modules;
}

/**
 * Picks the tests to run. `query(related)` returns the test files whose graph
 * reaches any of `related`. Returns `{ files }` or `{ reason, level }` to run
 * every test; it never throws, so a broken selection runs the whole suite.
 */
export async function select(input) {
  let result;
  try {
    try {
      result = await selectFiles(input);
    } finally {
      await input.close?.();
    }
    return result;
  } catch (error) {
    if (result?.level === "error") return result;
    return {
      reason: `selection failed: ${error?.stack ?? error}`,
      level: "warning",
    };
  }
}

async function selectFiles(input) {
  // Read inside `try`: each input may run git or walk the disk.
  const { changes, dirs, query } = input;
  const reason = runAllReason(changes, dirs);
  if (reason) return { reason, level: "notice" };
  const empty = [];
  for (const [label, probe] of input.probes) {
    if ((await query(relatedModules(probe, dirs))).size === 0)
      empty.push(label);
  }
  if (empty.length > 0)
    return {
      level: "error",
      reason:
        `affected-test selection returned no test for a source change in ${empty.join(", ")}. ` +
        "Check how Web resolves the package (vitest.config.mts aliases, its exports) and that its dist is built.",
    };
  // Each source file must select a test of its own: in one combined query
  // a file that selects tests would hide one that selects none.
  const sources = changes.filter(
    (change) => classify(change, dirs).kind === "select",
  );
  if (sources.length > MAX_SOURCE_CHECKS)
    return {
      reason: `${sources.length} changed source files, more than ${MAX_SOURCE_CHECKS} to check one by one`,
      level: "notice",
    };
  for (const source of sources) {
    if ((await query(relatedModules([source], dirs))).size === 0)
      return {
        reason: `${source.path} selected no test`,
        level: "warning",
      };
  }
  const changed = await query(relatedModules(changes, dirs));
  const always = await query(input.alwaysRun);
  return {
    files: [...new Set([...changed, ...always])].sort(),
    summary: `${changed.size} affected by ${changes.length} changed files, plus ${always.size} always-run tests`,
  };
}

function sourceProbes(dirs) {
  return ["apps/web/src", ...dirs].map((dir) => {
    const tracked = execFileSync(
      "git",
      ["-C", REPO_ROOT, "ls-files", "-z", dir],
      { encoding: "utf8" },
    );
    return [dir, listedAs("M", tracked)];
  });
}

async function main() {
  const since = process.env.WEB_TESTS_CHANGED_SINCE;
  // Browser Mode gives Web a separate Vitest peer graph. Mixing the root
  // runner with Web's matchers breaks rejects.toThrow in happy-dom.
  const requireWeb = createRequire(path.join(WEB_ROOT, "package.json"));
  const { startVitest, createVitest } = await import(
    requireWeb.resolve("vitest/node")
  );
  const options = { run: true, watch: false };
  let result = { reason: "WEB_TESTS_CHANGED_SINCE is unset", level: null };

  if (since) {
    let vitest;
    result = await select({
      get changes() {
        return changedSince(since);
      },
      get dirs() {
        return webPackageDirs();
      },
      get alwaysRun() {
        return alwaysRunModules();
      },
      get probes() {
        return sourceProbes(this.dirs);
      },
      async query(related) {
        vitest ??= await createVitest("test", options);
        vitest.config.related = related;
        const specs = await vitest.getRelevantTestSpecifications();
        return new Set(specs.map((spec) => spec.moduleId));
      },
      async close() {
        await vitest?.close();
      },
    });
  }

  if (result.files) {
    console.log(`Web tests: ${result.summary}.`);
    // Absolute paths, so a filter cannot also match a same-named file elsewhere.
    await startVitest("test", result.files, options);
    return;
  }
  if (result.level === "warning" || result.level === "error")
    console.log(
      `::${result.level} title=Web tests::${result.reason.split("\n")[0]}`,
    );
  console.log(`Web tests: running every test (${result.reason}).`);
  await startVitest("test", [], options);
  // A broken self-check still fails the job, after the whole suite ran.
  if (result.level === "error") process.exitCode = 1;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
