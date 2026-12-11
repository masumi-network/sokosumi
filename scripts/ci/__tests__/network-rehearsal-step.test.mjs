import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "vitest";

import { fixtureGitEnv } from "./fixture-git-env.mjs";

const workflow = await readFile(
  new URL("../../../.github/workflows/ci.yml", import.meta.url),
  "utf8",
);

it("gates the rehearsal step on a confirmed skip and keeps the Core PostgreSQL job", () => {
  const changes = workflow.match(/\n  changes:\n[\s\S]*?(?=\n  \w+:)/)?.[0];
  assert.ok(changes);
  assert.match(
    changes,
    /skip-network-rehearsal: \$\{\{ steps\.rehearsal\.outputs\.skip \}\}/,
  );
  assert.match(changes, /fetch-depth: 2\n/);
  assert.match(
    changes,
    /id: rehearsal\n        if: \$\{\{ github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group' \}\}\n/,
  );
  assert.match(
    changes,
    /MERGE_GROUP_BASE_SHA: \$\{\{ github\.event\.merge_group\.base_sha \}\}/,
  );
  assert.match(
    changes,
    /MERGE_GROUP_HEAD_SHA: \$\{\{ github\.event\.merge_group\.head_sha \}\}/,
  );

  const postgres = workflow.split("\n  core-postgres:\n")[1];
  assert.ok(postgres);
  assert.match(
    postgres,
    /^    name: Test Core PostgreSQL\n    needs: changes\n    if: >-\n      \$\{\{ !cancelled\(\) && !github\.event\.pull_request\.draft &&\n          \(needs\.changes\.result != 'success' \|\| needs\.changes\.outputs\.core != 'false' \|\|\n           needs\.changes\.outputs\.skip-network-rehearsal != 'true'\) \}\}\n/,
  );
  assert.match(
    postgres,
    /- name: Test the Network rehearsal harness against PostgreSQL\n        if: \$\{\{ needs\.changes\.result != 'success' \|\| needs\.changes\.outputs\.skip-network-rehearsal != 'true' \}\}/,
  );
});

it("only confirms a skip after comparing the correct commits and all rehearsal inputs", async () => {
  const script = workflow.match(
    /- name: Detect Network rehearsal changes\n[\s\S]*?^        run: \|\n((?:^ {10}[^\n]*\n)+)/m,
  )?.[1];
  assert.ok(script, "missing rehearsal detection script");
  const cwd = await mkdtemp(path.join(tmpdir(), "network-rehearsal-step-"));
  const env = fixtureGitEnv();
  const git = (...args) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const output = path.join(cwd, ".git", "output");
  const detectsSkip = async (
    event,
    base = "",
    head = git("rev-parse", "HEAD"),
  ) => {
    await writeFile(output, "");
    const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], {
      cwd,
      env: {
        ...env,
        GITHUB_EVENT_NAME: event,
        GITHUB_OUTPUT: output,
        MERGE_GROUP_BASE_SHA: base,
        MERGE_GROUP_HEAD_SHA: head,
      },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return (await readFile(output, "utf8")) === "skip=true\n";
  };
  const commit = async (filename) => {
    await mkdir(path.dirname(path.join(cwd, filename)), { recursive: true });
    await writeFile(path.join(cwd, filename), filename);
    git("add", "--", filename);
    git("commit", "-qm", filename);
  };
  try {
    git("init", "-q", "-b", "main");
    git("commit", "-qm", "root", "--allow-empty");
    const root = git("rev-parse", "HEAD");
    const migration = "packages/database/prisma/migrations/new/migration.sql";
    await commit(migration);
    const base = git("rev-parse", "HEAD");
    git("switch", "-qc", "pr", root);
    await commit("apps/core/src/unrelated.ts");
    git("switch", "-q", "main");
    git("merge", "-q", "--no-ff", "pr", "-m", "PR merge");
    assert.equal(await detectsSkip("pull_request"), true);
    assert.equal(await detectsSkip("merge_group", base), true);
    assert.equal(
      await detectsSkip("merge_group", root),
      false,
      "queued migration before the last commit",
    );

    for (const filename of [
      "packages/database/scripts/split-network-layout.sh",
      "packages/database/scripts/network-rehearsal/__fixtures__/destination-postgres.sh",
      "packages/utils/src/index.ts",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "turbo.json",
      ".github/workflows/ci.yml",
      ".github/js-paths-filter.yml",
      ".github/actions/setup/action.yml",
      ".nvmrc",
      "patches/vitest@5.1.2.patch",
    ]) {
      await commit(filename);
      assert.equal(await detectsSkip("merge_group", base), false, filename);
      git("reset", "--hard", "HEAD^");
    }

    const unavailable = "a".repeat(40);
    assert.equal(await detectsSkip("merge_group"), false, "missing base");
    assert.equal(
      await detectsSkip("merge_group", unavailable),
      false,
      "git diff failure",
    );
    assert.equal(
      await detectsSkip("merge_group", base, unavailable),
      false,
      "checkout mismatch",
    );
    assert.equal(await detectsSkip("workflow_dispatch", base), false);
    git("switch", "-q", "--detach", "pr");
    assert.equal(
      await detectsSkip("pull_request"),
      false,
      "missing merge commit",
    );

    git("switch", "-qc", "rehearsal-pr", base);
    git("mv", migration, "removed-migration.sql");
    git("commit", "-qm", "move migration out of the database package");
    git("switch", "-q", "main");
    git("merge", "-q", "--no-ff", "rehearsal-pr", "-m", "PR merge");
    assert.equal(
      await detectsSkip("pull_request"),
      false,
      "renamed dependency",
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
