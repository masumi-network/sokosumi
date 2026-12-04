import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const STEP_NAME = "Check migration folders against the base branch";

// The database package tests this step too, but Turbo's cache key ignores
// ci.yml. A PR that only deletes or skips the step would replay that pass.
// This suite runs without a cache whenever ci.yml or the step's test file
// changes.
describe("the Test Packages migration step", () => {
  it("is the last packages step and compares with the merge commit's first parent", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github", "workflows", "ci.yml"),
      "utf8",
    );
    const job = workflow.match(/\n {2}packages:\n[\s\S]*?(?=\n {2}[a-zA-Z]|$)/);
    assert.ok(job, "ci.yml has no packages job");
    // Blank and comment lines before the next job belong to no step. Any
    // other line there still belongs to this step, so it stays in the text.
    const step = job[0]
      .split(`      - name: ${STEP_NAME}\n`)[1]
      ?.replace(/(\n *(#.*)?)+$/, "\n");
    assert.ok(step, `the packages job has no "${STEP_NAME}" step`);

    // The whole rest of the job must be this text, so the step stays last,
    // and a changed condition, guard, base, or command fails here.
    assert.equal(
      step,
      [
        "        if: ${{ !cancelled() }}",
        "        env:",
        "          DEFAULT_BRANCH: ${{ github.event.repository.default_branch }}",
        "          MERGE_GROUP_BASE_SHA: ${{ github.event.merge_group.base_sha }}",
        "        run: |",
        '          if [ "$GITHUB_EVENT_NAME" = pull_request ]; then',
        '            if [ "$(git rev-parse HEAD)" != "$GITHUB_SHA" ] || ! git rev-parse --verify --quiet "HEAD^2" >/dev/null; then',
        '              echo "::error::HEAD is not the pull request merge commit $GITHUB_SHA with both parents fetched, so HEAD^1 is not the base branch."',
        "              exit 1",
        "            fi",
        '            base="HEAD^1"',
        '          elif [ "$GITHUB_EVENT_NAME" = merge_group ]; then',
        '            git fetch --no-tags --depth=1 origin "$MERGE_GROUP_BASE_SHA"',
        '            base="$MERGE_GROUP_BASE_SHA"',
        "          else",
        '            git fetch --no-tags --depth=1 origin "+refs/heads/$DEFAULT_BRANCH:refs/remotes/origin/$DEFAULT_BRANCH"',
        '            echo "::notice::Compared with origin/$DEFAULT_BRANCH. If this branch is behind it, its newer folders show as removed. Merge it first."',
        '            base="origin/$DEFAULT_BRANCH"',
        "          fi",
        '          MIGRATION_ORDER_BASE_REF="$base" pnpm --filter @sokosumi/database --fail-if-no-match exec vitest run --passWithNoTests=false src/helpers/migration-prefix-order.test.ts',
        "",
      ].join("\n"),
    );
  });

  it("keeps the step's test gated only on the base ref", async () => {
    const test = await readFile(
      path.join(
        repoRoot,
        "packages/database/src/helpers/migration-prefix-order.test.ts",
      ),
      "utf8",
    );
    // A skipped or renamed gate would let the step pass without the check.
    for (const line of [
      'const baseRefVariable = "MIGRATION_ORDER_BASE_REF";',
      "const baseRef = process.env[baseRefVariable];",
      'describe.skipIf(!baseRef)("prisma/migrations against the base ref", () => {',
      '  it("adds only stamped folders after the base\'s newest and keeps the rest", () => {',
    ]) {
      assert.ok(test.split("\n").includes(line), `missing: ${line}`);
    }
    assert.deepEqual(test.match(/\.(skip|skipIf|runIf|todo|only|fails)\b/g), [
      ".skipIf",
    ]);
    // Vitest also takes these as options, for example `it(name, { skip: true }, fn)`.
    assert.doesNotMatch(test, /\b(skip|only|todo|fails)\s*:/);
  });
});

it("reports Network SQL parity on every PR and merge group and runs the heavy checks for relevant changes", async () => {
  const workflow = await readFile(
    path.join(repoRoot, ".github/workflows/network-sql-parity.yml"),
    "utf8",
  );
  assert.deepEqual(
    workflow.split(/^jobs:\n/m)[1]?.match(/^ {2}[\w-]+(?=:$)/gm),
    [
      "  changes",
      "  parity-today",
      "  parity-split",
      "  cache-inventory",
      "  result",
    ],
  );
  assert.match(
    workflow,
    /^        run: pnpm --filter @sokosumi\/core exec tsx scripts\/check-parity-run\.mts$/m,
  );
  assert.match(
    workflow,
    /^ {8}env:\n {10}NETWORK_CACHE_INVENTORY: "1"\n {8}# .*\n {8}run: \|\n {10}test -f apps\/web\/src\/lib\/network\/network-cache-inventory\.test\.ts\n {10}pnpm --filter web exec vitest run src\/lib\/network\/network-cache-inventory\.test\.ts --passWithNoTests=false$/m,
  );
  const triggers = workflow.match(/^on:\n([\s\S]*?)(?=^[\w-]+:)/m)?.[1];
  assert.ok(triggers);
  assert.match(
    triggers,
    /^  pull_request:\n    types: \[opened, synchronize, reopened, ready_for_review\]$/m,
  );
  assert.doesNotMatch(triggers, /^    paths(?:-ignore)?:/m);
  assert.match(triggers, /^  merge_group:\n    types: \[checks_requested\]$/m);
  assert.match(triggers, /^  schedule:\n    - cron: "37 3 \* \* \*"$/m);
  assert.match(triggers, /^  workflow_dispatch:$/m);
  assert.doesNotMatch(
    workflow,
    /^\s+ref: main$/m,
    "parity and inventory must check out the event's revision",
  );
  assert.match(
    workflow,
    /base: \$\{\{ github\.event\.merge_group\.base_sha \}\}\n          ref: \$\{\{ github\.event\.merge_group\.head_sha \}\}/,
  );
  assert.match(workflow, /^ {10}predicate-quantifier: "every"$/m);
  const relevantPatterns = workflow
    .match(
      /^ {12}relevant:\n {14}- '\{([^}]+)\}'\n {14}- '!\*\*\/\*\.md'$/m,
    )?.[1]
    ?.split(",");
  assert.ok(relevantPatterns);
  for (const pattern of [
    "apps/core/**",
    "packages/database/**",
    "pnpm-lock.yaml",
  ]) {
    assert.ok(relevantPatterns.includes(pattern));
  }
  for (const job of ["parity-today", "parity-split", "cache-inventory"]) {
    const body = workflow.split(`\n  ${job}:\n`)[1]?.split(/^ {2}[\w-]+:$/m)[0];
    assert.match(
      body ?? "",
      /^    needs: changes\n    if: needs.changes.outputs.relevant == 'true'$/m,
    );
  }
  assert.match(
    workflow,
    /^  result:\n    name: Network SQL parity\n    needs: \[changes, parity-today, parity-split, cache-inventory\]\n    if: \$\{\{ always\(\) && !github\.event\.pull_request\.draft \}\}$/m,
  );
  const resultCommand = workflow
    .split("      - name: Check parity and cache inventory results\n")[1]
    ?.split("        run: |\n")[1];
  assert.ok(resultCommand);
  for (const [RELEVANT, CHANGES, TODAY, SPLIT, INVENTORY, expected] of [
    ["true", "success", "success", "success", "success", 0],
    ["false", "success", "skipped", "skipped", "skipped", 0],
    ["", "failure", "skipped", "skipped", "skipped", 1],
    ["true", "success", "failure", "success", "success", 1],
    ["true", "success", "success", "failure", "success", 1],
    ["true", "success", "success", "success", "failure", 1],
    ["true", "success", "success", "skipped", "success", 1],
    ["true", "success", "success", "success", "cancelled", 1],
  ]) {
    const result = spawnSync("bash", ["-c", resultCommand], {
      env: { ...process.env, RELEVANT, CHANGES, TODAY, SPLIT, INVENTORY },
    });
    assert.equal(result.status, expected, result.stderr?.toString());
  }
});
