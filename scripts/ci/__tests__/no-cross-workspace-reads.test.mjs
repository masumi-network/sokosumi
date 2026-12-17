import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, it } from "vitest";
import { WEB_WORKSPACES } from "../shadow-affected-tests.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

// Each Test job runs only when its leg of .github/js-paths-filter.yml matches
// the changed file. A test that reads a file its own leg's filter rejects does
// not run when only that file changes, so it belongs in scripts/ci/__tests__/,
// which `Test CI config` runs for any change under apps/** or packages/**.
const filterText = readFileSync(
  path.join(repoRoot, ".github/js-paths-filter.yml"),
  "utf8",
);
function filterPatterns(name) {
  const block = filterText.match(
    new RegExp(`^${name}:(?: &js)?\\n((?:  - .*\\n)+)`, "m"),
  );
  return block[1].split("\n").flatMap((line) => {
    if (line.trim() === "- *js") return filterPatterns("js");
    const pattern = line.match(/^  - "(.*)"$/);
    return pattern ? [pattern[1]] : [];
  });
}
const picomatch = createRequire(import.meta.resolve("vitest"))("picomatch");
const runsFor = (leg, file) =>
  filterPatterns(leg).every((pattern) =>
    picomatch(pattern, { dot: true })(file),
  );
const legOf = (file) =>
  WEB_WORKSPACES.some((dir) => file.startsWith(dir + "/"))
    ? "web"
    : file.startsWith("apps/core/")
      ? "core"
      : file.startsWith("packages/")
        ? "packages"
        : null;

// Known crossings as [reader, target, reason], kept as debt: move the reader to
// scripts/ci/__tests__/ or stop it reading across, then delete its row. Any
// other pair fails, and so does a row nothing matches.
export const KNOWN_CROSSINGS = [
  [
    "apps/core/src/lib/image-studio/studio-brand-screenshots.test.ts",
    "apps/web/docs/images/studio-brand-prompt/",
    "a screenshot generator writing into Web docs, gated by an env var",
  ],
  [
    "apps/core/src/services/project-seo-projection.test.ts",
    "apps/web/src/app/(app)/seo/components/seo-search-period-insight-model.ts",
    "checks the Core projection against the Web SEO model",
  ],
  [
    "apps/core/src/lib/cmo-mcp/skills.test.ts",
    "apps/cli/skills/cuso/SKILL.md",
    "the filters skip Markdown, so an edit to this file runs no Core test",
  ],
  [
    "apps/core/src/routes/v1/apple-client-operations.openapi.test.ts",
    "apps/apple/Packages/CoreAPI/Sources/CoreAPI/openapi.json",
    "the filters skip apps/apple, so an edit to the snapshot runs no Core test",
  ],
  [
    "apps/core/src/routes/v1/first-rule.postgres.test.ts",
    "apps/apple/Packages/CoreAPI/Sources/CoreAPI/openapi.json",
    "the same snapshot, read by a PostgreSQL test",
  ],
  [
    "packages/utils/src/brand-look.test.ts",
    "packages/utils/src/__fixtures__/design-md-sokosumi.md",
    "the packages filter skips Markdown, so an edit to this fixture runs no package test",
  ],
  [
    "packages/database/src/repositories/workspace-creation-chokepoint.test.ts",
    "apps/core/ (git grep over apps/)",
    "greps apps/ for workspace creation sites, including apps/core",
  ],
];

const strip = (source) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\s)\/\/.*$/gm, "$1")
    .replace(/`(?:\\.|[^`\\])*`/g, "``");
const quoted = /(["'])([^"'\n]*)\1/g;
// join/resolve(first, ...), a reader's first argument, an import's specifier.
const CALL =
  /\b(?:path\.)?(?:join|resolve)\(((?:[^()]|\([^()]*\))*)\)|\b(?:readFile\w*|readdir\w*|existsSync|statSync)\(\s*(["'][^"'\n]+["'])|\b(?:importActual(?:<[\s\S]{0,300}?\}>)?|import|require)\(\s*(["']\.[^"'\n]*["'])|new URL\(\s*(["'][^"'\n]+["'])\s*,\s*import\.meta\.url/g;

/** Repo-relative paths a test file reads, from literal segments only. A path
 * computed from a variable is not seen: the guard exists to stop a new
 * literal crossing, and a computed one needs a reviewer anyway.
 * Bases: join/resolve use their first argument (`import.meta.dirname`,
 * `process.cwd()`, a `*ROOT*` name, or a literal starting `apps/`/`packages/`);
 * `readFile*`/`existsSync` use the process cwd (the workspace, as the test
 * scripts run `vitest` there); imports and `new URL(..., import.meta.url)`
 * use the test file's folder. */
export function fileInputs(file, source) {
  const fileDir = path.posix.dirname(file);
  const cwd = file.split("/").slice(0, 2).join("/");
  const found = [];
  for (const m of strip(source).matchAll(CALL)) {
    let base = null;
    let parts;
    if (m[1] !== undefined) {
      parts = [...m[1].matchAll(quoted)].map((q) => q[2]);
      const first = m[1].split(",")[0];
      base = /import\.meta\.dirname|__dirname|dirname\(/.test(first)
        ? fileDir
        : /process\.cwd\(\)/.test(first)
          ? cwd
          : /^\s*(REPO_ROOT|repoRoot|ROOT|root)\s*$/.test(first) ||
              /^\s*["'](apps|packages)\//.test(first)
            ? "."
            : null;
    } else {
      parts = [(m[2] ?? m[3] ?? m[4]).slice(1, -1)];
      base = m[2] ? cwd : fileDir;
    }
    if (base === null || !parts.length) continue;
    const target = path.posix.normalize(path.posix.join(base, ...parts));
    // A folder without a trailing slash is an intermediate path, not an input.
    if (
      !target.startsWith("..") &&
      target !== "./" &&
      /(\.\w+|\/)$/.test(target)
    )
      found.push(target);
  }
  if (
    /["']grep["'][\s\S]{0,400}?["']--["']\s*,\s*["']apps["']/.test(
      strip(source),
    )
  )
    found.push("apps/core/ (git grep over apps/)");
  return found;
}

export function crossings(file, source) {
  const leg = legOf(file);
  return leg
    ? fileInputs(file, source)
        .filter((target) => !runsFor(leg, target))
        .map((target) => `${file} -> ${target}`)
    : [];
}

const known = KNOWN_CROSSINGS.map(
  ([reader, target]) => `${reader} -> ${target}`,
);

const unexpected = (found) => found.filter((pair) => !known.includes(pair));

it("a test reads no file its own CI leg's filter rejects, but the known ones", () => {
  const files = execFileSync("git", ["ls-files", "-z", "apps", "packages"], {
    cwd: repoRoot,
    encoding: "utf8",
  })
    .split("\0")
    .filter((f) =>
      /(?:\.(?:test|spec)|\/__tests__\/[^/]+)\.[cm]?[jt]sx?$/.test(f),
    )
    .filter((f) => !f.startsWith("apps/web/e2e/"));
  const found = files.flatMap((f) =>
    crossings(f, readFileSync(path.join(repoRoot, f), "utf8")),
  );
  expect(files.length).toBeGreaterThan(0);
  expect(unexpected(found)).toEqual([]);
  expect(known.filter((pair) => !found.includes(pair))).toEqual([]);
});

const web = (code) => crossings("apps/web/src/lib/a.test.ts", code);

it("resolves a relative read against the real base", () => {
  // readFile* is cwd-relative: vitest runs in apps/web, so ../core is apps/core.
  expect(web('readFileSync("../core/src/x.ts")')).toEqual([
    "apps/web/src/lib/a.test.ts -> apps/core/src/x.ts",
  ]);
  // new URL and imports are relative to the test file: apps/web/src/lib.
  expect(
    web('new URL("../../../core/src/x.ts", import.meta.url)'),
  ).toHaveLength(1);
  expect(web('new URL("../../../../core/src/x.ts", import.meta.url)')).toEqual(
    [],
  );
  expect(web('await vi.importActual("../../../core/src/x.ts")')).toHaveLength(
    1,
  );
  expect(
    web('join(import.meta.dirname, "..", "..", "..", "core", "x.ts")'),
  ).toHaveLength(1);
  expect(web('join(REPO_ROOT, "apps/core/src/x.ts")')).toHaveLength(1);
});

it("sees the git grep over apps/ that the chokepoint test runs", () => {
  const grep =
    'execFileSync("git", ["grep", "-l", "x", "--", "apps", "packages"])';
  expect(crossings("packages/utils/src/a.test.ts", grep)).toHaveLength(1);
  expect(crossings("apps/core/src/a.test.ts", grep)).toEqual([]);
});

it("ignores strings that are not file inputs", () => {
  expect(web('const label = "apps/core/src/x.ts"')).toEqual([]);
  expect(web('expect(text).toContain("apps/core/src/x.ts")')).toEqual([]);
  expect(web('// readFileSync("../core/x.ts")')).toEqual([]);
  expect(web('const doc = `readFileSync("../core/x.ts")`')).toEqual([]);
  expect(web("join(base, `../../../core/x.ts`)")).toEqual([]);
});

it("blocks only what the leg's real filter rejects", () => {
  const core = (code) => crossings("apps/core/src/a.test.ts", code);
  expect(core('join(REPO_ROOT, "apps/web/x.ts")')).toHaveLength(1);
  expect(core('join(REPO_ROOT, "apps/cmo/x.ts")')).toHaveLength(1);
  // the core filter excludes only apps/web and apps/cmo
  expect(core('join(REPO_ROOT, "apps/cmo-website/x.ts")')).toEqual([]);
  expect(core('join(REPO_ROOT, "apps/cmo-cli/x.ts")')).toEqual([]);
  expect(core('join(REPO_ROOT, "packages/database/x.ts")')).toEqual([]);
  expect(
    crossings("packages/utils/src/a.test.ts", 'join(ROOT, "apps/core/x.ts")'),
  ).toHaveLength(1);
});

it("exempts a known reader and target pair, not the whole reader", () => {
  const reader = KNOWN_CROSSINGS[0][0];
  const allowed = `join(REPO_ROOT, "${KNOWN_CROSSINGS[0][1]}")`;
  expect(unexpected(crossings(reader, allowed))).toEqual([]);
  expect(
    unexpected(
      crossings(reader, `${allowed}; join(REPO_ROOT, "apps/web/other.ts")`),
    ),
  ).toEqual([`${reader} -> apps/web/other.ts`]);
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
