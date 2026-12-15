import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "vitest";

import {
  alwaysRunModules,
  alwaysRuns,
  classify,
  isWebSource,
  parseNameStatus,
  relatedModules,
  runAllReason,
  select,
  webPackageDirs,
} from "../web-affected-tests.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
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

  it("ignores docs and code Web cannot reach", () => {
    for (const file of [
      "apps/web/AGENTS.md",
      "docs/agents/delivery.md",
      "apps/core/src/index.ts",
      "packages/database/src/index.ts",
      "apps/cmo/src/page.tsx",
    ]) {
      assert.equal(kind(modified(file)), "ignore", file);
    }
  });

  it("keeps package tests in the graph but does not require them to select", () => {
    const change = modified("packages/net/src/ssrf-fetch.test.ts");
    assert.equal(kind(change), "select");
    assert.equal(isWebSource(change, dirs), false);
    assert.equal(
      isWebSource(modified("packages/net/src/ssrf-fetch.ts"), dirs),
      true,
    );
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
          modified("apps/web/AGENTS.md"),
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

  it("fails the self-check, after a full run, when a package selects no test", async () => {
    const result = await select(
      fakeInput(
        [modified("apps/web/src/lib/a.ts")],
        { "apps/web/src/lib/a.ts": ["a.test.ts"] },
        {
          probes: [
            ["packages/net", [modified("packages/net/src/ssrf-fetch.ts")]],
          ],
        },
      ),
    );
    assert.equal(result.files, undefined);
    assert.equal(result.level, "error");
    assert.match(result.reason, /packages\/net/);
  });

  it("parses renames from git name-status", () => {
    assert.deepEqual(parseNameStatus("M\ta.ts\nR087\told.ts\tnew.ts\n"), [
      { status: "M", path: "a.ts" },
      { status: "R", from: "old.ts", path: "new.ts" },
    ]);
    assert.equal(
      runAllReason(
        parseNameStatus("R100\tapps/web/src/a.ts\tapps/web/src/b.ts\n"),
        dirs,
      ) !== null,
      true,
    );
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
    ]) {
      assert.equal(alwaysRuns(source), true, source);
    }
    for (const source of [
      'const m = await import("./x");',
      'const m = await import(\n  "@/lib/x"\n);',
      'type M = typeof import("./x");',
      'await vi.importActual<typeof import("./x")>("./x");',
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
