import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { describe, it } from "vitest";

import { fixtureGitEnv } from "./fixture-git-env.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const HASHED_ENV = [
  "CI",
  "NODE_ENV",
  "NETWORK",
  "DATABASE_URL",
  "CORE_APP_BASE_URL",
  "MASUMI_DESIGN_MD_API_URL",
  "MAINNET_PAYMENT_API_URL",
  "MAINNET_REGISTRY_API_URL",
  "PREPROD_PAYMENT_API_URL",
  "PREPROD_REGISTRY_API_URL",
  "VERCEL_ENV",
  "VERCEL_URL",
  "VERCEL_GIT_COMMIT_REF",
  "SENTRY_PROJECT",
  "SENTRY_AUTH_TOKEN",
];

const PASSTHROUGH_ENV = [
  "BETTER_AUTH_SECRET",
  "SOKOSUMI_OAUTH_CLIENT_ID",
  "SOKOSUMI_OAUTH_CLIENT_SECRET",
  "IMAGE_STUDIO_AGENT_SECRET",
  "TURNSTILE_SECRET_KEY",
  "APP_SIGNING_SECRET",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL",
  "MAINNET_PAYMENT_API_KEY",
  "PREPROD_PAYMENT_API_KEY",
  "MAINNET_REGISTRY_API_KEY",
  "PREPROD_REGISTRY_API_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "COMPOSIO_WEBHOOK_SECRET",
  "SIGNUP_BONUS_CREDITS",
  "SIGNUP_BONUS_TTL_DAYS",
  "STRIPE_CREDIT_PRODUCT_ID",
  "CMO_AD_POLAR_PRODUCT_ID",
  "STRIPE_STARTER_SUBSCRIPTION_PRODUCT_ID",
  "STRIPE_STANDARD_SUBSCRIPTION_PRODUCT_ID",
  "STRIPE_PRO_SUBSCRIPTION_PRODUCT_ID",
  "ABLY_SUBSCRIBE_ONLY_KEY",
  "ABLY_PUBLISH_ONLY_KEY",
  "BLOB_READ_WRITE_TOKEN",
  "BLOB_STORE_ID",
  "MASUMI_DESIGN_MD_API_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "MICROSOFT_CLIENT_ID",
  "MICROSOFT_CLIENT_SECRET",
  "CLAUDE_SIGN_IN_CLIENT_ID",
  "CLAUDE_SIGN_IN_CLIENT_SECRET",
  "TURBO_TOKEN",
  "TURBO_TEAM",
  "ENABLE_EXPERIMENTAL_COREPACK",
  "CONNECTED_CALENDAR_SYNC_ENABLED",
  "CONNECTED_CALENDAR_SYNC_USER_IDS",
  "COWORKER_CHAT_RUNTIME_ENABLED",
];

async function readRepoFile(...segments) {
  return readFile(path.join(repoRoot, ...segments), "utf8");
}

/**
 * The workspaces a workflow runs `test:ci` for. A whole-line comment, YAML or
 * shell, runs nothing, so it is dropped before matching.
 */
function testCiFilters(workflow) {
  const live = workflow
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  return new Set(
    [...live.matchAll(/turbo run test:ci ([^\n]+)/g)].flatMap(([, flags]) =>
      [...flags.matchAll(/--filter=([^\s]+)/g)].map(([, name]) => name),
    ),
  );
}

function jobBlock(yaml, jobId) {
  const match = yaml.match(
    new RegExp(`(?:^|\\n)  ${jobId}:\\n([\\s\\S]*?)(?=\\n  [a-zA-Z]|$)`),
  );
  assert.ok(match, `missing job ${jobId}`);
  return match[0];
}

describe("turbo.json env contract", () => {
  it("uses default strict envMode and lists hashed plus passthrough env", async () => {
    const turbo = JSON.parse(await readRepoFile("turbo.json"));

    assert.equal("envMode" in turbo, false);
    assert.deepEqual(turbo.globalEnv, HASHED_ENV);
    assert.deepEqual(turbo.globalPassThroughEnv, PASSTHROUGH_ENV);
    assert.equal(
      [...turbo.globalEnv, ...turbo.globalPassThroughEnv].some((name) =>
        name.startsWith("NEXT_PUBLIC_"),
      ),
      false,
    );
  });
});

describe("GitHub OIDC remote cache wiring", () => {
  it("setup action exchanges OIDC when turbo_team is set", async () => {
    const setup = await readRepoFile(
      ".github",
      "actions",
      "setup",
      "action.yml",
    );
    assert.match(setup, /turbo_team:/);
    assert.match(
      setup,
      /^[ \t]+uses: vercel\/setup-turborepo-remote-cache-action@v\d+\.\d+\.\d+$/m,
    );
    assert.match(setup, /continue-on-error:\s*true/);
  });

  it("jobs that run setup and turbo grant id-token write", async () => {
    const ci = await readRepoFile(".github", "workflows", "ci.yml");

    // ci.yml anchors the permissions on the first leg and aliases the rest.
    assert.match(
      jobBlock(ci, "web"),
      /permissions: &turbo-permissions\n\s+contents: read\n\s+id-token:\s*write/,
    );
    for (const jobId of [
      "core",
      "core-postgres-shard",
      "packages",
      "cli",
      "build",
      "typecheck",
    ]) {
      assert.match(jobBlock(ci, jobId), /permissions: \*turbo-permissions/);
    }
  });

  it("Web/Core/Packages jobs invoke turbo run test:ci", async () => {
    const test = await readRepoFile(".github", "workflows", "ci.yml");
    assert.match(
      jobBlock(test, "web"),
      /turbo run test:ci --filter=web --filter=cmo --filter=@sokosumi\/mcp-ui --filter=cmo-website --filter=@cmo-xyz\/cli --filter=@cmo-xyz\/claude-plugin\n/,
    );
    assert.match(
      jobBlock(test, "core"),
      /turbo run test:ci --filter=@sokosumi\/core\n/,
    );
    assert.match(
      jobBlock(test, "packages"),
      /turbo run test:ci --filter="\.\/packages\/\*"\n/,
    );
  });

  it("counts no test:ci filter from a commented-out step", () => {
    const ci = [
      "      # - name: Run Tests",
      "      #   run: pnpm exec turbo run test:ci --filter=web",
      "      - run: |",
      "          # pnpm exec turbo run test:ci --filter=cmo",
      "          pnpm exec turbo run test:ci --filter=@sokosumi/core # all of Core",
    ].join("\n");
    assert.deepEqual([...testCiFilters(ci)], ["@sokosumi/core"]);
  });

  it("runs every app's test:ci in some CI job", async () => {
    const ci = await readRepoFile(".github", "workflows", "ci.yml");
    const filtered = testCiFilters(ci);
    const untested = [];
    for (const dir of await readdir(path.join(repoRoot, "apps"))) {
      const manifest = await readFile(
        path.join(repoRoot, "apps", dir, "package.json"),
        "utf8",
      ).catch(() => null);
      if (!manifest) continue;
      const { name, scripts = {} } = JSON.parse(manifest);
      if (scripts["test:ci"] && !filtered.has(name)) untested.push(name);
    }
    assert.deepEqual(untested, []);
  });

  it("requires both PostgreSQL suites to pass in Test Packages", async () => {
    const ci = await readRepoFile(".github", "workflows", "ci.yml");
    const steps = jobBlock(ci, "packages").split(/\n+(?: {6}#[^\n]*\n)* {6}- /);
    const deploy = [
      "scripts/network-deploy/child.postgres.test.ts",
      "scripts/network-deploy/ledger.postgres.test.ts",
      "scripts/network-deploy/supervisor.postgres.test.ts",
      "scripts/network-deploy/recovery.postgres.test.ts",
      "scripts/network-deploy/bootstrap.postgres.test.ts",
      "scripts/network-deploy/resolve-move.postgres.test.ts",
      "scripts/network-deploy/apply-baselines.postgres.test.ts",
    ];
    const baselines = [
      "scripts/network-deploy/baseline-generator.postgres.test.ts",
      "scripts/network-deploy/drift.postgres.test.ts",
      "scripts/network-deploy/legacy.postgres.test.ts",
    ];
    const step = steps.find((entry) =>
      entry.startsWith(
        "name: Test Network deploy and baselines against PostgreSQL\n",
      ),
    );
    assert.ok(step);
    assert.ok(step.includes("        if: env.DATABASE_STEPS == 'true'\n"));
    assert.ok(
      step.includes(
        '          NETWORK_DEPLOY_TEST_DATABASE_URL: "postgresql://user:password@localhost:5432/sokosumi"\n',
      ),
    );
    const script = step.split("        run: |\n")[1];
    const command =
      "--filter @sokosumi/database --fail-if-no-match exec vitest run --passWithNoTests=false";
    const dir = await mkdtemp(path.join(tmpdir(), "network-ci-"));
    try {
      // Exercise the real shell and wait logic with each process failing in turn.
      function runStep(cwd, deployCode, baselineCode) {
        const pnpm = `
          pnpm() {
            echo "$PSQL|$PG_DUMP|$*"
            if [[ -n "$PG_DUMP" ]]; then return ${baselineCode}; fi
            return ${deployCode}
          }
        `;
        return spawnSync("bash", ["-eo", "pipefail", "-c", pnpm + script], {
          cwd,
          env: { PATH: process.env.PATH, RUNNER_TEMP: dir },
          encoding: "utf8",
        });
      }
      for (const [deployCode, baselineCode] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ]) {
        const result = runStep(repoRoot, deployCode, baselineCode);
        assert.equal(result.status, deployCode || baselineCode, result.stderr);
        assert.deepEqual(result.stdout.trim().split("\n").sort(), [
          `docker exec -i postgres psql|docker exec postgres pg_dump|${command} --maxWorkers=1 ${baselines.join(" ")}`,
          `||${command} ${deploy.join(" ")}`,
        ]);
      }
      // Each missing file must fail before Vitest can silently omit it.
      await mkdir(path.join(dir, "packages/database/scripts/network-deploy"), {
        recursive: true,
      });
      for (const file of [...deploy, ...baselines]) {
        const missing = runStep(dir, 0, 0);
        assert.equal(missing.status, 1);
        assert.equal(missing.stdout.trim(), `Missing ${file}`);
        await writeFile(path.join(dir, "packages/database", file), "");
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("advisory jobs cover local env, CI config, and agent-db", async () => {
    const test = await readRepoFile(".github", "workflows", "ci.yml");
    assert.match(jobBlock(test, "local-env"), /run: pnpm local-env:test\n/);
    assert.match(jobBlock(test, "ci-config"), /run: pnpm ci:test\n/);
    assert.match(jobBlock(test, "agent-db"), /run: pnpm agent-db:test(\n|$)/);
    // Pinned to an exact version, and warnings fail as well as errors: the
    // CLI exits 0 on warnings, so the job gates on the JSON summary.
    const designMd = jobBlock(test, "design-md");
    assert.match(designMd, /npx --yes @google\/design\.md@\d+\.\d+\.\d+ lint/);
    assert.match(
      designMd,
      /jq -e '\.summary\.errors == 0 and \.summary\.warnings == 0'/,
    );
  });

  it("CI config also runs on markdown-only PRs", async () => {
    const test = await readRepoFile(".github", "workflows", "ci.yml");
    const filter = await readRepoFile(".github", "js-paths-filter.yml");
    assert.match(filter, /^ci-config:\n  - "\{\*\.md,\*\*\/\*\.md,/m);
    assert.match(
      jobBlock(test, "changes"),
      /ci-config: .*steps\.filter\.outputs\.ci-config/,
    );
  });

  it("pins Neon teardown to workflow_run from the default branch", async () => {
    const workflow = await readRepoFile(
      ".github",
      "workflows",
      "agent-db-teardown.yml",
    );
    const signal = await readRepoFile(".github", "workflows", "pr-closed.yml");
    const triggerSection = workflow.split(/^jobs:/m)[0];
    // A pull_request_target trigger loads YAML from the PR base. A same-repo
    // branch that replaces this file would then run with NEON_API_KEY.
    assert.doesNotMatch(triggerSection, /^\s+pull_request_target:/m);
    assert.match(triggerSection, /workflow_run:/);
    assert.match(triggerSection, /workflows:\s*\["PR closed"\]/);
    assert.match(signal, /^name: PR closed$/m);
    assert.doesNotMatch(signal, /secrets\./);
    assert.match(signal, /pull_request:\s*\n\s+types:\s*\[closed\]/);
    assert.match(workflow, /persist-credentials:\s*false/);
    assert.match(workflow, /github\.event\.repository\.default_branch/);
    assert.match(workflow, /--from-workflow-run/);
    assert.match(workflow, /--from-agent-id-env/);
    assert.doesNotMatch(workflow, /--from-text/);
    assert.doesNotMatch(workflow, /--agent-id /);
    assert.doesNotMatch(workflow, /pull_request\.base\.sha/);
    assert.doesNotMatch(workflow, /pull_request\.head\.sha/);
    assert.doesNotMatch(workflow, /pull_request\.head\.ref/);
    assert.match(workflow, /secrets\.NEON_API_KEY/);
    // Preview deletion belongs to the per-PR lifecycle queue. The former
    // branch-name teardown bypasses ownership checks and deletes legacy data.
    assert.doesNotMatch(workflow, /preview-teardown:|preview-branch-teardown/);
    assert.doesNotMatch(workflow, /secrets\.VERCEL_TOKEN/);
  });

  it("pins preview close and renew to workflow_run from the default branch", async () => {
    const workflow = await readRepoFile(
      ".github",
      "workflows",
      "preview-deploy.yml",
    );
    const closedSignal = await readRepoFile(
      ".github",
      "workflows",
      "pr-closed.yml",
    );
    const syncSignal = await readRepoFile(
      ".github",
      "workflows",
      "pr-synchronize.yml",
    );
    const triggerSection = workflow.split(/^jobs:/m)[0];
    // A pull_request_target trigger loads YAML from the PR base. A same-repo
    // branch that replaces this file would then run with VERCEL_TOKEN and
    // NEON_API_KEY.
    assert.doesNotMatch(triggerSection, /^\s+pull_request_target:/m);
    assert.match(triggerSection, /workflow_run:/);
    assert.match(
      triggerSection,
      /workflows:\s*\["PR closed", "PR synchronize"\]/,
    );
    assert.match(closedSignal, /^name: PR closed$/m);
    assert.match(syncSignal, /^name: PR synchronize$/m);
    assert.doesNotMatch(closedSignal, /secrets\./);
    assert.doesNotMatch(syncSignal, /secrets\./);
    assert.match(closedSignal, /pull_request:\s*\n\s+types:\s*\[closed\]/);
    assert.match(syncSignal, /pull_request:\s*\n\s+types:\s*\[synchronize\]/);
    // Closed workflow runs have pull_requests: []. The signal run-name is the
    // PR number; preview-deploy reads it back as display_title so close stays
    // on the same concurrency group as /deploy and /reset-db.
    const runName =
      /^run-name: \$\{\{ github\.event\.pull_request\.number \}\}$/m;
    assert.match(closedSignal, runName);
    assert.match(syncSignal, runName);
    const queueKey =
      /workflow_run\.pull_requests\[0\]\.number \|\| github\.event\.workflow_run\.display_title \|\| github\.event\.workflow_run\.id/;
    assert.match(jobBlock(workflow, "closed"), queueKey);
    assert.match(jobBlock(workflow, "renew"), queueKey);
    assert.match(
      jobBlock(workflow, "closed"),
      /workflow_run\.path == '\.github\/workflows\/pr-closed\.yml'/,
    );
    assert.match(
      jobBlock(workflow, "renew"),
      /workflow_run\.path == '\.github\/workflows\/pr-synchronize\.yml'/,
    );
    assert.match(jobBlock(workflow, "closed"), /secrets\.VERCEL_TOKEN/);
    assert.match(jobBlock(workflow, "renew"), /secrets\.NEON_API_KEY/);
    assert.match(jobBlock(workflow, "comment"), /issue_comment/);
    assert.match(jobBlock(workflow, "reset-db"), /\/reset-db/);
    assert.doesNotMatch(
      jobBlock(workflow, "closed"),
      /pull_request\.head\.sha/,
    );
    assert.doesNotMatch(jobBlock(workflow, "renew"), /pull_request\.head\.ref/);
  });

  it("path-gated jobs skip at job level and fail open", async () => {
    const ci = await readRepoFile(".github", "workflows", "ci.yml");

    // A job skipped by `if:` gets no runner and still reports its check
    // name, which the ruleset accepts. `!= 'false'` runs the job when
    // `changes` fails and leaves its outputs empty. The draft guard keeps
    // `!cancelled()` from starting legs after `changes` skips on a draft.
    for (const [jobId, output] of [
      ["build", "js"],
      ["biome", "biome"],
      ["typecheck", "js"],
      ["web", "web"],
      ["core", "core"],
      ["core-postgres-shard", "core"],
      ["packages", "packages"],
      ["cli", "cli"],
      ["local-env", "local-env"],
      ["ci-config", "ci-config"],
      ["agent-db", "agent-db"],
      ["design-md", "design-md"],
    ]) {
      const header = jobBlock(ci, jobId).split(/\n    steps:\n/)[0];
      assert.match(
        header,
        new RegExp(
          `\\n    if: \\$\\{\\{ !cancelled\\(\\) && !github\\.event\\.pull_request\\.draft && needs\\.changes\\.outputs\\.${output} != 'false' \\}\\}\\n`,
        ),
        `job ${jobId} must gate at job level on outputs.${output}`,
      );
      assert.match(
        jobBlock(ci, "changes"),
        new RegExp(
          // `packages` also starts on a `packages-database` match, and
          // `web` on a `cmo-plugin` match.
          `\\n      ${output}: \\$\\{\\{ github\\.event_name == 'workflow_dispatch' \\|\\| ${{ packages: "steps\\.filter\\.outputs\\.packages-database == 'true' \\|\\| ", web: "steps\\.filter\\.outputs\\.cmo-plugin == 'true' \\|\\| " }[output] ?? ""}steps\\.filter\\.outputs\\.${output} \\}\\}\\n`,
        ),
        `changes must run ${output} on workflow_dispatch`,
      );
    }
  });

  it("required test jobs keep their ruleset check names", async () => {
    const test = await readRepoFile(".github", "workflows", "ci.yml");
    for (const [jobId, name] of [
      ["web", "Test Web"],
      ["core", "Test Core"],
      ["core-postgres", "Test Core PostgreSQL"],
      ["packages", "Test Packages"],
      ["cli", "Test CLI"],
      ["ci-config", "Test CI config"],
      ["biome", "Biome"],
      ["typecheck", "Typecheck"],
      ["build", "Build"],
    ]) {
      const block = jobBlock(test, jobId);
      assert.match(block, new RegExp(`\\n    name: ${name}\\n`));
      assert.doesNotMatch(
        block,
        /\n    strategy:\n/,
        `${name}: a matrix cannot skip under its name`,
      );
    }
  });

  it("the Core PostgreSQL shards cover every file and gate the check", async () => {
    const ci = await readRepoFile(".github", "workflows", "ci.yml");
    const shards = jobBlock(ci, "core-postgres-shard");
    assert.match(shards, /\n        shard: \[1, 2\]\n/);
    assert.match(shards, /--shard=\$\{\{ matrix\.shard \}\}\/2\n/);
    // The pending check needs every listed file, so its run is not sharded.
    assert.equal(shards.match(/--shard=/g).length, 1);

    const result = jobBlock(ci, "core-postgres");
    assert.match(result, /\n    needs: \[changes, core-postgres-shard\]\n/);
    assert.match(
      result,
      /\n    if: \$\{\{ always\(\) && !github\.event\.pull_request\.draft \}\}\n/,
    );
    const script = result.split("        run: |\n")[1];
    const status = (CORE, CHANGES, SHARDS) =>
      spawnSync("bash", ["-eo", "pipefail", "-c", script], {
        env: { PATH: process.env.PATH, CORE, CHANGES, SHARDS },
      }).status;
    assert.equal(status("true", "success", "success"), 0);
    assert.equal(status("false", "success", "skipped"), 0);
    for (const shard of ["failure", "cancelled", "skipped"]) {
      assert.equal(status("true", "success", shard), 1);
    }
    assert.equal(status("", "failure", "skipped"), 1);
  });

  it("Test Web and Test Core run unsharded", async () => {
    // The organization's plan runs 20 jobs at once across every repository.
    // Shards made overlapping pushes queue for longer than they saved.
    const test = await readRepoFile(".github", "workflows", "ci.yml");
    for (const jobId of ["web", "core"]) {
      assert.doesNotMatch(jobBlock(test, jobId), /--shard=/);
      assert.match(jobBlock(test, jobId), /\n    needs: changes\n/);
    }
  });

  it("the PostgreSQL suites run in parallel only on per-worker databases", async () => {
    const test = await readRepoFile(".github", "workflows", "ci.yml");
    for (const [jobId, stepName] of [
      ["core-postgres-shard", "Test against PostgreSQL"],
      [
        "core-postgres-shard",
        "Check the pending files still fail on the split layout",
      ],
    ]) {
      const step = jobBlock(test, jobId).match(
        new RegExp(
          `- name: ${stepName}\\n([\\s\\S]*?)(?=\\n      - |\\n\\n  [a-z]|$)`,
        ),
      );
      assert.ok(step, `missing step ${stepName}`);
      // Without the flag the files share one database and its job queue, and
      // parallel files steal each other's jobs.
      assert.match(
        step[1],
        /POSTGRES_TEST_DATABASE_PER_WORKER=true|--no-file-parallelism/,
      );
    }
  });

  it("per-leg filters only drop what the leg cannot reach", async () => {
    const filter = await readRepoFile(".github", "js-paths-filter.yml");
    // `web` is `js` minus Core, except that Markdown under apps/web and
    // packages stays in (web-affected-tests.test.mjs checks it by matching).
    assert.match(
      filter,
      /^web:\n  - "\*\*"\n  - "!apps\/apple\/\*\*"\n  - "!docs\/\*\*"\n  - "!apps\/cli\/\*\*"\n  - "!apps\/core\/\*\*"\n  - "!\{\*\.md,[^"]+\}"\n\n/m,
    );
    assert.match(
      filter,
      /^core:\n  - \*js\n  - "!apps\/web\/\*\*"\n  - "!apps\/cmo\/\*\*"\n\n/m,
    );
    assert.match(
      filter,
      /^packages:\n  - \*js\n  - "!apps\/web\/\*\*"\n  - "!apps\/core\/\*\*"\n  - "!apps\/cmo\/\*\*"\n\n/m,
    );
  });

  it("Test CLI runs only when apps/cli or the agent-surface manifests change", async () => {
    const test = await readRepoFile(".github", "workflows", "ci.yml");
    const filter = await readRepoFile(".github", "js-paths-filter.yml");

    // A single positive pattern, so `predicate-quantifier: every` at the
    // call site behaves the same as the default `some`.
    assert.match(
      filter,
      /^cli:\n  - "\{apps\/cli\/\*\*,apps\/core\/agent-surface\/\*\*\}"$/m,
    );
    assert.match(jobBlock(test, "changes"), /steps\.filter\.outputs\.cli/);
    assert.match(jobBlock(test, "cli"), /Smoke the built CLI\n/);
  });

  it("Test Agent db selects its scripts and Core fixture dependencies with every", async () => {
    const ci = await readRepoFile(".github", "workflows", "ci.yml");
    const filter = await readRepoFile(".github", "js-paths-filter.yml");

    assert.ok(ci.includes('predicate-quantifier: "every"'));
    assert.ok(
      filter.includes(
        'agent-db:\n  - "{scripts/agent-db/**,package.json,vitest.config.ts,apps/core/src/config/network-layout.ts,apps/core/src/lib/db/crossing-keys.ts}"\n\n',
      ),
    );
    assert.ok(
      jobBlock(ci, "changes").includes("steps.filter.outputs.agent-db"),
    );
    assert.ok(
      jobBlock(ci, "agent-db").includes(
        "needs.changes.outputs.agent-db != 'false'",
      ),
    );
  });

  it("CLI-only PRs skip the rest of CI", async () => {
    const filter = await readRepoFile(".github", "js-paths-filter.yml");

    // Build / Biome / Typecheck and the Web/Core/Packages legs all build on
    // `js`, so excluding apps/cli here is what makes a CLI-only PR skip them.
    assert.match(filter, /^js: &js\n(?:  - .*\n)*  - "!apps\/cli\/\*\*"$/m);
  });

  it("Test CLI carries the checks the js-gated jobs no longer run for it", async () => {
    const test = await readRepoFile(".github", "workflows", "ci.yml");
    const block = jobBlock(test, "cli");

    // apps/cli is excluded from `js`, so root `pnpm typecheck` and
    // `pnpm check` never see it on a CLI-only PR. tsx strips types rather
    // than checking them, so without these the CLI loses type and lint
    // coverage entirely. Root `pnpm build` is covered by the smoke step.
    for (const [name, command] of [
      [
        "Typecheck the CLI",
        /pnpm --filter @masumi_network\/sokosumi typecheck/,
      ],
      ["Lint the CLI", /biome check apps\/cli/],
    ]) {
      const step = block.match(
        new RegExp(`- name: ${name}\\n([\\s\\S]*?)(?=\\n      - name:|$)`),
      );
      assert.ok(step, `missing step ${name}`);
      assert.match(step[1], command, `step ${name} runs the wrong command`);
    }
  });

  it("installs workspace dependencies before type-aware Biome lint", async () => {
    const ci = await readRepoFile(".github", "workflows", "ci.yml");
    assert.match(
      jobBlock(ci, "biome"),
      /^ {8}run: pnpm install --frozen-lockfile\n[\s\S]*?^ {8}run: pnpm check$/m,
      "Type-aware lint needs an unfiltered install to resolve workspace imports",
    );
  });

  it("reads the JS path filters from one shared file", async () => {
    const filter = await readRepoFile(".github", "js-paths-filter.yml");
    assert.match(filter, /^js: &js\s*$/m);
    assert.match(filter, /!\*\*\/\*\.md/);

    const ci = await readRepoFile(".github", "workflows", "ci.yml");
    assert.match(ci, /filters:\s*\.github\/js-paths-filter\.yml/);
    assert.doesNotMatch(ci, /filters:\s*\|/);
  });

  it("detects JS changes in one job per push", async () => {
    // Every workflow with its own `changes` job starts one more runner per
    // push, so Build, Biome, Typecheck and the Tests legs share ci.yml's.
    const workflowsDir = path.join(repoRoot, ".github", "workflows");
    const owners = [];
    for (const file of await readdir(workflowsDir)) {
      const text = await readFile(path.join(workflowsDir, file), "utf8");
      if (/js-paths-filter\.yml/.test(text)) owners.push(file);
    }
    assert.deepEqual(owners, ["ci.yml"]);
  });

  it("setup action reads Node from .nvmrc", async () => {
    const setup = await readRepoFile(
      ".github",
      "actions",
      "setup",
      "action.yml",
    );
    assert.match(setup, /node-version-file:\s*\.nvmrc/);
    assert.doesNotMatch(setup, /node-version:\s*["']?\d+/);
  });

  it("does not use actions/cache on .turbo", async () => {
    const workflowsDir = path.join(repoRoot, ".github", "workflows");
    const files = await readdir(workflowsDir);
    for (const file of files) {
      if (!file.endsWith(".yml") && !file.endsWith(".yaml")) {
        continue;
      }
      const text = await readFile(path.join(workflowsDir, file), "utf8");
      assert.doesNotMatch(
        text,
        /uses:\s*actions\/cache(?:@\S+)?[\s\S]*?path:\s*['"]?\.turbo/,
        `${file} caches path .turbo`,
      );
    }
  });
});

describe("Vercel web turbo build command", () => {
  it("points web buildCommand at the vercel-build wrapper", async () => {
    const web = JSON.parse(await readRepoFile("apps", "web", "vercel.json"));
    assert.equal(web.buildCommand, "node ./scripts/vercel-build.mjs");
  });

  it("filters web and core Vercel installs to their workspace graphs", async () => {
    const web = JSON.parse(await readRepoFile("apps", "web", "vercel.json"));
    const core = JSON.parse(await readRepoFile("apps", "core", "vercel.json"));
    assert.equal(
      web.installCommand,
      "node ../../scripts/ci/vercel-install.mjs web",
    );
    assert.equal(
      core.installCommand,
      "node ../../scripts/ci/vercel-install.mjs @sokosumi/core",
    );
  });

  it("does not auto-install on pnpm run after a filtered Vercel install", async () => {
    const workspace = await readRepoFile("pnpm-workspace.yaml");
    assert.match(workspace, /^verifyDepsBeforeRun:\s*warn\s*$/m);
  });

  it("leaves Core vercel-build as tsup plus migrate", async () => {
    const core = JSON.parse(await readRepoFile("apps", "core", "vercel.json"));
    assert.equal(core.buildCommand, "pnpm vercel-build");
  });

  it("does not generate the Prisma client from database prepare", async () => {
    const database = JSON.parse(
      await readRepoFile("packages", "database", "package.json"),
    );
    assert.doesNotMatch(
      database.scripts.prepare ?? "",
      /prisma(?:\s+generate|:generate)/,
    );
    assert.match(database.scripts["prisma:generate"], /prisma generate/);
  });

  it("generates the Prisma client in Core vercel-build before tsup", async () => {
    const core = JSON.parse(await readRepoFile("apps", "core", "package.json"));
    const script = core.scripts["vercel-build"];
    const generateAt = script.indexOf(
      "pnpm --filter @sokosumi/database prisma:generate",
    );
    const tsupAt = script.lastIndexOf("pnpm run build");
    const migrateAt = script.indexOf("prisma:deploy:network");
    assert.ok(generateAt >= 0, "Core vercel-build must run prisma:generate");
    assert.ok(tsupAt > generateAt, "Core tsup must follow prisma:generate");
    assert.ok(migrateAt > tsupAt, "migrate deploy must follow Core tsup");
    assert.doesNotMatch(
      script,
      /@sokosumi\/database run build/,
      "the database tsc step is gone (ADR 0035)",
    );
  });

  it("gates each app's build on its own turbo package", async () => {
    for (const app of ["web", "core", "cmo", "cmo-website"]) {
      const config = JSON.parse(await readRepoFile("apps", app, "vercel.json"));
      const { name } = JSON.parse(
        await readRepoFile("apps", app, "package.json"),
      );
      assert.equal(
        config.ignoreCommand,
        `node ../../scripts/ci/vercel-ignore.mjs ${name}`,
      );
    }
  });

  it("keeps the clone's .git for the ignore step", async () => {
    // Vercel deletes .vercelignore matches from a Git deployment before the
    // Ignored Build Step. Without .git, turbo fails and every app builds.
    const patterns = (await readRepoFile(".vercelignore"))
      .split("\n")
      .filter((line) => line && !line.startsWith("#"));
    assert.equal(
      patterns.some((pattern) => /^\/?\.git(\/|$)/.test(pattern)),
      false,
    );
  });

  it("builds every app for root install configuration changes", async (t) => {
    const fixture = await mkdtemp(path.join(tmpdir(), "vercel-ignore-"));
    t.onTestFinished(() => rm(fixture, { recursive: true, force: true }));
    const rootPackage = {
      name: "fixture",
      private: true,
      packageManager: "pnpm@12.8.1",
    };
    await writeFile(
      path.join(fixture, "package.json"),
      JSON.stringify(rootPackage),
    );
    await writeFile(
      path.join(fixture, "turbo.json"),
      await readRepoFile("turbo.json"),
    );
    await writeFile(
      path.join(fixture, "pnpm-workspace.yaml"),
      "packages:\n  - apps/*\n  - packages/*\n",
    );
    await writeFile(
      path.join(fixture, "pnpm-lock.yaml"),
      "lockfileVersion: '9.0'\nimporters:\n  .: {}\n  apps/web: {}\n  apps/core: {}\n  apps/cmo: {}\n  apps/cmo-website: {}\n  packages/database: {}\n",
    );
    // turbo.json's root script tasks depend on @sokosumi/database#prisma:generate.
    for (const [app, name] of [
      ["apps/web", "web"],
      ["apps/core", "@sokosumi/core"],
      ["apps/cmo", "cmo"],
      ["apps/cmo-website", "cmo-website"],
      ["packages/database", "@sokosumi/database"],
    ]) {
      await mkdir(path.join(fixture, app), { recursive: true });
      await writeFile(
        path.join(fixture, app, "package.json"),
        JSON.stringify({ name }),
      );
    }
    const env = fixtureGitEnv();
    const git = (...args) =>
      execFileSync("git", args, { cwd: fixture, env, encoding: "utf8" }).trim();
    git("init", "-q");
    git("add", "-f", ".");
    git("commit", "-qm", "initial fixture");
    for (const [file, content, expected] of [
      [
        "package.json",
        JSON.stringify({ ...rootPackage, engines: { node: "24.x" } }),
        1,
      ],
      [
        "pnpm-workspace.yaml",
        "packages:\n  - apps/*\n  - packages/*\nverifyDepsBeforeRun: warn\n",
        1,
      ],
      ["README.md", "Documentation change\n", 0],
    ]) {
      const base = git("rev-parse", "HEAD");
      await writeFile(path.join(fixture, file), content);
      git("add", "-f", file);
      git("commit", "-qm", `change ${file}`);
      for (const name of ["web", "@sokosumi/core", "cmo", "cmo-website"]) {
        const result = spawnSync(
          path.join(repoRoot, "node_modules/.bin/turbo"),
          [
            "query",
            "affected",
            `--base=${base}`,
            "--packages",
            name,
            "--exit-code",
          ],
          { cwd: fixture, env, encoding: "utf8" },
        );
        assert.equal(
          result.status,
          expected,
          `${file}: ${name}: ${result.stdout} ${result.stderr}`,
        );
      }
    }
  });

  it("isolates fixture git and turbo from an inherited GIT_DIR", async (t) => {
    const canary = await mkdtemp(path.join(tmpdir(), "vercel-ignore-canary-"));
    t.onTestFinished(() => rm(canary, { recursive: true, force: true }));
    const cleanEnv = fixtureGitEnv();
    const git = (...args) =>
      execFileSync("git", args, {
        cwd: canary,
        env: cleanEnv,
        encoding: "utf8",
      }).trim();
    git("init", "-q");
    await writeFile(path.join(canary, "sentinel.txt"), "ok\n");
    git("add", "-f", ".");
    git("commit", "-qm", "sentinel");
    const beforeHead = git("rev-parse", "HEAD");
    const beforeCount = git("rev-list", "--all", "--count");

    const childEnv = { ...cleanEnv, GIT_DIR: path.join(canary, ".git") };
    // Run the nested Vitest as a standalone runner and check its pass count.
    const vitest = new URL(
      "vitest.mjs",
      import.meta.resolve("vitest/package.json"),
    );

    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(vitest),
        "run",
        "--testNamePattern=builds every app for root install configuration changes$",
        import.meta.filename,
      ],
      {
        cwd: repoRoot,
        env: childEnv,
        encoding: "utf8",
      },
    );

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(stripVTControlCharacters(result.stdout), /Tests\s+1 passed/);
    assert.equal(git("rev-parse", "HEAD"), beforeHead);
    assert.equal(git("rev-list", "--all", "--count"), beforeCount);
    assert.equal(git("status", "--porcelain"), "");
  });

  it("lets only a production deployment of a new commit skip its build", async () => {
    const { ignoreBase } = await import("../vercel-ignore.mjs");
    const production = {
      VERCEL_ENV: "production",
      VERCEL_GIT_PREVIOUS_SHA: "aaa",
      VERCEL_GIT_COMMIT_SHA: "bbb",
    };

    assert.equal(ignoreBase(production), "aaa");
    // `/deploy` previews build the PR head whatever the last preview held.
    assert.equal(ignoreBase({ ...production, VERCEL_ENV: "preview" }), null);
    assert.equal(
      ignoreBase({ ...production, VERCEL_GIT_PREVIOUS_SHA: undefined }),
      null,
    );
    // A redeploy of the last deployed commit must build.
    assert.equal(
      ignoreBase({ ...production, VERCEL_GIT_COMMIT_SHA: "aaa" }),
      null,
    );
  });

  it("skips every build of the frozen old Preprod projects", async () => {
    const { isFrozenProject } = await import("../vercel-ignore.mjs");

    for (const VERCEL_PROJECT_ID of [
      "prj_CSgdc8zCRyR5ZT1LH8VkDJBJTtff",
      "prj_DsK6SqWjSU47g7O3unja5h4jtxMk",
    ]) {
      assert.equal(isFrozenProject({ VERCEL_PROJECT_ID }), true);
    }
    assert.equal(isFrozenProject({ NETWORK: "Preprod" }), true);
    assert.equal(isFrozenProject({ NETWORK: "preprod" }), true);
    // Mainnet web and core, and a project with neither variable, build.
    assert.equal(
      isFrozenProject({
        VERCEL_PROJECT_ID: "prj_GrqmJbIxWe0I6aYiZHZC2hiJYLiH",
        NETWORK: "Mainnet",
      }),
      false,
    );
    assert.equal(isFrozenProject({}), false);

    // The script itself exits 0 (skip) before it asks turbo, also for a
    // redeploy and a preview, which `ignoreBase` would always build.
    for (const env of [
      { VERCEL_PROJECT_ID: "prj_DsK6SqWjSU47g7O3unja5h4jtxMk" },
      { NETWORK: "Preprod", VERCEL_ENV: "preview" },
    ]) {
      const result = spawnSync(
        process.execPath,
        [path.join(repoRoot, "scripts/ci/vercel-ignore.mjs"), "@sokosumi/core"],
        { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" },
      );
      assert.equal(result.status, 0, result.stderr);
    }
    // Mainnet with no previous SHA still builds (exit 1), as before.
    const mainnet = spawnSync(
      process.execPath,
      [path.join(repoRoot, "scripts/ci/vercel-ignore.mjs"), "@sokosumi/core"],
      {
        env: { PATH: process.env.PATH, NETWORK: "Mainnet" },
        encoding: "utf8",
      },
    );
    assert.equal(mainnet.status, 1);
  });

  it("runs turbo --filter=web and forces production only", async () => {
    const { turboBuildArgs } = await import(
      "../../../apps/web/scripts/vercel-build.mjs"
    );

    assert.deepEqual(turboBuildArgs({ VERCEL_ENV: "preview" }), [
      "run",
      "build",
      "--filter=web",
    ]);
    assert.deepEqual(turboBuildArgs({}), ["run", "build", "--filter=web"]);
    assert.deepEqual(turboBuildArgs({ VERCEL_ENV: "development" }), [
      "run",
      "build",
      "--filter=web",
    ]);
    assert.deepEqual(turboBuildArgs({ VERCEL_ENV: "production" }), [
      "run",
      "build",
      "--filter=web",
      "--force",
    ]);
  });
});
