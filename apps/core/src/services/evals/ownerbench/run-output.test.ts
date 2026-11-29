import { describe, expect, it } from "vitest";
import { runOutputLines } from "./run-output";

const row = (
  caseId: string,
  repeat: number,
  status: string,
  error?: string,
) => ({
  caseId,
  repeat,
  status,
  durationMs: 1_000,
  error: error ?? null,
  output: {},
});

describe("evals:local's finished-run lines", () => {
  it("prints dev cases per case and the held-out set as counts only", () => {
    const lines = runOutputLines([
      row("owner-a", 1, "PASSED"),
      row("owner-holdout-x", 1, "PASSED"),
      row("owner-holdout-x", 2, "ERROR", "secret detail"),
      row("owner-holdout-y", 1, "FAILED", "another detail"),
    ]);
    expect(lines).toEqual([
      "owner-a\tr1\tPASSED\t1s\t\t",
      "Held-out set: 2 journeys, 3 repeats: 1 passed, 1 failed, 1 did not score (incomplete). Per-case results are only in the --json-out file.",
    ]);
    expect(lines.join("\n")).not.toMatch(/owner-holdout|detail/);
  });

  it("prints no held-out line without held-out cases", () => {
    expect(runOutputLines([row("owner-a", 1, "FAILED", "why")])).toEqual([
      "owner-a\tr1\tFAILED\t1s\t\twhy",
    ]);
  });

  it("prints first-cause column for dev cases and aggregate-only held-out cause totals", () => {
    const lines = runOutputLines([
      {
        ...row("owner-a", 1, "FAILED"),
        output: {
          firstCause: {
            cause: "tool_contract",
            confidence: 0.9,
            stepIndex: 1,
            toolCall: "preview_result",
            reason: "no card kind",
            model: "claude-code:claude-opus-5-5",
            classifiedAt: "2026-11-28T21:00:00.000Z",
          },
        },
      },
      {
        ...row("owner-holdout-secret", 1, "FAILED"),
        output: {
          firstCause: {
            cause: "ask_policy",
            confidence: 0.85,
            stepIndex: 2,
            toolCall: "secret_tool",
            reason: "secret holdout rationale",
            model: "claude-code:claude-opus-5-5",
            classifiedAt: "2026-11-28T21:00:00.000Z",
          },
        },
      },
    ]);
    expect(lines).toEqual([
      "owner-a\tr1\tFAILED\t1s\t\t\tcause:tool_contract (s1 preview_result)",
      "Held-out set: 1 journeys, 1 repeats: 0 passed, 1 failed, 0 did not score (complete). First causes (triage only): ask_policy 1. Per-case results are only in the --json-out file.",
    ]);
    expect(lines.join("\n")).not.toMatch(
      /owner-holdout-secret|secret_tool|secret holdout rationale/,
    );
  });

  it("prints cause:error on dev classifier failures and marks held-out incomplete without leaking details", () => {
    const lines = runOutputLines([
      {
        ...row("owner-a", 1, "FAILED"),
        output: {
          firstCauseError: {
            message: "timed out",
            failedAt: "2026-11-29T00:00:00.000Z",
          },
        },
      },
      {
        ...row("owner-holdout-secret", 1, "FAILED"),
        output: {
          firstCauseError: {
            message: "secret timeout detail",
            failedAt: "2026-11-29T00:00:00.000Z",
          },
        },
      },
    ]);
    expect(lines).toEqual([
      "owner-a\tr1\tFAILED\t1s\t\t\tcause:error",
      "Held-out set: 1 journeys, 1 repeats: 0 passed, 1 failed, 0 did not score (complete). First causes (triage only): 1 failed to classify (incomplete). Per-case results are only in the --json-out file.",
    ]);
    expect(lines.join("\n")).not.toMatch(
      /owner-holdout-secret|secret timeout detail/,
    );
  });
});
