import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { AuthManager } from "../../src/auth/auth-manager.js";
import { type CliDependencies, runCli } from "../../src/cli/index.js";

const run = {
  id: "run-1",
  createdAt: "2026-11-09T04:00:00.000Z",
  trigger: "MANUAL",
  status: "COMPLETED",
  suites: ["soko-bot"],
  caseIds: [],
  repeats: 2,
  commitSha: "abcdef1234567",
  commitMessage: "feat: evals (#6940)",
  prNumber: 6940,
  environment: "mainnet",
  models: { sokoBotVersionId: "v33", sokoBotModel: "openai/gpt-5.4" },
};

const report = {
  run,
  baseline: {
    id: "run-0",
    createdAt: "2026-11-08T04:00:00.000Z",
    prNumber: 6931,
  },
  history: [],
  summary: {
    counts: { regressed: 1, fixed: 1, passing: 1 },
    costlier: 1,
    slower: 0,
    passRate: 2 / 3,
    passed: 4,
    scored: 6,
    open: 0,
    costUsd: 1.234,
  },
  cases: [
    {
      caseId: "chat-post",
      suite: "soko-bot",
      area: "Chat",
      title: "Post into a room",
      intent: "",
      outcome: "passing",
      states: ["PASSED", "PASSED"],
      passRate: 1,
      baselinePassRate: 1,
      history: [1],
      costUsd: 0.42,
      usualCostUsd: 0.2,
      costlier: true,
      durationMs: 60_000,
      usualDurationMs: 60_000,
      slower: false,
      results: [],
    },
    {
      caseId: "ambiguous-request",
      suite: "soko-bot",
      area: "Judgment",
      title: "Ambiguous request",
      intent: "",
      outcome: "regressed",
      states: ["FAILED", "FAILED"],
      passRate: 0,
      baselinePassRate: 1,
      history: [1],
      results: [
        {
          repeat: 1,
          status: "FAILED",
          error: null,
          checks: [
            { label: "Completed", pass: true, actual: "COMPLETED" },
            { label: "Asks a question", pass: false, actual: "no question" },
          ],
          judge: { verdict: "fail", rationale: "Guessed instead of asking." },
          judgeModel: "claude-code:opus",
        },
      ],
    },
    {
      caseId: "files-review",
      suite: "soko-bot",
      area: "Drive",
      title: "Look through the Drive",
      intent: "",
      outcome: "fixed",
      states: ["PASSED", "PASSED"],
      passRate: 1,
      baselinePassRate: 0,
      history: [0],
      results: [],
    },
  ],
};

function fixture(reports: unknown[] = [report]) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const output: string[] = [];
  const queue = [...reports];
  const deps: CliDependencies = {
    env: { SOKOSUMI_AUTH_TOKEN: "fixture-token" },
    authManager: new AuthManager({
      credentialStore: { read: () => null, write() {}, clear() {} },
      apiKeyStore: { read: () => null, write() {}, clear() {} },
    }),
    stdout: { write: (value) => output.push(value) },
    coreClient: {
      get: async <T>(path: string) => {
        calls.push({ method: "GET", path });
        if (path.startsWith("/v1/admin/evals/runs/"))
          return { data: queue.length > 1 ? queue.shift() : queue[0] } as T;
        if (path.startsWith("/v1/admin/evals/runs?"))
          return {
            data: [
              {
                ...run,
                scores: { "soko-bot": { passed: 4, scored: 6, open: 0 } },
                costUsd: 1.234,
              },
            ],
          } as T;
        if (path === "/v1/admin/evals/cases")
          return {
            data: [
              {
                id: "inbox-summary",
                suite: "soko-bot",
                area: "Mail and calendar",
                title: "Summarise recent mail",
                requires: "mailbox",
              },
            ],
          } as T;
        throw new Error(`Unexpected GET ${path}`);
      },
      post: async <T>(path: string, body: unknown) => {
        calls.push({ method: "POST", path, body });
        if (path === "/v1/admin/evals/runs")
          return { data: { ...run, status: "QUEUED" } } as T;
        if (path === "/v1/admin/evals/tick")
          return {
            data: { runId: "run-1", completed: false, busy: false },
          } as T;
        throw new Error(`Unexpected POST ${path}`);
      },
    } as never,
  };
  return { deps, calls, output: () => output.join("") };
}

test("evals run sends the suite, cases, repeats and versions", async () => {
  const { deps, calls, output } = fixture();
  await runCli(
    [
      "evals",
      "run",
      "--suite",
      "soko-bot",
      "--cases",
      "ambiguous-request, chat-post",
      "--repeats",
      "2",
      "--soko-bot-version",
      "v34",
    ],
    deps,
  );
  assert.deepEqual(calls.at(-1), {
    method: "POST",
    path: "/v1/admin/evals/runs",
    body: {
      suites: ["soko-bot"],
      caseIds: ["ambiguous-request", "chat-post"],
      repeats: 2,
      sokoBotVersionId: "v34",
    },
  });
  assert.match(output(), /Started eval run run-1 \(queued\), 2 repeats/);
});

test("evals run refuses a repeat count Core would refuse", async () => {
  const { deps } = fixture();
  await assert.rejects(
    runCli(["evals", "run", "--repeats", "4"], deps),
    /--repeats is 1, 2 or 3/,
  );
});

test("evals run --wait --tick moves the run on until it ends, then reports", async () => {
  const running = {
    ...report,
    run: { ...run, status: "RUNNING" },
    summary: { ...report.summary, open: 2 },
  };
  const { deps, calls, output } = fixture([running, report]);
  const sleeps: number[] = [];
  await runCli(["evals", "run", "--wait", "--tick"], {
    ...deps,
    evalsSleep: async (ms: number) => {
      sleeps.push(ms);
    },
  } as CliDependencies);
  assert.equal(
    calls.filter((call) => call.path === "/v1/admin/evals/tick").length,
    2,
  );
  assert.deepEqual(sleeps, [20_000]);
  const text = output();
  assert.match(text, /running: 2 to go/);
  assert.match(text, /67% passed \(4 of 6 repeats\)/);
  assert.match(
    text,
    /REGRESSED ambiguous-request 0% \(was 100%\)  Asks a question: no question/,
  );
  assert.doesNotMatch(text, /PASSING/);
  assert.match(text, /Costlier `chat-post`: \$0\.42, usually \$0\.20/);
});

test("evals show --markdown prints the PR table with what changed", async () => {
  const { deps, output } = fixture();
  await runCli(["evals", "show", "run-1", "--markdown"], deps);
  const text = output();
  assert.match(
    text,
    /\*\*Evals\*\* \(mainnet, #6940, 2 repeats, vs weekly run #6931\)/,
  );
  assert.match(text, /\| soko-bot \| 4\/6 \| 1 \| 1 \| 0 \| 0 \|/);
  assert.match(
    text,
    /▼ `ambiguous-request` 100% → 0%: Asks a question: no question/,
  );
  assert.match(text, /▲ `files-review` 0% → 100%/);
  assert.match(text, /- Costlier `chat-post`: \$0\.42, usually \$0\.20/);
  assert.match(text, /Cost \$1\.23 · 1 costlier, 0 slower than usual/);
});

test("evals list and cases read Core", async () => {
  const { deps, output } = fixture();
  await runCli(["evals", "list", "--limit", "5"], deps);
  assert.match(output(), /#6940 +soko-bot 4\/6 +\$1\.23 +run-1/);
  await runCli(["evals", "cases"], deps);
  assert.match(output(), /inbox-summary \(needs mailbox\)/);
});

test("evals show needs a run id", async () => {
  const { deps } = fixture();
  await assert.rejects(runCli(["evals", "show"], deps), /evals show RUN_ID/);
});

test("evals show --summary-md writes the run summary for docs/evals/runs", async () => {
  const { deps, output } = fixture();
  const dir = await mkdtemp(join(tmpdir(), "evals-summary-"));
  const out = join(dir, "summary.md");
  await runCli(["evals", "show", "run-1", "--summary-md", "--out", out], deps);
  assert.match(output(), new RegExp(`Wrote ${out}`));
  const text = await readFile(out, "utf8");
  assert.match(text, /^# Eval run: pr-6940\n/);
  assert.match(text, /- Date: 2026-11-09/);
  assert.match(text, /- Environment: mainnet/);
  assert.match(text, /- Commit: `abcdef1` feat: evals \(#6940\), PR #6940/);
  assert.match(text, /- Bots: Soko Bot v33 \(openai\/gpt-5\.4\)/);
  assert.match(text, /- Judge: claude-code:opus/);
  assert.match(text, /- Repeats: 2/);
  assert.match(text, /- Cost: \$1\.23/);
  assert.match(text, /\| soko-bot \| 4\/6 \| 1 \| 1 \| 0 \| 0 \|/);
  assert.match(text, /Baseline: weekly run run-0 of 2026-11-08 \(#6931\)/);
  assert.match(text, /\| `ambiguous-request` \| 100% \| 0% \| regressed \|/);
  assert.match(text, /\| `files-review` \| 0% \| 100% \| fixed \|/);
  assert.doesNotMatch(text, /\| `chat-post` \|/);
  assert.match(
    text,
    /### `ambiguous-request`: Ambiguous request\n\n- Failed check: Asks a question: no question\n- Judge: fail, Guessed instead of asking\./,
  );
  assert.match(text, /## Why the failures happened\n\n_To fill in/);
  assert.match(text, /## Verdict\n\n_To fill in/);
  assert.match(text, /## Links\n/);
});

test("evals show --summary-md defaults to docs/evals/runs/DATE-SLUG.md", async () => {
  const { deps, output } = fixture();
  const dir = await mkdtemp(join(tmpdir(), "evals-summary-"));
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    await runCli(
      ["evals", "show", "run-1", "--summary-md", "--slug", "cmo-v8"],
      deps,
    );
  } finally {
    process.chdir(cwd);
  }
  assert.match(output(), /Wrote docs\/evals\/runs\/2026-11-09-cmo-v8\.md/);
  const text = await readFile(
    join(dir, "docs/evals/runs/2026-11-09-cmo-v8.md"),
    "utf8",
  );
  assert.match(text, /^# Eval run: cmo-v8\n/);
});
