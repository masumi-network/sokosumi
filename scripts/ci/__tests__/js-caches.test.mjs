import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const workflowsDir = path.join(repoRoot, ".github", "workflows");

async function readRepoFile(...segments) {
  return readFile(path.join(repoRoot, ...segments), "utf8");
}

describe("JS CI caches", () => {
  it("only next-build-cache.yml saves, so PR runs never fill the cache", async () => {
    // A PR-saved entry is scoped to refs/pull/N/merge: no sibling PR can
    // read it, and ~20 copies of the pnpm store once filled the 10 GB.
    const savers = [];
    for (const file of await readdir(workflowsDir)) {
      const text = await readFile(path.join(workflowsDir, file), "utf8");
      if (/actions\/cache\/save@|actions\/cache@/.test(text)) {
        savers.push(file);
      }
    }
    // apple.yml's Warm Apple caches job saves Mint, Swift packages and
    // Xcode's compilation cache from main (schedule / workflow_dispatch).
    assert.deepEqual(savers.sort(), ["apple.yml", "next-build-cache.yml"]);

    const warm = await readRepoFile(
      ".github",
      "workflows",
      "next-build-cache.yml",
    );
    const triggers = warm.split(/^jobs:/m)[0];
    assert.doesNotMatch(triggers, /^\s+pull_request/m);
  });

  it("keys JS caches under js- so they never match Apple's", async () => {
    const files = [
      await readRepoFile(".github", "workflows", "ci.yml"),
      await readRepoFile(".github", "workflows", "next-build-cache.yml"),
    ];
    for (const text of files) {
      for (const [, key] of text.matchAll(/\n\s+(?:restore-)?keys?: (.+)/g)) {
        if (key.startsWith("${{ steps.")) {
          continue;
        }
        assert.match(key, /^js-/, `cache key ${key} lacks the js- prefix`);
      }
    }
  });

  it("builds web with the same env in CI and the cache warmer", async () => {
    for (const file of ["ci.yml", "next-build-cache.yml"]) {
      const text = await readRepoFile(".github", "workflows", file);
      assert.match(
        text,
        /run: grep -v '\^#' \.github\/ci-build\.env >> "\$GITHUB_ENV"/,
        `${file} must load .github/ci-build.env`,
      );
      assert.match(
        text,
        /DATABASE_URL: "postgresql:\/\/user:password@localhost:5432\/sokosumi"/,
      );
    }
  });
});

function jobBlock(yaml, jobId) {
  const match = yaml.match(
    new RegExp(`(?:^|\\n)  ${jobId}:\\n([\\s\\S]*?)(?=\\n  [a-zA-Z]|$)`),
  );
  assert.ok(match, `missing job ${jobId}`);
  return match[0];
}

describe("Apple CI triggers", () => {
  it("keeps required check names and stops test/lint on push to main", async () => {
    const yaml = await readRepoFile(".github", "workflows", "apple.yml");
    const test = jobBlock(yaml, "test");
    const lint = jobBlock(yaml, "lint");
    const warm = jobBlock(yaml, "warm");
    const publish = jobBlock(yaml, "publish");

    assert.match(test, /name: Xcode test/);
    assert.match(lint, /name: Swift lint and format/);
    assert.match(warm, /name: Warm Apple caches/);
    assert.match(publish, /name: Publish macOS DMG/);

    assert.match(
      test,
      /if: \(github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'\) && needs\.changes\.outputs\.apple == 'true'/,
    );
    assert.match(
      lint,
      /if: \(github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'\) && needs\.changes\.outputs\.lint == 'true'/,
    );
    assert.doesNotMatch(test, /github\.event_name == 'push'/);
    assert.doesNotMatch(lint, /github\.event_name == 'push'/);

    assert.match(
      warm,
      /if: github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'/,
    );
    assert.match(yaml, /cron: "17 3 \* \* \*"/);

    assert.doesNotMatch(publish, /needs:/);
    // A tag push carries the release commit's message, so the tag test must
    // come before the release-commit skip or Stable would be skipped too.
    assert.match(
      publish,
      /if: >-\s+github\.event_name == 'workflow_dispatch' \|\|\s+startsWith\(github\.ref, 'refs\/tags\/macos-v'\) \|\|\s+\(github\.event_name == 'push' &&\s+!startsWith\(github\.event\.head_commit\.message, 'chore\(main\): release macos'\)\)/,
    );

    const spmKey =
      /\${{ runner\.os }}-spm-\${{ hashFiles\('apps\/apple\/Sokosumi\.xcworkspace\/xcshareddata\/swiftpm\/Package\.resolved'\) }}/;
    const mintKey =
      /\${{ runner\.os }}-mint-\${{ hashFiles\('apps\/apple\/Mintfile'\) }}/;
    const casKey = /\${{ runner\.os }}-xcode-cas-\${{ github\.run_id }}/;
    for (const key of [spmKey, casKey]) {
      assert.match(test, key);
      assert.match(warm, key);
    }
    assert.match(lint, mintKey);
    assert.match(warm, mintKey);

    assert.match(warm, /uses: actions\/cache\/restore@v6/);
    assert.match(warm, /uses: actions\/cache\/save@v6/);
    assert.doesNotMatch(warm, /uses: actions\/cache@v6\n/);
    assert.match(
      warm,
      /if: \${{ !cancelled\(\) && github\.ref == 'refs\/heads\/main' && steps\.spm-cache\.outputs\.cache-hit != 'true' }}/,
    );
    assert.match(
      warm,
      /if: \${{ !cancelled\(\) && github\.ref == 'refs\/heads\/main' && steps\.cas-cache\.outputs\.cache-hit != 'true' }}/,
    );
    assert.match(
      warm,
      /if: \${{ !cancelled\(\) && github\.ref == 'refs\/heads\/main' && steps\.mint-cache\.outputs\.cache-hit != 'true' }}/,
    );
  });
});

describe("CodeQL JS drafts", () => {
  it("skips draft PRs and re-runs on ready_for_review", async () => {
    const yaml = await readRepoFile(".github", "workflows", "codeql.yml");
    assert.match(
      yaml,
      /types: \[opened, synchronize, reopened, ready_for_review\]/,
    );
    assert.match(
      yaml,
      /if: github\.event_name != 'pull_request' \|\| !github\.event\.pull_request\.draft/,
    );
  });
});

// The CI legs' own draft guards are pinned in turbo-remote-cache.test.mjs.
describe("PR CI drafts", () => {
  it("skips draft PRs and re-runs on ready_for_review", async () => {
    for (const file of ["ci.yml", "apple.yml"]) {
      const yaml = await readRepoFile(".github", "workflows", file);
      assert.match(
        yaml,
        /types: \[opened, synchronize, reopened, ready_for_review\]/,
      );
      // Apple's test and lint need `changes`, so they skip with it.
      assert.match(
        jobBlock(yaml, "changes"),
        /if: .*!github\.event\.pull_request\.draft/,
      );
    }
  });
});

// The merge queue waits for every required check on its group commit. A
// workflow behind one that does not run on merge_group never reports it, so
// every queued PR times out.
describe("Merge queue", () => {
  it("runs each workflow behind a required check on merge_group", async () => {
    for (const file of [
      "ci.yml",
      "apple.yml",
      "conventional-commit.yml",
      "network-sql-parity.yml",
    ]) {
      const yaml = await readRepoFile(".github", "workflows", file);
      assert.match(
        yaml.split(/^jobs:/m)[0],
        /\n {2}merge_group:\n {4}types: \[checks_requested\]\n/,
        `${file} must run on merge_group`,
      );
    }
  });
});

describe("preview command window variable", () => {
  it("passes the variable only to the comment and reset-db jobs", async () => {
    const yaml = await readRepoFile(
      ".github",
      "workflows",
      "preview-deploy.yml",
    );
    assert.equal(yaml.match(/NETWORK_SWITCH_WINDOW_UNTIL/g)?.length, 4);
  });

  for (const [job, script] of [
    ["comment", "vercel-deploy.mjs preview"],
    ["reset-db", "preview-db-reset.mjs"],
  ]) {
    it(`${job} receives the repository variable`, async () => {
      const yaml = await readRepoFile(
        ".github",
        "workflows",
        "preview-deploy.yml",
      );
      assert.match(
        jobBlock(yaml, job),
        /^    env:\n      NETWORK_SWITCH_WINDOW_UNTIL: \$\{\{ vars\.NETWORK_SWITCH_WINDOW_UNTIL \}\}/m,
      );
    });
    it(`${job} keeps its permissions, dependencies, installation, and secrets`, async () => {
      const yaml = await readRepoFile(
        ".github",
        "workflows",
        "preview-deploy.yml",
      );
      const block = jobBlock(yaml, job);
      const permissions = block.match(/^    permissions:\n((?: {6}.*\n)*)/m);
      assert.ok(permissions);
      assert.deepEqual(
        permissions[1]
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith("#")),
        [
          `contents: ${job === "comment" ? "write" : "read"}`,
          "pull-requests: write",
          "issues: write",
        ],
      );
      assert.doesNotMatch(block, /^    needs:/m);
      assert.deepEqual(
        [...block.matchAll(/uses: (.+)/g)].map((match) => match[1]),
        ["actions/checkout@v7", "actions/setup-node@v7"],
      );
      assert.deepEqual(
        [...block.matchAll(/run: (.+)/g)].map((match) => match[1]),
        [`node scripts/ci/${script}`],
      );
      assert.deepEqual(
        [...block.matchAll(/\$\{\{([\s\S]*?)\}\}/g)]
          .map((match) => match[1].trim())
          .filter((expression) => /\bsecrets\b/.test(expression))
          .sort(),
        [
          "secrets.GITHUB_TOKEN",
          "secrets.NEON_API_KEY",
          "secrets.VERCEL_TOKEN",
        ],
      );
    });
  }
});
