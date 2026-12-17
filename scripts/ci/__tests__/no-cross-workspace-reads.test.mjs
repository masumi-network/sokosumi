import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, it } from "vitest";
import { WEB_WORKSPACES } from "../shadow-affected-tests.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

// Each Test job runs only when its leg of .github/js-paths-filter.yml matches:
// `web` skips apps/core/**, `core` skips apps/web/** and apps/cmo/**, and
// `packages` skips every app. A test that reads a file in a workspace its own
// leg skips does not run when only that workspace changes, so it belongs in
// scripts/ci/__tests__/, which `Test CI config` runs for any change.
const legOf = (file) =>
  WEB_WORKSPACES.some((dir) => file.startsWith(dir + "/"))
    ? "web"
    : file.startsWith("apps/core/")
      ? "core"
      : file.startsWith("packages/")
        ? "packages"
        : null;
const FORBIDDEN = {
  web: (target) => target.startsWith("apps/core/"),
  core: (target) => legOf(target) === "web" && target.startsWith("apps/"),
  packages: (target) => target.startsWith("apps/"),
};

// Known crossings, kept as debt: each should move to scripts/ci/__tests__/ or
// stop reading across. A new crossing fails; an entry whose reader is gone fails.
export const KNOWN_CROSSINGS = {
  "apps/core/src/lib/image-studio/studio-brand-screenshots.test.ts":
    "writes screenshots into apps/web/docs (a generator, only gated by an env var)",
  "apps/core/src/services/project-seo-projection.test.ts":
    "imports a Web SEO model to check the Core projection against it",
  "packages/database/src/repositories/workspace-creation-chokepoint.test.ts":
    "git-greps apps/ for workspace creation sites, including apps/core",
};

const stripComments = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
const literals = (text) => [...text.matchAll(/(["'`])([^"'`\n]*)\1/g)];
const FILE_CALL =
  /\b(?:path\.)?(?:join|resolve)\(((?:[^()]|\([^()]*\))*)\)|\b(?:readFile\w*|readdir\w*|existsSync|statSync|globSync|importActual(?:<[\s\S]{0,300}?\}>)?|import|require)\(\s*(["'`][^"'`\n]+["'`])|new URL\(\s*(["'`][^"'`\n]+["'`])\s*,\s*import\.meta\.url/g;

/** Repo-relative paths a test file reads or imports outside static imports.
 * shortcut: literal segments only, a path built from a variable is not seen;
 * a base is the test's folder unless the first literal starts with apps/ or packages/. */
export function fileInputs(file, source) {
  const dir = path.posix.dirname(file);
  const found = [];
  for (const m of stripComments(source).matchAll(FILE_CALL)) {
    const args = m[1] ?? m[2] ?? m[3];
    const parts = literals(args).map((l) => l[2]);
    if (!parts.length) continue;
    let base = dir;
    if (/process\.cwd\(\)/.test(args))
      base = file.split("/").slice(0, 2).join("/");
    else if (/^(apps|packages)\//.test(parts[0])) base = ".";
    const target = path.posix.normalize(path.posix.join(base, ...parts));
    if (!target.startsWith("..")) found.push(target);
  }
  if (/["']grep["'][\s\S]{0,400}?["']--["']\s*,\s*["']apps["']/.test(source))
    found.push("apps/ (git grep)");
  return found;
}

export function crossings(file, source) {
  const leg = legOf(file);
  return leg ? fileInputs(file, source).filter(FORBIDDEN[leg]) : [];
}

it("a test reads no file in a workspace its own CI leg skips", () => {
  const files = execFileSync("git", ["ls-files", "-z", "apps", "packages"], {
    cwd: repoRoot,
    encoding: "utf8",
  })
    .split("\0")
    .filter((f) =>
      /(?:\.(?:test|spec)|\/__tests__\/[^/]+)\.[cm]?[jt]sx?$/.test(f),
    )
    .filter((f) => !f.startsWith("apps/web/e2e/"));
  const found = files.filter(
    (f) => crossings(f, readFileSync(path.join(repoRoot, f), "utf8")).length,
  );
  expect(files.length).toBeGreaterThan(0);
  expect(found.sort()).toEqual(Object.keys(KNOWN_CROSSINGS).sort());
});

it("sees a sibling-relative or joined read and ignores an unrelated string", () => {
  const read = (code) => crossings("apps/web/src/lib/a.test.ts", code);
  expect(
    read('readFileSync(new URL("../../../core/src/x.ts", import.meta.url))'),
  ).toEqual(["apps/core/src/x.ts"]);
  expect(
    read('readFileSync(path.join(here, "..", "..", "..", "core", "x.ts"))'),
  ).toEqual(["apps/core/x.ts"]);
  expect(
    read('readFileSync(join(ROOT, "apps/core/src/x.ts"), "utf8")'),
  ).toEqual(["apps/core/src/x.ts"]);
  expect(read('await vi.importActual("../../../core/src/x.ts")')).toEqual([
    "apps/core/src/x.ts",
  ]);
  expect(
    read('const label = "apps/core/src/x.ts"; // join(ROOT, "apps/core/y.ts")'),
  ).toEqual([]);
  expect(read('expect(text).toContain("apps/core/src/x.ts")')).toEqual([]);
  expect(
    crossings("apps/core/src/a.test.ts", 'join(ROOT, "apps/web/x.ts")'),
  ).toEqual(["apps/web/x.ts"]);
  expect(
    crossings(
      "apps/core/src/a.test.ts",
      'join(ROOT, "packages/database/x.ts")',
    ),
  ).toEqual([]);
  expect(
    crossings("packages/utils/src/a.test.ts", 'join(ROOT, "apps/core/x.ts")'),
  ).toEqual(["apps/core/x.ts"]);
});

// ci-config is one brace pattern, so `every` and `some` agree on it.
it("a Core-only change runs Test CI config, which holds the parity test", () => {
  const picomatch = createRequire(import.meta.resolve("vitest"))("picomatch");
  const filter = readFileSync(
    path.join(repoRoot, ".github/js-paths-filter.yml"),
    "utf8",
  ).match(/^ci-config:\n  - "(.*)"$/m);
  expect(filter).not.toBeNull();
  expect(
    picomatch(filter[1], { dot: true })(
      "apps/core/src/lib/image-studio/talking-video.ts",
    ),
  ).toBe(true);
});
