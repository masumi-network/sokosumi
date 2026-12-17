import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { it } from "vitest";
import * as shadow from "../shadow-affected-tests.mjs";
import { shadowSelection, WEB_DISK_INPUTS } from "../web-affected-tests.mjs";

const css = "apps/cmo-website/public/another.css";
const cli = "apps/cli/package.json";
const changes = (...files) => files.map((path) => ({ status: "M", path }));
const inputs = shadow.inputGraph();

it.each([
  "apps/core/src/lib/isolated.ts",
  "apps/core/src/lib/isolated.test.ts",
  "apps/core/src/lib/queries.base.json",
  "apps/core/src/lib/queries.http.json",
  "apps/core/src/lib/__fixtures__/data.ts",
  "apps/core/src/globalSetup.ts",
  "packages/email/src/renderers/billing.tsx",
  "packages/database/src/sql.ts",
  "apps/cmo/src/lib/data.json",
  "apps/web/src/features/fixtures/sample.ts",
  "apps/cmo/src/read.sql",
])("keeps both Core jobs for %s even alongside isolated CSS", (file) => {
  const result = shadowSelection({ ...inputs, changes: changes(css, file) });
  assert.ok(!result.skip.includes("core"));
  assert.ok(!result.skip.includes("core-postgres"));
});

it("retains Web for cross-workspace files even without a manifest edge", () => {
  const dirs = new Set(["apps/web"]);
  for (const file of [
    "apps/core/src/lib/image-studio/talking-video.ts",
    "packages/soko-bot/src/tool-contracts.ts",
  ]) {
    const result = shadowSelection({ ...inputs, dirs, changes: changes(file) });
    assert.ok(!result.skip.includes("web"), file);
  }
});

it("lists cross-workspace paths used by Test Web disk readers", () => {
  const files = execFileSync(
    "git",
    ["ls-files", "-z", ...shadow.WEB_WORKSPACES],
    { encoding: "utf8" },
  ).split("\0");
  const found = new Set();
  for (const file of files) {
    if (!/(?:\.(?:test|spec)|\/__tests__\/[^/]+)\.[cm]?[jt]sx?$/.test(file))
      continue;
    const source = readFileSync(file, "utf8");
    if (!/readFile|REPO_ROOT|node:fs/.test(source)) continue;
    const workspace = file.split("/").slice(0, 2).join("/");
    // shortcut: scan literal paths and joined segments, review computed paths manually.
    const joined = source.replace(/["']\s*,\s*["']/g, "/");
    for (const [, prefix, target] of joined.matchAll(
      /["'`]((?:\.\.\/)*)((?:apps|packages)\/[\w-]+\/[^"'`\n]+|(?:core|web|cmo|cli|cmo-cli|cmo-website)\/[^"'`\n]+)["'`]/g,
    )) {
      const input = /^(apps|packages)\//.test(target)
        ? target
        : prefix && "apps/" + target;
      if (input && !input.startsWith(workspace + "/")) found.add(input);
    }
  }
  assert.deepEqual(found, WEB_DISK_INPUTS);
});

it("classifies new app source and includes every workspace in Test Web", () => {
  for (const dir of [
    "apps/web",
    "apps/cmo",
    "apps/cmo-website",
    "apps/cmo-cli",
    "packages/mcp-ui",
  ]) {
    assert.ok(inputs.dirs.has(dir), dir);
    const result = shadowSelection({
      ...inputs,
      changes: [{ status: "A", path: dir + "/src/new.ts" }],
    });
    assert.equal(result.reason, undefined, dir);
    assert.ok(!result.skip.includes("web"), dir);
  }
});

it("vetoes shared inputs in mixed replay diffs", () => {
  for (const file of [
    "scripts/ci/x.sh",
    "packages/database/network-migrations/a.sql",
    "packages/database/prisma.config.ts",
    "packages/database/scripts/x.ts",
    "packages/database/schemas/x.ts",
    "package.json",
    ".npmrc",
    ".nvmrc",
    "patches/x",
    "apps/core/src/test/x.ts",
    "apps/web/src/test/y.ts",
    "packages/utils/src/test-console.ts",
    "apps/core/src/config/network-layout.ts",
    "apps/web/.env.example",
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
    assert.ok(inputs.full(file), file);
    assert.deepEqual(
      shadowSelection({ ...inputs, changes: changes(css, file) }).skip,
      [],
      file,
    );
  }
  for (const file of ["unknown", "apps/core/src/services/x.postgres.test.ts"])
    assert.deepEqual(
      shadowSelection({ ...inputs, changes: changes(css, file) }).skip,
      [],
    );
  for (const status of ["D", "R", "?", "T"])
    assert.deepEqual(
      shadowSelection({ ...inputs, changes: [{ status, path: css }] }).skip,
      [],
    );
});

it("requires a readable graph and only a version change for CLI releases", () => {
  const input = {
    ...inputs,
    changes: changes(cli),
    readManifest: (side) => ({ version: side }),
  };
  assert.deepEqual(shadowSelection({ ...input, dirs: undefined }).skip, []);
  assert.deepEqual(
    shadowSelection({ ...input, core: new Set(["packages/email"]) }).skip,
    [],
  );
  assert.deepEqual(
    shadowSelection({
      ...input,
      readManifest: (side) => ({ version: side, scripts: side }),
    }).skip,
    [],
  );
  assert.deepEqual(shadow.report(input).additional, ["packages"]);
});

it("reports scheduled skips without a summary path and fails closed on crashes", () => {
  const input = { ...inputs, changes: changes(css) };
  const result = shadow.report(input, ["false", "", "false", "true"]);
  assert.deepEqual(result.additional, ["core", "core-postgres", "packages"]);
  assert.deepEqual(
    shadow.report({
      get changes() {
        throw new Error("broken");
      },
    }).skip,
    [],
  );
  assert.doesNotThrow(() => shadow.writeReport(result, undefined));
  assert.deepEqual(shadow.report(input).additional, [
    "core",
    "core-postgres",
    "packages",
  ]);
});

it("only reports on PRs and never exports a gate", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.match(
    workflow,
    /Report affected tests \(shadow only\)\n +if: github.event_name == 'pull_request'\n +continue-on-error: true\n +run: >-\n +node scripts\/ci\/shadow-affected-tests.mjs --ci/,
  );
  assert.doesNotMatch(workflow, /^ +(?:if:|[\w-]+: .*outputs\.).*shadow/m);
});
