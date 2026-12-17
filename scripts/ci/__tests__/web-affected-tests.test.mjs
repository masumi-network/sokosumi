import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "vitest";

import {
  alwaysRunModules,
  alwaysRuns,
  changedSince,
  classify,
  MAX_SOURCE_CHECKS,
  parseNameStatus,
  relatedModules,
  runAllReason,
  select,
  shadowSelection,
  webPackageDirs,
} from "../web-affected-tests.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
// The matcher dorny/paths-filter uses, with its options.
const picomatch = createRequire(import.meta.resolve("vitest"))("picomatch");

/** Whether `.github/js-paths-filter.yml`'s `name` filter matches `file`, the
 * way dorny/paths-filter evaluates it with `predicate-quantifier: every`. */
function filterMatches(name, file) {
  const text = readFileSync(
    path.join(repoRoot, ".github/js-paths-filter.yml"),
    "utf8",
  );
  const block = text.match(new RegExp(`^${name}:\\n((?:  - .*\\n)+)`, "m"));
  assert.ok(block, `filter ${name}`);
  const patterns = [...block[1].matchAll(/^  - "(.*)"$/gm)].map((m) => m[1]);
  assert.ok(!block[1].includes("*js"), `${name} must list its own patterns`);
  return patterns.every((pattern) => picomatch(pattern, { dot: true })(file));
}
const dirs = new Set(["packages/net", "packages/utils"]);
const modified = (file) => ({ status: "M", path: file });
const kind = (change) => classify(change, dirs).kind;

/** A `select` input whose graph answers from `graph` (file -> tests). */
function fakeInput(changes, graph, overrides = {}) {
  const input = {
    changes,
    dirs,
    alwaysRun: [path.join(repoRoot, "apps/web/src/scanner.ts")],
    probes: [],
    async query(related) {
      const tests = new Set();
      for (const file of related)
        for (const test of graph[path.relative(repoRoot, file)] ?? [])
          tests.add(test);
      return tests;
    },
  };
  // Descriptors, not spread: a getter override must throw when `select` reads it.
  return Object.defineProperties(
    input,
    Object.getOwnPropertyDescriptors(overrides),
  );
}

describe("Web affected-test selection", () => {
  it("runs everything for config, lockfile and setup changes", () => {
    for (const file of [
      "package.json",
      "apps/web/package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.base.json",
      "apps/web/tsconfig.json",
      "apps/web/vitest.config.mts",
      "vitest.config.ts",
      "turbo.json",
      ".github/workflows/ci.yml",
      "patches/vitest@5.1.2.patch",
      "apps/web/src/test/setup.ts",
      "apps/web/src/test/setup.dom.ts",
      // Imported by setup.ts, so loaded before every test.
      "packages/utils/src/test-console.ts",
      "scripts/ci/web-affected-tests.mjs",
    ]) {
      assert.equal(kind(modified(file)), "all", file);
    }
  });

  it("runs everything for Web files the import graph does not track", () => {
    for (const file of [
      "apps/web/next.config.ts",
      "apps/web/sentry.server.config.ts",
      "apps/web/sentry.edge.config.ts",
      "apps/web/vercel.json",
      "apps/web/public/logo.svg",
      "apps/web/postcss.config.mjs",
      // Nested @import is invisible to the graph.
      "apps/web/src/app/globals.css",
      "apps/web/src/components/chart.module.css",
      "apps/web/scripts/vercel-build.mjs",
      "apps/web/biome.json",
      "packages/utils/src/theme.css",
    ]) {
      assert.equal(kind(modified(file)), "all", file);
    }
  });

  it("selects translations through the graph: tests import messages", () => {
    assert.equal(kind(modified("apps/web/messages/en.json")), "select");
    assert.equal(kind(modified("apps/web/src/lib/data.json")), "select");
  });

  it("runs everything for a deleted, renamed or copied module in Web's reach", () => {
    for (const change of [
      { status: "D", path: "apps/web/src/lib/a.ts" },
      { status: "D", path: "apps/web/public/logo.svg" },
      {
        status: "R",
        from: "packages/net/src/a.ts",
        path: "packages/net/src/b.ts",
      },
      // Moved out of Web: the importers are left behind.
      {
        status: "R",
        from: "apps/web/src/lib/a.ts",
        path: "apps/core/src/a.ts",
      },
      {
        status: "C",
        from: "apps/web/src/lib/a.ts",
        path: "apps/web/src/lib/b.ts",
      },
      { status: "T", path: "apps/web/src/lib/a.ts" },
    ]) {
      assert.equal(kind(change), "all", JSON.stringify(change));
    }
    assert.equal(kind({ status: "D", path: "apps/core/src/a.ts" }), "ignore");
  });

  it("runs everything for Markdown anywhere in Web's reach", () => {
    // agent.test.ts reads this file from disk.
    const input = modified(
      "apps/web/agents/image-studio/agent/instructions.md",
    );
    assert.equal(kind(input), "all");
    assert.equal(kind(modified("apps/web/AGENTS.md")), "all");
    assert.equal(kind(modified("packages/net/README.md")), "all");
    assert.ok(
      readFileSync(
        path.join(repoRoot, "apps/web/agents/image-studio/agent/agent.test.ts"),
        "utf8",
      ).includes("./instructions.md"),
      "the probe file is still a test input",
    );
  });

  it("starts Test Web for every tracked file in Web's reach", () => {
    const reach = ["apps/web", ...webPackageDirs()];
    const tracked = execFileSync(
      "git",
      ["-C", repoRoot, "ls-files", "-z", ...reach],
      {
        encoding: "utf8",
      },
    )
      .split("\0")
      .filter(Boolean);
    const missed = tracked.filter((file) => !filterMatches("web", file));
    assert.deepEqual(missed, []);
    for (const file of [
      "apps/web/src/ü b.ts",
      'apps/web/agents/a "quoted".md',
      "packages/net/src/ä.ts",
    ])
      assert.equal(filterMatches("web", file), true, file);
    for (const file of [
      "README.md",
      "docs/agents/delivery.md",
      ".agents/skills/x/SKILL.md",
      "apps/cmo/AGENTS.md",
      "apps/core/src/a.ts",
    ])
      assert.equal(filterMatches("web", file), false, file);
  });

  it("ignores docs and code Web cannot reach", () => {
    for (const file of [
      "docs/agents/delivery.md",
      "apps/core/src/index.ts",
      "packages/database/src/index.ts",
      "apps/cmo/src/page.tsx",
    ]) {
      assert.equal(kind(modified(file)), "ignore", file);
    }
  });

  it("runs everything when a package test selects nothing", async () => {
    const change = modified("packages/net/src/ssrf-fetch.test.ts");
    const result = await select(fakeInput([change], {}));
    assert.match(result.reason, /selected no test/);
  });

  it("maps a package change to the built dist Web imports", () => {
    const root = mkdtempSync(path.join(tmpdir(), "web-affected-"));
    mkdirSync(path.join(root, "packages/net/dist/nested"), { recursive: true });
    writeFileSync(path.join(root, "packages/net/dist/index.js"), "");
    writeFileSync(path.join(root, "packages/net/dist/nested/a.js"), "");
    writeFileSync(path.join(root, "packages/net/dist/index.d.ts"), "");
    const modules = relatedModules(
      [modified("packages/net/src/ssrf-fetch.ts")],
      dirs,
      root,
    ).sort();
    assert.deepEqual(modules, [
      path.join(root, "packages/net/dist/index.js"),
      path.join(root, "packages/net/dist/nested/a.js"),
      path.join(root, "packages/net/src/ssrf-fetch.ts"),
    ]);
  });

  it("keeps a source change's tests in a mixed diff", async () => {
    const graph = {
      "apps/web/src/lib/a.ts": ["a.test.ts"],
      "apps/web/messages/en.json": ["messages.test.ts"],
      "apps/web/src/scanner.ts": ["scanner.test.ts"],
    };
    const result = await select(
      fakeInput(
        [
          modified("apps/web/src/lib/a.ts"),
          modified("docs/agents/delivery.md"),
          modified("apps/core/src/index.ts"),
          modified("apps/web/messages/en.json"),
        ],
        graph,
      ),
    );
    assert.deepEqual(result.files, [
      "a.test.ts",
      "messages.test.ts",
      "scanner.test.ts",
    ]);
    // One untracked file in the same diff runs everything.
    const withConfig = await select(
      fakeInput(
        [
          modified("apps/web/src/lib/a.ts"),
          modified("apps/web/next.config.ts"),
        ],
        graph,
      ),
    );
    assert.equal(withConfig.files, undefined);
    assert.match(withConfig.reason, /next\.config\.ts/);
  });

  it("runs everything when changed Web code selects no test", async () => {
    const result = await select(
      fakeInput([modified("apps/web/src/lib/orphan.ts")], {}),
    );
    assert.equal(result.files, undefined);
    assert.equal(result.level, "warning");
  });

  it("runs everything when one source file selects no test beside one that does", async () => {
    const graph = { "apps/web/src/lib/a.ts": ["a.test.ts"] };
    const result = await select(
      fakeInput(
        [
          modified("apps/web/src/lib/a.ts"),
          modified("apps/web/src/lib/orphan.ts"),
        ],
        graph,
      ),
    );
    assert.equal(result.files, undefined);
    assert.match(result.reason, /orphan\.ts selected no test/);
  });

  it("closes Vitest when a changed test is missing from the graph", async () => {
    let closes = 0;
    const result = await select(
      fakeInput(
        [modified("apps/web/src/missing.test.ts")],
        { "apps/web/src/a.ts": ["a.test.ts"] },
        {
          probes: [["web", [modified("apps/web/src/a.ts")]]],
          close() {
            closes++;
          },
        },
      ),
    );
    assert.equal(result.files, undefined);
    assert.match(result.reason, /missing.test.ts selected no test/);
    assert.equal(closes, 1);
  });

  it("closes Vitest after probing when past the per-file check limit", async () => {
    const many = Array.from({ length: MAX_SOURCE_CHECKS + 1 }, (_, index) =>
      modified(`apps/web/src/lib/f${index}.ts`),
    );
    let closes = 0;
    const result = await select(
      fakeInput(
        many,
        { "apps/web/src/a.ts": ["a.test.ts"] },
        {
          probes: [["web", [modified("apps/web/src/a.ts")]]],
          close() {
            closes++;
          },
        },
      ),
    );
    assert.equal(closes, 1);
    assert.equal(result.files, undefined);
    assert.match(result.reason, /more than/);
  });

  it("runs everything when closing Vitest fails", async () => {
    let closes = 0;
    const graph = { "apps/web/src/lib/a.ts": ["a.test.ts"] };
    const result = await select(
      fakeInput([modified("apps/web/src/lib/a.ts")], graph, {
        close: async () => {
          closes++;
          throw new Error("close failed");
        },
      }),
    );
    assert.equal(result.files, undefined);
    assert.equal(result.level, "warning");
    assert.match(result.reason, /close failed/);
    assert.equal(closes, 1);
  });

  it("runs everything, with a warning, when selecting throws", async () => {
    for (const overrides of [
      {
        query: async () => {
          throw new Error("graph walk failed");
        },
      },
      {
        get changes() {
          throw new Error("git diff failed");
        },
      },
    ]) {
      const result = await select(
        fakeInput([modified("apps/web/src/lib/a.ts")], {}, overrides),
      );
      assert.equal(result.files, undefined);
      assert.equal(result.level, "warning");
      assert.match(result.reason, /selection failed: .*failed/);
    }
  });

  it.each([false, true])(
    "fails an empty package probe even if cleanup fails (close error %s)",
    async (failClose) => {
      const result = await select(
        fakeInput(
          [modified("apps/web/src/lib/a.ts")],
          { "apps/web/src/lib/a.ts": ["a.test.ts"] },
          {
            close() {
              if (failClose) throw new Error("close failed");
            },
            probes: [
              ["packages/net", [modified("packages/net/src/ssrf-fetch.ts")]],
            ],
          },
        ),
      );
      assert.equal(result.files, undefined);
      assert.equal(result.level, "error");
      assert.match(result.reason, /packages\/net/);
    },
  );

  it("reads quoted, uncommitted and untracked paths from git", () => {
    const repo = mkdtempSync(path.join(tmpdir(), "web-affected-git-"));
    const git = (...args) =>
      execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "test");
    mkdirSync(path.join(repo, "apps/web/src"), { recursive: true });
    writeFileSync(path.join(repo, "apps/web/src/a.ts"), "1");
    writeFileSync(path.join(repo, "apps/web/src/old.ts"), "1\n2\n3\n");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD").trim();
    // Without -z git prints this one quoted: "apps/web/src/\303\274 b.ts".
    writeFileSync(path.join(repo, "apps/web/src/ü b.ts"), "1");
    git("mv", "apps/web/src/old.ts", "apps/web/src/new name.ts");
    git("add", ".");
    git("commit", "-qm", "change");
    writeFileSync(path.join(repo, "apps/web/src/a.ts"), "uncommitted");
    writeFileSync(path.join(repo, "apps/web/src/untracked.test.ts"), "1");
    // Byte order, so `ü` sorts after ASCII names.
    const changes = changedSince(base, repo).sort((a, b) =>
      a.path < b.path ? -1 : 1,
    );
    assert.deepEqual(changes, [
      { status: "M", path: "apps/web/src/a.ts" },
      {
        status: "R",
        from: "apps/web/src/old.ts",
        path: "apps/web/src/new name.ts",
      },
      { status: "?", path: "apps/web/src/untracked.test.ts" },
      { status: "A", path: "apps/web/src/ü b.ts" },
    ]);
    assert.equal(kind(changes[2]), "all");
    assert.equal(kind(changes[3]), "select");
    assert.match(runAllReason(changes, dirs), /old\.ts was R/);
  });

  it("parses renames from git name-status", () => {
    assert.deepEqual(parseNameStatus("M\0a.ts\0R087\0old.ts\0new.ts\0"), [
      { status: "M", path: "a.ts" },
      { status: "R", from: "old.ts", path: "new.ts" },
    ]);
    assert.equal(
      runAllReason(
        parseNameStatus("R100\0apps/web/src/a.ts\0apps/web/src/b.ts\0"),
        dirs,
      ) !== null,
      true,
    );
  });

  it.each([
    "import /* @vite-ignore */ (route)",
    "// import(route)",
    "require // comment\n(name)",
    'obj["import"](name)',
    'obj["import" /* loader */](name)',
    'vi["importActual"](name)',
    'vi["mock"](name, factory)',
    'require["resolve"](name)',
    'import.meta["resolve"](name)',
  ])("always runs ambiguous load %s", (source) => {
    assert.equal(alwaysRuns(source), true);
  });

  it("treats disk reads and computed imports as always-run, in every import form", () => {
    for (const source of [
      'import { readFileSync } from "node:fs";',
      'import fs from "fs/promises";',
      'const { readFile } = await import("node:fs/promises");',
      'const fs = await import(\n  "node:fs"\n);',
      'const { readdirSync } = require("fs");',
      'import { createRequire } from "node:module";',
      'import { execFileSync } from "node:child_process";',
      "const files = import.meta.glob('./*.ts');",
      "const page = await import(route);",
      "const page = await import(`./${name}`);",
      "await vi.importActual(modulePath);",
      // Forms the first pattern missed.
      "await import (route);",
      "const m = await import\n(route);",
      'await vi.importActual<typeof import("./x")>(modulePath);',
      "vi.doMock(modulePath);",
      "vi.mock(modulePath, () => ({}));",
      "const real = jest.requireActual(name);",
      "require.resolve(name);",
      "import.meta.resolve(name);",
      "readFileSync(new URL(name, import.meta.url));",
    ]) {
      assert.equal(alwaysRuns(source), true, source);
    }
    for (const source of [
      'const m = await import("./x");',
      'const m = await import(\n  "@/lib/x"\n);',
      'type M = typeof import("./x");',
      'await vi.importActual<typeof import("./x")>("./x");',
      "// Tests that mock the client never load the real one.",
      'vi.mock("./x", () => ({}));',
      'vi.mock(\n  "@/lib/x",\n  async () => ({}),\n);',
      'readFileSync(new URL("./instructions.md", import.meta.url));',
      "const url = new URL(request.url);",
      "fn.mockReturnValue(value);",
    ]) {
      assert.equal(alwaysRuns(source), false, source);
    }
  });

  it("puts every Web test that reads the disk in the always-run set", () => {
    // A test calling a disk API must be found by `alwaysRuns`, or the graph
    // skips it when only the files it reads change.
    const diskCall =
      /\b(?:readFileSync|readFile|readdirSync|readdir|existsSync|statSync|globSync|opendir|createReadStream|execSync|execFileSync|spawnSync)\(/;
    const always = new Set(alwaysRunModules());
    const missing = [];
    for (const top of ["src", "agents", "e2e"]) {
      const root = path.join(repoRoot, "apps/web", top);
      for (const entry of readdirSync(root, {
        recursive: true,
        withFileTypes: true,
      })) {
        if (!entry.isFile() || !/\.test\.tsx?$/.test(entry.name)) continue;
        const file = path.join(entry.parentPath, entry.name);
        if (diskCall.test(readFileSync(file, "utf8")) && !always.has(file))
          missing.push(path.relative(repoRoot, file));
      }
    }
    assert.deepEqual(missing, []);
    for (const known of [
      "apps/web/src/proxy.test.ts",
      "apps/web/src/app/(app)/components/__tests__/chat-list-chrome-cache.test.ts",
      "apps/web/src/lib/clients/core.notifications.browser.client.test.ts",
    ]) {
      assert.ok(always.has(path.join(repoRoot, known)), known);
    }
  });

  it("narrows only pull requests; the merge queue runs everything", () => {
    const ci = readFileSync(
      path.join(repoRoot, ".github/workflows/ci.yml"),
      "utf8",
    );
    assert.match(
      ci,
      / {6}- name: Select affected Web tests\n {8}if: github\.event_name == 'pull_request'\n {8}run: echo "WEB_TESTS_CHANGED_SINCE=\$\(git rev-parse HEAD\^1\)" >> "\$GITHUB_ENV"\n/,
    );
    assert.match(
      ci,
      / {6}DATABASE_STEPS: \$\{\{ github\.event_name != 'pull_request' \|\| needs\.changes\.outputs\.packages-database != 'false' \}\}\n/,
    );
    // A partial run must never replay from the cache as a full one.
    const turbo = JSON.parse(
      readFileSync(path.join(repoRoot, "turbo.json"), "utf8"),
    );
    assert.deepEqual(turbo.tasks["web#test:ci"].env, [
      "WEB_TESTS_CHANGED_SINCE",
    ]);
  });

  it("runs the Packages database steps for every input they read", () => {
    const filter = readFileSync(
      path.join(repoRoot, ".github/js-paths-filter.yml"),
      "utf8",
    );
    const line = filter.match(/^packages-database:\n {2}- "\{([^}]+)\}"$/m);
    assert.ok(line, "packages-database filter");
    const patterns = line[1].split(",");
    for (const input of [
      "packages/database/**",
      "packages/utils/**",
      "scripts/agent-db/**",
      // seed-auth-fixtures.postgres.test.mjs imports it.
      "apps/core/src/lib/db/crossing-keys.ts",
    ]) {
      assert.ok(patterns.includes(input), input);
    }
  });

  it("follows Web's workspace dependencies transitively", () => {
    const found = webPackageDirs();
    // masumi reaches net, soko-bot reaches utils.
    for (const dir of [
      "packages/core-client",
      "packages/masumi",
      "packages/net",
      "packages/utils",
    ]) {
      assert.ok(found.has(dir), dir);
    }
    assert.equal(found.has("packages/database"), false);
  });
});

describe("affected job shadow", () => {
  const css = "apps/cmo-website/public/waitlist-flow.css";
  const video = "apps/core/src/lib/image-studio/video-review.ts";
  const billing = "packages/email/src/renderers/billing.tsx";
  const plan = (...files) =>
    shadowSelection({ changes: files.map(modified), dirs }).skip;

  it("keeps every consumer across mixed changes, including email dist", () => {
    assert.deepEqual(plan(css), ["core", "core-postgres", "packages"]);
    assert.deepEqual(plan(video), ["web", "core-postgres", "packages"]);
    assert.deepEqual(plan(billing), ["web", "core-postgres"]);
    assert.deepEqual(plan(css, billing, video), ["core-postgres"]);
    assert.deepEqual(
      shadowSelection({
        changes: [modified(billing)],
        dirs: new Set(["packages/email"]),
      }).skip,
      ["core-postgres"],
    );
  });

  it("requires a real version-only CLI manifest diff", () => {
    const changes = [modified("apps/cli/package.json")];
    const release = (head) =>
      shadowSelection({
        changes,
        dirs,
        readManifest: (side) => (side === "base" ? { version: "1" } : head),
      }).skip;
    assert.ok(release({ version: "2" }).includes("packages"));
    assert.deepEqual(release({ version: "2", scripts: {} }), []);
    assert.deepEqual(shadowSelection({ changes, dirs }).skip, []);
  });

  it("vetoes narrowing for contracts, file reads, shared config and generated output", () => {
    for (const file of [
      "apps/core/agent-surface/operations.json",
      "apps/web/src/app/globals.css",
      "apps/web/agents/image-studio/agent/instructions.md",
      "packages/email/dist/locales/en.json",
      "packages/core-client/src/generated/sdk.gen.ts",
      "apps/core/src/lib/db/crossing-keys.ts",
      "pnpm-lock.yaml",
      "turbo.json",
      "tsconfig.base.json",
      ".github/workflows/ci.yml",
    ]) {
      assert.ok(filterMatches("shadow-full", file), file);
      assert.deepEqual(plan(css, file), [], file);
    }
    assert.equal(filterMatches("shadow-full", css), false);
    assert.deepEqual(
      plan(
        video,
        "apps/core/src/services/competitors-overview.postgres.test.ts",
      ),
      [],
    );
    assert.deepEqual(plan(css, "unknown"), []);
    assert.deepEqual(plan(), []);
  });

  it("fails closed on an unreadable graph and non-modifications", () => {
    assert.deepEqual(
      shadowSelection({
        changes: [modified(css)],
        get dirs() {
          throw new Error("broken graph");
        },
      }).skip,
      [],
    );
    for (const status of ["A", "D", "R", "?", "T"]) {
      assert.deepEqual(
        shadowSelection({ changes: [{ status, path: css }], dirs }).skip,
        [],
      );
    }
  });

  it("only reports on PRs and never exports a gate", () => {
    const workflow = readFileSync(
      path.join(repoRoot, ".github/workflows/ci.yml"),
      "utf8",
    );
    assert.match(
      workflow,
      /Report affected tests \(shadow only\)\n +if: github.event_name == 'pull_request'\n +continue-on-error: true\n +run: >-\n +node scripts\/ci\/shadow-affected-tests.mjs --ci/,
    );
    assert.doesNotMatch(workflow, /^ +(?:if:|[\w-]+: .*outputs\.).*shadow/m);
  });
});
