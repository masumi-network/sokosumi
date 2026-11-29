import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("local rejudge and plan adapter selection (unmocked env)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("ordinary local plan runs configure the in-process adapter before Core caches env", async () => {
    vi.resetModules();
    vi.stubEnv("SOKO_BOT_LOCAL_CHATGPT_PLAN", "1");
    vi.stubEnv("SOKO_BOT_PLAN_REAL_JEV", "1");
    vi.stubEnv("SOKO_BOT_RUNTIME_ADAPTER", undefined);
    vi.stubEnv("SOKO_BOT_EVALUATION_ALLOWANCE", undefined);
    vi.stubEnv("OWNERBENCH_HOLDOUT_FILE", undefined);
    vi.stubEnv("OWNERBENCH_SPLITS_FILE", undefined);
    vi.stubEnv(
      "DATABASE_URL",
      "postgres://localhost/sokosumi_codex_harness_review",
    );

    // Importing per-item-judge must not eagerly cache getEnv() ahead of adapter setup.
    const { ownerbenchJudgeMode } = await import("../per-item-judge");
    expect(ownerbenchJudgeMode()).toBe("holistic");
    process.env.SOKO_BOT_RUNTIME_ADAPTER = "in-process";
    const { effectiveSokoBotRuntimeAdapter } = await import(
      "@/lib/soko-bot/factory"
    );
    expect(effectiveSokoBotRuntimeAdapter()).toBe("in-process");

    // evals-local.mts must also set in-process before importing per-item-judge on ordinary runs.
    const cliSource = readFileSync(
      resolve(process.cwd(), "scripts/evals-local.mts"),
      "utf8",
    );
    const adapterIndex = cliSource.indexOf(
      'process.env.SOKO_BOT_RUNTIME_ADAPTER = "in-process";',
    );
    const ordinaryJudgeImportIndex = cliSource.indexOf(
      "const { ownerbenchJudgeMode } = await import(",
    );
    expect(adapterIndex).toBeGreaterThan(-1);
    expect(ordinaryJudgeImportIndex).toBeGreaterThan(adapterIndex);
  });

  it("selects claude-code even if env was cached before setting SOKO_BOT_JUDGE_RUNNER", async () => {
    vi.resetModules();
    vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", undefined);
    vi.stubEnv("SOKO_BOT_LOCAL_CHATGPT_PLAN", undefined);
    vi.stubEnv("OWNERBENCH_HOLDOUT_FILE", undefined);
    vi.stubEnv("OWNERBENCH_SPLITS_FILE", undefined);
    vi.stubEnv(
      "DATABASE_URL",
      "postgres://localhost/sokosumi_codex_harness_review",
    );

    const { ownerbenchJudgeMode } = await import("../per-item-judge");
    expect(ownerbenchJudgeMode("per-item")).toBe("per-item");

    process.env.SOKO_BOT_JUDGE_RUNNER = "claude-code";
    const { sokoBotJudgeRunner } = await import(
      "@/services/soko-bot-lab-judge.service"
    );
    expect(sokoBotJudgeRunner()).toBe("claude-code");
  });

  it("fails closed in rejudgeEvalRunReport if runner resolves to gateway", async () => {
    vi.resetModules();
    vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", "gateway");
    vi.stubEnv("SOKO_BOT_LOCAL_CHATGPT_PLAN", undefined);
    vi.stubEnv(
      "DATABASE_URL",
      "postgres://localhost/sokosumi_codex_harness_review",
    );

    const { OWNER_JOURNEYS } = await import("../journeys");
    const { rejudgeEvalRunReport } = await import("../per-item-judge");
    const devJourney = OWNER_JOURNEYS[2]!;
    await expect(
      rejudgeEvalRunReport({
        report: {
          run: { id: "run-gw" },
          cases: [
            {
              caseId: devJourney.id,
              states: ["PASSED"],
              passRate: 1,
              results: [
                {
                  id: "r1",
                  caseId: devJourney.id,
                  repeat: 1,
                  status: "PASSED",
                  turnId: "t1",
                  checks: [{ pass: true }],
                  judge: { verdict: "pass" },
                  judgeModel: "old",
                  output: {
                    steps: [{ kind: "owner", label: "ask", turnIds: ["t1"] }],
                  },
                  error: null,
                  durationMs: 50,
                },
              ],
            },
          ],
        },
        journeys: [devJourney],
      }),
    ).rejects.toThrow("refuses the paid AI Gateway");
  });

  it("fails closed in classifyEvalRunFailures if runner resolves to gateway", async () => {
    vi.resetModules();
    vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", "gateway");
    vi.stubEnv("SOKO_BOT_LOCAL_CHATGPT_PLAN", undefined);
    vi.stubEnv(
      "DATABASE_URL",
      "postgres://localhost/sokosumi_codex_harness_review",
    );

    const { classifyEvalRunFailures } = await import("../first-cause");
    await expect(
      classifyEvalRunFailures({
        report: {
          run: { id: "run-gw" },
          cases: [
            {
              caseId: "owner-a",
              states: ["FAILED"],
              passRate: 0,
              results: [
                {
                  id: "r1",
                  caseId: "owner-a",
                  repeat: 1,
                  status: "FAILED",
                  turnId: "t1",
                  checks: [],
                  judge: null,
                  judgeModel: null,
                  output: {},
                  error: null,
                  durationMs: 50,
                },
              ],
            },
          ],
        },
      }),
    ).rejects.toThrow("refuses the paid AI Gateway");

    // Also fails closed for runner="chatgpt-plan" when SOKO_BOT_LOCAL_CHATGPT_PLAN is off.
    await expect(
      classifyEvalRunFailures({
        runner: "chatgpt-plan",
        report: {
          run: { id: "run-gw" },
          cases: [],
        },
      }),
    ).rejects.toThrow("refuses the paid AI Gateway");

    // evals-local.mts must configure the local runner before dynamic imports for --triage.
    const cliSource = readFileSync(
      resolve(process.cwd(), "scripts/evals-local.mts"),
      "utf8",
    );
    const triageEnvIdx = cliSource.indexOf(
      "if (values.triage !== undefined) {",
    );
    const triageRunIdx = cliSource.indexOf(
      "await assertClaudeCodeJudgeAvailable()",
      triageEnvIdx,
    );
    const triagePlanJevOffIdx = cliSource.indexOf(
      'process.env.SOKO_BOT_PLAN_REAL_JEV = "0";',
      triageEnvIdx,
    );
    expect(triageEnvIdx).toBeGreaterThan(-1);
    expect(triageRunIdx).toBeGreaterThan(triageEnvIdx);
    expect(triagePlanJevOffIdx).toBeGreaterThan(triageEnvIdx);
    expect(triagePlanJevOffIdx).toBeLessThan(triageRunIdx);
  });

  it("rejects empty and whitespace-only --triage run IDs before importing or starting live evals", async () => {
    const createEvalRunMock = vi.fn();
    const tickEvalRunsMock = vi.fn();
    const savedArgv = process.argv;
    vi.doMock("@/services/evals/eval-runs.service", () => ({
      createEvalRun: createEvalRunMock,
      tickEvalRuns: tickEvalRunsMock,
      getEvalRunReport: vi.fn(),
    }));
    try {
      for (const blankId of ["", "   "]) {
        vi.resetModules();
        vi.stubEnv("SOKO_BOT_LOCAL_CHATGPT_PLAN", undefined);
        vi.stubEnv("SOKO_BOT_JUDGE_RUNNER", undefined);
        process.argv = [
          "node",
          "evals-local.mts",
          "--triage",
          blankId,
          "--json-out",
          "/tmp/b9-never.json",
        ];
        const cliPath = resolve(process.cwd(), "scripts/evals-local.mts");
        await expect(import(/* @vite-ignore */ cliPath)).rejects.toThrow(
          "--triage requires a non-empty RUN_ID",
        );
      }
      expect(createEvalRunMock).not.toHaveBeenCalled();
      expect(tickEvalRunsMock).not.toHaveBeenCalled();
    } finally {
      process.argv = savedArgv;
      vi.doUnmock("@/services/evals/eval-runs.service");
    }
  });
});
