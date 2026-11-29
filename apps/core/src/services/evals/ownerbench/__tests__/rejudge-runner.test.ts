import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

  it("selects claude-code or chatgpt-plan even if env was cached before setting SOKO_BOT_JUDGE_RUNNER", async () => {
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
    const { sokoBotJudgeModel, sokoBotJudgeRunner } = await import(
      "@/services/soko-bot-lab-judge.service"
    );
    expect(sokoBotJudgeRunner()).toBe("claude-code");

    process.env.SOKO_BOT_JUDGE_RUNNER = "chatgpt-plan";
    expect(sokoBotJudgeRunner()).toBe("chatgpt-plan");
    expect(sokoBotJudgeModel()).toMatch(/^chatgpt-plan:/);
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

  it("rejects empty or whitespace-only --rejudge and --report IDs before loading eval-runs.service", () => {
    const tsxBin = resolve(process.cwd(), "node_modules/.bin/tsx");
    for (const args of [
      ["scripts/evals-local.mts", "--rejudge", "", "--json-out", "/tmp/x.json"],
      [
        "scripts/evals-local.mts",
        "--rejudge",
        "   ",
        "--json-out",
        "/tmp/x.json",
      ],
      ["scripts/evals-local.mts", "--report", "", "--json-out", "/tmp/x.json"],
    ]) {
      let stderr = "";
      let status: number | null = 0;
      try {
        execFileSync(tsxBin, args, {
          cwd: process.cwd(),
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            DATABASE_URL: "postgres://invalid-host-must-not-connect/none",
          },
        });
      } catch (error) {
        const err = error as { status?: number | null; stderr?: string };
        status = err.status ?? 1;
        stderr = err.stderr ?? "";
      }
      expect(status).not.toBe(0);
      expect(stderr).toContain("requires a non-empty RUN_ID");
    }
  });

  it("suppresses positive per-set and parity verdicts in CLI scripts when judge models differ", async () => {
    const { OWNER_JOURNEYS } = await import("../journeys");
    const dir = mkdtempSync(join(tmpdir(), "judge-mismatch-cli-"));
    const makeReport = (
      adapter: string,
      models: string,
      judgeModel: string,
    ) => ({
      run: { environment: "mainnet", status: "COMPLETED" },
      cases: OWNER_JOURNEYS.map((journey) => ({
        caseId: journey.id,
        results: [
          {
            status: "PASSED",
            judgeModel,
            output: {
              runtime: { adapter, models },
              judgeMode: "per-item",
              score: { stepsPassed: 1 },
              steps: [{ index: 0, passed: true, turnIds: ["t1"] }],
              totals: {
                turns: 1,
                tokenTurns: 1,
                inputTokens: 100,
                inputTokensPerTurn: 100,
              },
            },
          },
        ],
      })),
    });
    const aPath = join(dir, "claude.json");
    const bPath = join(dir, "astra.json");
    writeFileSync(
      aPath,
      JSON.stringify(
        makeReport("in-process", "chatgpt-plan", "claude-code:claude-opus-5-5"),
      ),
    );
    writeFileSync(
      bPath,
      JSON.stringify(
        makeReport("sandbox", "gateway", "chatgpt-plan:gpt-6.2-astra"),
      ),
    );

    const tsxBin = resolve(process.cwd(), "node_modules/.bin/tsx");
    const parityOut = execFileSync(
      tsxBin,
      ["scripts/ownerbench-parity.mts", aPath, bPath],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    expect(parityOut).toContain("0 of 18 journeys agree across runtimes");
    expect(parityOut).toContain("different judge models");

    const compareOut = execFileSync(
      tsxBin,
      ["scripts/ownerbench-compare.mts", aPath, bPath],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    expect(compareOut).not.toContain("Bar met on this set.");
    expect(compareOut).toContain("Not comparable");
    expect(compareOut).toContain("Benchmark bar NOT met.");
  });
});
