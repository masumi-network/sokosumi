import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "vitest";
import * as shadow from "../shadow-affected-tests.mjs";
import { shadowSelection } from "../web-affected-tests.mjs";

it("keeps isolated apps out of the PostgreSQL graph", () => {
  assert.deepEqual(
    [...inputs.postgres].filter(
      (file) => file.startsWith("apps/") && !file.startsWith("apps/core/"),
    ),
    [],
  );
});

const css = "apps/cmo-website/public/another.css";
const cli = "apps/cli/package.json";
const changes = (...files) => files.map((path) => ({ status: "M", path }));
const inputs = shadow.inputGraph();
const graph = () => ({ ...inputs, postgres: new Set(inputs.postgres) });

it("keeps transitive PostgreSQL inputs, including built email and dynamic imports", () => {
  const inputs = graph();
  for (const file of [
    "apps/core/src/lib/image-studio/video-review.ts",
    "apps/core/src/lib/soko-bot/answer-claims.ts",
    "packages/email/src/renderers/billing.tsx",
  ]) {
    assert.ok(
      inputs.postgres.has(file) ||
        (inputs.postgres.has("packages/email") &&
          file.startsWith("packages/email/")),
      file,
    );
    const result = shadowSelection({ ...inputs, changes: changes(file) });
    assert.equal(result.reason, undefined, file);
    assert.ok(!result.skip.includes("core-postgres"), file);
  }
  // Any new edge into a previously isolated app must revoke the skip.
  assert.ok(
    shadowSelection({ ...inputs, changes: changes(css) }).skip.includes(
      "core-postgres",
    ),
  );
  const isolated = "apps/core/src/lib/isolated.test.ts";
  assert.ok(
    shadowSelection({ ...inputs, changes: changes(isolated) }).skip.includes(
      "core-postgres",
    ),
  );
  inputs.postgres.add(isolated);
  assert.ok(
    !shadowSelection({ ...inputs, changes: changes(isolated) }).skip.includes(
      "core-postgres",
    ),
  );
  inputs.postgres.add(css);
  assert.ok(
    !shadowSelection({ ...inputs, changes: changes(css) }).skip.includes(
      "core-postgres",
    ),
  );
});

it("classifies new app source and includes every workspace in Test Web", () => {
  const inputs = graph();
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
  const inputs = graph();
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
    ...graph(),
    changes: changes(cli),
    readManifest: (side) => ({ version: side }),
  };
  assert.deepEqual(shadowSelection({ ...input, dirs: undefined }).skip, []);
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
  const input = { ...graph(), changes: changes(css) };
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
