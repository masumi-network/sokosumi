import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "vitest";

// Conventions that used to live only as prose in docs/agents and .cursor/rules.
// Each case names the rule it replaces; docs/agents/audit-2026-12.md lists them.
// CI runs this file in the required Biome job (and Test CLI) with
// EFFECT_BASELINE_BASE_REF set, so convention-baseline.json can only shrink.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const BASELINE_FILE = "scripts/ci/convention-baseline.json";

function tracked(...pathspecs) {
  return execFileSync("git", ["ls-files", "-z", "--", ...pathspecs], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
}

// A tracked file deleted in the working tree reads as null.
function read(file) {
  try {
    return readFileSync(join(ROOT, file), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// JSON with comments and trailing commas, as Biome accepts in its configs.
function parseJsonc(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      const end = text.indexOf('"', i + 1);
      let close = end;
      while (text[close - 1] === "\\") close = text.indexOf('"', close + 1);
      out += text.slice(i, close + 1);
      i = close;
    } else if (char === "/" && text[i + 1] === "/") {
      i = text.indexOf("\n", i) - 1;
      if (i < 0) break;
    } else if (char === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i) + 1;
    } else {
      out += char;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

const readJson = (file) => parseJsonc(read(file));

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

function dependencies(manifest) {
  return DEPENDENCY_FIELDS.flatMap((field) =>
    Object.entries(manifest[field] ?? {}),
  );
}

const WORKSPACE_MANIFESTS = tracked(
  "apps/*/package.json",
  "packages/*/package.json",
).filter((file) => file.split("/").length === 3);
const WORKSPACE_NAMES = new Set(
  WORKSPACE_MANIFESTS.map((file) => readJson(file).name),
);

// semver.org's version grammar: exact versions only, prerelease and build allowed.
const EXACT_VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

function unpinnedDependencies(file, manifest) {
  return dependencies(manifest)
    .filter(([name, spec]) =>
      spec === "workspace:*"
        ? !WORKSPACE_NAMES.has(name)
        : !EXACT_VERSION.test(spec),
    )
    .map(([name, spec]) => `${file} ${name}@${spec}`);
}

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const NOT_SOURCE = /\/(?:generated|dist|node_modules)\//;
const FROM = String.raw`\s*from\s*["'](@sokosumi\/[\w-]+)`;
const DIRECT_REEXPORT = new RegExp(
  String.raw`export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})${FROM}`,
  "g",
);
const NAMED_IMPORT = new RegExp(
  String.raw`import\s+(?:type\s+)?([\w$]+\s*,?\s*)?(?:\{([^}]*)\}|\*\s+as\s+([\w$]+))?${FROM}`,
  "g",
);
const LOCAL_EXPORT =
  /export\s+(?:type\s+)?\{([^}]*)\}(?!\s*from)|export\s+default\s+([\w$]+)\s*;|export\s*=\s*([\w$]+)/g;

// Tracked source files in each workspace, with the package that owns them.
const WORKSPACE_SOURCES = WORKSPACE_MANIFESTS.flatMap((manifest) => {
  const ownName = readJson(manifest).name;
  return tracked(dirname(manifest))
    .filter((file) => SOURCE_FILE.test(file) && !NOT_SOURCE.test(file))
    .map((file) => ({ file, ownName }));
});

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

// `{ a, type b, c as d }` -> local names a, b, d (or source names for exports).
function bindings(list, side) {
  return (list ?? "")
    .split(",")
    .map((part) => part.trim().replace(/^type\s+/, ""))
    .filter(Boolean)
    .map((part) => {
      const [name, alias] = part.split(/\s+as\s+/);
      return side === "local" ? (alias ?? name) : name;
    });
}

function crossPackageReexports(file, text, ownName) {
  const found = [];
  const foreign = new Map();
  for (const match of text.matchAll(DIRECT_REEXPORT)) {
    if (match[1] !== ownName) {
      found.push(`${file}:${lineOf(text, match.index)} re-exports ${match[1]}`);
    }
  }
  for (const match of text.matchAll(NAMED_IMPORT)) {
    const [, defaultName, named, namespace, source] = match;
    if (source === ownName) continue;
    const names = [
      defaultName?.replace(/[\s,]/g, ""),
      namespace,
      ...bindings(named, "local"),
    ].filter(Boolean);
    for (const name of names) foreign.set(name, source);
  }
  for (const match of text.matchAll(LOCAL_EXPORT)) {
    const names = [...bindings(match[1], "source"), match[2], match[3]];
    for (const name of names.filter(Boolean)) {
      if (foreign.has(name)) {
        found.push(
          `${file}:${lineOf(text, match.index)} re-exports ${foreign.get(name)} (${name})`,
        );
      }
    }
  }
  return found;
}

const SUPPRESSION =
  /biome-ignore(?:-all|-start)?\s+(lint(?:\/(?:plugin|style)(?:\/(?:no-double-cast|noEnum))?)?)(?=[\s:])/g;

// Counts suppressions that silence the cast plugin or noEnum, including the
// group-wide forms that silence them along with everything else.
function suppressionCounts(files) {
  const counts = {
    "lint/plugin/no-double-cast": 0,
    "lint/style/noEnum": 0,
  };
  for (const file of files) {
    for (const [, target] of (read(file) ?? "").matchAll(SUPPRESSION)) {
      if (target === "lint" || target.startsWith("lint/plugin")) {
        counts["lint/plugin/no-double-cast"]++;
      }
      if (target === "lint" || target.startsWith("lint/style")) {
        counts["lint/style/noEnum"]++;
      }
    }
  }
  return counts;
}

function baselineAt(ref) {
  try {
    return JSON.parse(
      execFileSync("git", ["show", `${ref}:${BASELINE_FILE}`], {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  } catch {
    return null;
  }
}

describe("repo conventions", () => {
  test("registry dependencies are pinned to an exact version", () => {
    const manifests = tracked("package.json", "*/package.json");
    assert.ok(manifests.length > 10, "no package.json files found");
    assert.deepEqual(
      manifests.flatMap((file) => unpinnedDependencies(file, readJson(file))),
      [],
      'Pin the version pnpm-lock.yaml resolves ("1.2.3", not "^1.2.3") and run `pnpm install`; "workspace:*" is only for workspace packages.',
    );
  });

  test("no package re-exports another @sokosumi package", () => {
    assert.ok(WORKSPACE_SOURCES.length > 1000, "workspace sources not found");
    const counts = {};
    for (const { file, ownName } of WORKSPACE_SOURCES) {
      const text = read(file);
      if (text === null) continue;
      const found = crossPackageReexports(file, text, ownName);
      if (found.length) counts[file] = found;
    }
    const { reexports } = JSON.parse(read(BASELINE_FILE));
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(counts).map(([file, found]) => [file, found.length]),
      ),
      reexports,
      `Import the symbol from the package that owns it at each call site (.cursor/rules/avoid-re-exports.mdc). Found:\n${Object.values(counts).flat().join("\n")}\nWhen you remove one, lower its count in ${BASELINE_FILE}.`,
    );
  });

  test("Web reaches data only through Core", () => {
    const banned =
      /^(?:@sokosumi\/database|@prisma\/.+|prisma|pg|pg-pool|postgres|@neondatabase\/.+|@vercel\/postgres)$/;
    assert.deepEqual(
      dependencies(readJson("apps/web/package.json"))
        .map(([name]) => name)
        .filter((name) => banned.test(name)),
      [],
      "Web uses the generated Core client; add a Core endpoint instead (docs/agents/architecture.md#database-access).",
    );
    // pnpm-workspace.yaml public-hoists @prisma/client and pg, so Web could
    // import them without a manifest entry. apps/web/biome.json bans them.
    const groups = readJson("apps/web/biome.json")
      .overrides.filter((override) => override.includes?.includes("**"))
      .flatMap(
        (override) =>
          override.linter?.rules?.style?.noRestrictedImports?.options
            ?.patterns ?? [],
      )
      .flatMap((pattern) => pattern.group);
    for (const name of [
      "@sokosumi/database",
      "@sokosumi/database/**",
      "**/packages/database/**",
      "@prisma/*",
      "pg",
      "pg-pool",
    ]) {
      assert.ok(
        groups.includes(name),
        `apps/web/biome.json no longer bans ${name}`,
      );
    }
    assert.deepEqual(
      tracked("apps/web").filter((file) => file.includes("/__mocks__/")),
      [],
      "Web colocates vi.mock next to the test; it has no __mocks__ directory.",
    );
  });

  test("Biome is configured once at the root", () => {
    const root = readJson("biome.jsonc");
    assert.ok(
      root.root !== false && root.extends === undefined,
      "biome.jsonc is the root config.",
    );
    assert.equal(root.linter.rules.style?.noEnum, "error");
    const rootManifest = readJson("package.json");
    assert.ok(
      rootManifest.devDependencies?.["@biomejs/biome"],
      "@biomejs/biome is a root devDependency.",
    );
    const excluded = root.files.includes
      .filter((glob) => /^!(?:apps|packages)\/[\w-]+\/\*\*$/.test(glob))
      .map((glob) => glob.slice(1, -3));
    const configs = tracked("*biome.json", "*biome.jsonc").filter(
      (file) => file !== "biome.jsonc",
    );
    const wrong = configs.filter((file) => {
      if (excluded.some((dir) => file.startsWith(dir))) return true;
      const config = readJson(file);
      return (
        config.extends !== "//" ||
        config.root !== false ||
        JSON.stringify(config).includes("noEnum")
      );
    });
    for (const manifest of WORKSPACE_MANIFESTS) {
      const dir = dirname(manifest);
      if (excluded.includes(dir)) continue;
      if (
        !["json", "jsonc"].some((ext) =>
          configs.includes(`${dir}/biome.${ext}`),
        )
      ) {
        wrong.push(`${dir} has no biome.json`);
      }
    }
    for (const manifest of tracked("*package.json")) {
      if (manifest === "package.json") continue;
      const fields = [...DEPENDENCY_FIELDS].filter(
        (field) => readJson(manifest)[field]?.["@biomejs/biome"],
      );
      if (fields.length) wrong.push(`${manifest} depends on @biomejs/biome`);
    }
    if (rootManifest.dependencies?.["@biomejs/biome"]) {
      wrong.push("package.json lists @biomejs/biome outside devDependencies");
    }
    assert.deepEqual(
      wrong,
      [],
      'Every Biome-covered workspace has a biome.json with "root": false and "extends": "//" and no noEnum switch; excluded workspaces have none; @biomejs/biome is a root devDependency only.',
    );
  });

  test("convention baselines only shrink", () => {
    const { reexports, ...baseline } = JSON.parse(read(BASELINE_FILE));
    assert.deepEqual(
      suppressionCounts(WORKSPACE_SOURCES.map(({ file }) => file)),
      baseline,
      `Fix the new \`as unknown as\` or enum instead of suppressing it. When you remove a suppression, lower ${BASELINE_FILE}.`,
    );
    const baseRef = process.env.EFFECT_BASELINE_BASE_REF;
    const previous = baseRef ? baselineAt(baseRef) : null;
    if (!previous) return;
    for (const [rule, count] of Object.entries(previous)) {
      if (rule === "reexports") continue;
      assert.ok(
        baseline[rule] <= count,
        `${BASELINE_FILE}: ${rule} grew from ${count} to ${baseline[rule]} against ${baseRef}. It may only shrink.`,
      );
    }
    for (const [file, count] of Object.entries(reexports)) {
      assert.ok(
        count <= (previous.reexports?.[file] ?? 0),
        `${BASELINE_FILE}: re-exports in ${file} grew to ${count} against ${baseRef}. It may only shrink.`,
      );
    }
  });
});
