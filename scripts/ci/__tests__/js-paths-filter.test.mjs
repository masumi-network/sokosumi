import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "vitest";

import { E2E_INPUTS } from "../select-changed-journeys.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
// The matcher dorny/paths-filter uses, with its options.
const picomatch = createRequire(import.meta.resolve("vitest"))("picomatch");

/** Each filter's patterns, with `*js` aliases expanded. */
function readFilters() {
  const text = readFileSync(
    path.join(repoRoot, ".github/js-paths-filter.yml"),
    "utf8",
  );
  const filters = {};
  const anchors = {};
  for (const block of text.matchAll(
    /^([a-z0-9-]+):(?: &([a-z0-9-]+))?\n((?: {2}- .*\n)+)/gm,
  )) {
    const patterns = [...block[3].matchAll(/^ {2}- (.*)$/gm)].flatMap(
      ([, item]) =>
        item.startsWith("*") ? anchors[item.slice(1)] : [JSON.parse(item)],
    );
    filters[block[1]] = patterns;
    if (block[2]) anchors[block[2]] = patterns;
  }
  return filters;
}

/** Whether `file` passes the filter under `predicate-quantifier: every`. */
const matches = (patterns, file) =>
  patterns.every((pattern) => picomatch(pattern, { dot: true })(file));

// One path each filter must match. A filter that matches nothing skips its
// job silently: `{apps/core/src/lib/cmo-mcp/**}` did, because picomatch reads
// a brace list with one item as literal text.
const SAMPLES = {
  js: "apps/web/src/app/page.tsx",
  biome: "docs/agents/goals.md",
  cli: "apps/cli/src/index.ts",
  web: "apps/web/src/app/page.tsx",
  core: "apps/core/src/app.ts",
  packages: "packages/utils/src/index.ts",
  "packages-database": "packages/database/prisma/schema.prisma",
  "cmo-plugin": "apps/core/src/lib/cmo-mcp/tools.ts",
  e2e: "apps/web/e2e/smoke.spec.ts",
  "page-chrome": "apps/web/src/components/page-header.tsx",
  "local-env": "scripts/local-env/bootstrap.mjs",
  "agent-db": "scripts/agent-db/provision.mjs",
  "design-md": "apps/web/DESIGN.md",
  workflows: ".github/workflows/web-e2e.yml",
  "ci-config": "scripts/ci/web-affected-tests.mjs",
};

describe("CI path filters", () => {
  const filters = readFilters();

  it("has a sample path for every filter", () => {
    assert.deepEqual(Object.keys(filters).sort(), Object.keys(SAMPLES).sort());
  });

  it("matches each filter's sample path", () => {
    for (const [name, file] of Object.entries(SAMPLES)) {
      assert.ok(matches(filters[name], file), `${name} must match ${file}`);
    }
  });

  it("writes no single-item brace list", () => {
    for (const [name, patterns] of Object.entries(filters)) {
      for (const pattern of patterns) {
        assert.doesNotMatch(pattern, /^!?\{[^,]*\}$/, `${name}: ${pattern}`);
      }
    }
  });

  it("starts Web journeys (changed) for every input the selection reads", () => {
    for (const input of E2E_INPUTS) {
      const file = input.includes(".") ? input : `${input}/global-setup.ts`;
      assert.ok(matches(filters.e2e, file), file);
    }
  });

  it("narrows Web journeys only when page-chrome is explicitly false", () => {
    const workflow = readFileSync(
      path.join(repoRoot, ".github/workflows/ci.yml"),
      "utf8",
    );
    const reads = [
      ...workflow.matchAll(
        /^ *([\w-]+): .*outputs\.page-chrome ([!=]= '\w+')/gm,
      ),
    ].map(([, field, comparison]) => `${field} ${comparison}`);

    assert.deepEqual(reads, [
      "if != 'false'",
      "changed-only == 'false'",
      "shards != 'false'",
      "timeout-minutes != 'false'",
    ]);
  });
});
