import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "vitest";

import {
  isWebCode,
  parseNameStatus,
  relatedModules,
  runAllReason,
  webPackageDirs,
} from "../web-affected-tests.mjs";

const dirs = new Set(["packages/net", "packages/utils"]);
const modified = (file) => ({ status: "M", path: file });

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
      "apps/web/src/test/setup.dom.ts",
      "scripts/ci/web-affected-tests.mjs",
    ]) {
      assert.ok(runAllReason([modified(file)], dirs), file);
    }
  });

  it("runs everything when a Web module is deleted or renamed", () => {
    assert.ok(
      runAllReason([{ status: "D", path: "apps/web/src/lib/a.ts" }], dirs),
    );
    assert.ok(
      runAllReason(
        [
          {
            status: "R",
            from: "packages/net/src/a.ts",
            path: "packages/net/src/b.ts",
          },
        ],
        dirs,
      ),
    );
    assert.equal(
      runAllReason([{ status: "D", path: "apps/core/src/a.ts" }], dirs),
      null,
    );
  });

  it("selects for source changes", () => {
    assert.equal(
      runAllReason([modified("apps/web/src/app/page.tsx")], dirs),
      null,
    );
    assert.equal(isWebCode("apps/web/src/app/page.tsx", dirs), true);
    assert.equal(isWebCode("packages/net/src/ssrf-fetch.ts", dirs), true);
    // Package tests are not imported by Web; Core and docs are out of reach.
    assert.equal(isWebCode("packages/net/src/ssrf-fetch.test.ts", dirs), false);
    assert.equal(isWebCode("packages/database/src/index.ts", dirs), false);
    assert.equal(isWebCode("apps/core/src/index.ts", dirs), false);
    assert.equal(isWebCode("apps/web/AGENTS.md", dirs), false);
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

  it("parses renames from git name-status", () => {
    assert.deepEqual(parseNameStatus("M\ta.ts\nR087\told.ts\tnew.ts\n"), [
      { status: "M", path: "a.ts" },
      { status: "R", from: "old.ts", path: "new.ts" },
    ]);
  });

  it("narrows only pull requests; the merge queue runs everything", () => {
    const ci = readFileSync(
      path.join(import.meta.dirname, "../../../.github/workflows/ci.yml"),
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
      readFileSync(
        path.join(import.meta.dirname, "../../../turbo.json"),
        "utf8",
      ),
    );
    assert.deepEqual(turbo.tasks["web#test:ci"].env, [
      "WEB_TESTS_CHANGED_SINCE",
    ]);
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
