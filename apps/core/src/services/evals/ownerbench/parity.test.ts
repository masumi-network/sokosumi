import { describe, expect, it } from "vitest";
import { journeyParity, type ParityReport } from "./parity";

const local = { adapter: "in-process", models: "chatgpt-plan" };
const deployed = { adapter: "sandbox", models: "gateway" };

type Repeat = {
  status: string;
  failed?: number[];
  runtime?: typeof local | null;
  judgeModel?: string | null;
  judgeMode?: "holistic" | "per-item";
  deterministicOnly?: boolean;
};

function report(cases: Record<string, Repeat[]>): ParityReport {
  return {
    cases: Object.entries(cases).map(([caseId, repeats]) => ({
      caseId,
      results: repeats.map(
        ({
          status,
          failed = [],
          runtime,
          judgeModel,
          judgeMode,
          deterministicOnly = false,
        }) => ({
          status,
          judgeModel: deterministicOnly
            ? null
            : judgeModel === undefined
              ? "claude-code:claude-opus-5-5"
              : judgeModel,
          output: {
            ...(runtime === null ? {} : { runtime: runtime ?? local }),
            ...(judgeMode ? { judgeMode } : {}),
            ...(deterministicOnly ? { totals: { turns: 0 } } : {}),
            steps: [0, 1, 2].map((index) => ({
              index,
              passed: !failed.includes(index + 1),
              ...(deterministicOnly ? { turnIds: [] } : {}),
            })),
          },
        }),
      ),
    })),
  };
}

const verdicts = (a: ParityReport, b: ParityReport) =>
  Object.fromEntries(
    journeyParity(a, b).map((row) => [row.caseId, row.verdict]),
  );

describe("journeyParity", () => {
  it("agrees only when two different runtimes fail the same steps", () => {
    expect(
      verdicts(
        report({
          "owner-same": [{ status: "FAILED", failed: [2] }],
          "owner-other-step": [{ status: "FAILED", failed: [2] }],
          "owner-pass-fail": [{ status: "PASSED" }],
        }),
        report({
          "owner-same": [{ status: "FAILED", failed: [2], runtime: deployed }],
          "owner-other-step": [
            { status: "FAILED", failed: [3], runtime: deployed },
          ],
          "owner-pass-fail": [
            { status: "FAILED", failed: [1], runtime: deployed },
          ],
        }),
      ),
    ).toEqual({
      "owner-same": "agree",
      "owner-other-step": "divergent",
      "owner-pass-fail": "divergent",
    });
  });

  it("leaves unverified what cannot show a runtime difference", () => {
    expect(
      verdicts(
        report({
          "owner-same-adapter": [{ status: "PASSED" }],
          "owner-no-runtime": [{ status: "PASSED", runtime: null }],
          "owner-unscored": [{ status: "ERROR" }],
          "owner-one-side": [{ status: "PASSED" }],
        }),
        report({
          "owner-same-adapter": [{ status: "PASSED" }],
          "owner-no-runtime": [{ status: "PASSED", runtime: deployed }],
          "owner-unscored": [{ status: "PASSED", runtime: deployed }],
        }),
      ),
    ).toEqual({
      "owner-same-adapter": "unverified",
      "owner-no-runtime": "unverified",
      "owner-unscored": "unverified",
      "owner-one-side": "unverified",
    });
  });

  it("compares every scored repeat, not the first", () => {
    const rows = journeyParity(
      report({
        "owner-a": [{ status: "PASSED" }, { status: "FAILED", failed: [2] }],
      }),
      report({
        "owner-a": [
          { status: "PASSED", runtime: deployed },
          { status: "PASSED", runtime: deployed },
        ],
      }),
    );
    expect(rows[0]?.verdict).toBe("divergent");
  });

  it("ignores cases that are not owner journeys", () => {
    expect(
      journeyParity(report({ "chat-post": [{ status: "PASSED" }] }), {
        cases: [],
      }),
    ).toEqual([]);
  });

  it("returns unverified when judge models or modes differ, or when a judged row lacks judgeModel", () => {
    const mismatchedModel = journeyParity(
      report({
        "owner-a": [
          {
            status: "PASSED",
            runtime: local,
            judgeModel: "claude-code:claude-opus-5-5",
          },
        ],
      }),
      report({
        "owner-a": [
          {
            status: "PASSED",
            runtime: deployed,
            judgeModel: "chatgpt-plan:gpt-6.2-astra",
          },
        ],
      }),
    );
    expect(mismatchedModel[0]).toMatchObject({
      verdict: "unverified",
      reason: expect.stringContaining(
        "different judge models (claude-code:claude-opus-5-5 vs chatgpt-plan:gpt-6.2-astra)",
      ),
    });

    const missingModel = journeyParity(
      report({
        "owner-a": [{ status: "PASSED", runtime: local, judgeModel: null }],
      }),
      report({
        "owner-a": [
          {
            status: "PASSED",
            runtime: deployed,
            judgeModel: "chatgpt-plan:gpt-6.2-astra",
          },
        ],
      }),
    );
    expect(missingModel[0]).toMatchObject({
      verdict: "unverified",
      reason: expect.stringContaining("missing judgeModel"),
    });

    const mismatchedMode = journeyParity(
      report({
        "owner-a": [
          { status: "PASSED", runtime: local, judgeMode: "holistic" },
        ],
      }),
      report({
        "owner-a": [
          { status: "PASSED", runtime: deployed, judgeMode: "per-item" },
        ],
      }),
    );
    expect(mismatchedMode[0]).toMatchObject({
      verdict: "unverified",
      reason: expect.stringContaining("different judges"),
    });

    // Rows proven deterministic-only (zero turns, no judge) remain comparable across adapters,
    // including saved zero-turn rows that carry a historical judgeMode: "per-item" marker.
    const deterministic = journeyParity(
      report({
        "owner-det": [
          {
            status: "FAILED",
            failed: [1],
            runtime: local,
            deterministicOnly: true,
            judgeMode: "per-item",
          },
        ],
      }),
      report({
        "owner-det": [
          {
            status: "FAILED",
            failed: [1],
            runtime: deployed,
            deterministicOnly: true,
            judgeMode: "per-item",
          },
        ],
      }),
    );
    expect(deterministic[0]?.verdict).toBe("agree");
  });
});
