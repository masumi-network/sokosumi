import type { EvalRun } from "@sokosumi/database";
import { describe, expect, it } from "vitest";
import { toEvalRunDto } from "@/routes/v1/admin/evals/helpers";
import { evalRunSchema } from "@/schemas/eval.schema";
import { journeyParity, type ParityReport } from "./parity";

const local = { adapter: "in-process", models: "chatgpt-plan" };
const deployed = { adapter: "sandbox", models: "gateway" };

type Repeat = {
  repeat?: number | null;
  status: string;
  failed?: number[];
  runtime?: typeof local | null;
  judgeModel?: string | null;
  judgeMode?: "holistic" | "per-item";
  deterministicOnly?: boolean;
};

function report(
  cases: Record<string, Repeat[]>,
  run?: ParityReport["run"],
): ParityReport {
  return {
    ...(run ? { run } : {}),
    cases: Object.entries(cases).map(([caseId, repeats]) => ({
      caseId,
      results: repeats.map(
        (
          {
            repeat,
            status,
            failed = [],
            runtime,
            judgeModel,
            judgeMode,
            deterministicOnly = false,
          },
          idx,
        ) => ({
          ...(repeat === null ? {} : { repeat: repeat ?? idx + 1 }),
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

  it("returns unverified when wording modes differ across runtimes, and agrees when both use variants", () => {
    const threeLocal: Repeat[] = [
      { status: "PASSED" },
      { status: "PASSED" },
      { status: "PASSED" },
    ];
    const threeDeployed: Repeat[] = [
      { status: "PASSED", runtime: deployed },
      { status: "PASSED", runtime: deployed },
      { status: "PASSED", runtime: deployed },
    ];
    const mismatched = journeyParity(
      report({ "owner-a": threeLocal }, { models: { wordingVariants: false } }),
      report(
        { "owner-a": threeDeployed },
        { models: { wordingVariants: true } },
      ),
    );
    expect(mismatched[0]).toMatchObject({
      caseId: "owner-a",
      verdict: "unverified",
      reason: "different wordings (same words vs wording variants)",
    });

    const bothVariants = journeyParity(
      report({ "owner-a": threeLocal }, { models: { wordingVariants: true } }),
      report(
        { "owner-a": threeDeployed },
        { models: { wordingVariants: true } },
      ),
    );
    expect(bothVariants[0]?.verdict).toBe("agree");
  });

  it("preserves wordingVariants boolean through API serialization and rejects explicit null exports as unverified", () => {
    const now = new Date("2026-11-29T00:00:00.000Z");
    const dbRun: EvalRun = {
      id: "run_variants_1",
      createdAt: now,
      startedAt: now,
      finishedAt: now,
      trigger: "MANUAL",
      status: "COMPLETED",
      suites: ["soko-bot"],
      caseIds: ["owner-a"],
      repeats: 3,
      commitSha: "abc1234",
      commitMessage: "test",
      prNumber: 8611,
      environment: "preprod",
      label: null,
      startedByUserId: "user_1",
      models: {
        sokoBotVersionId: "v40",
        wordingVariants: true,
        ignoredObject: { nested: 1 },
      },
    };
    const serialized = evalRunSchema.parse(toEvalRunDto(dbRun));
    expect(serialized.models.wordingVariants).toBe(true);
    expect(serialized.models.sokoBotVersionId).toBe("v40");
    expect(serialized.models.ignoredObject).toBeNull();

    const threeLocal: Repeat[] = [
      { status: "PASSED" },
      { status: "PASSED" },
      { status: "PASSED" },
    ];
    const threeDeployed: Repeat[] = [
      { status: "PASSED", runtime: deployed },
      { status: "PASSED", runtime: deployed },
      { status: "PASSED", runtime: deployed },
    ];
    const exportedVariants = report(
      { "owner-a": threeDeployed },
      { models: serialized.models },
    );

    // Local original wording vs API-exported variants -> unverified.
    expect(
      journeyParity(
        report(
          { "owner-a": threeLocal },
          { models: { sokoBotVersionId: "v40" } },
        ),
        exportedVariants,
      )[0],
    ).toMatchObject({
      verdict: "unverified",
      reason: "different wordings (same words vs wording variants)",
    });

    // Local variants vs API-exported variants -> agree.
    expect(
      journeyParity(
        report(
          { "owner-a": threeLocal },
          { models: { wordingVariants: true } },
        ),
        exportedVariants,
      )[0]?.verdict,
    ).toBe("agree");

    // Older API export with explicit null flag -> unverified against both modes.
    const olderNullExport = report(
      { "owner-a": threeDeployed },
      { models: { sokoBotVersionId: "v40", wordingVariants: null } },
    );
    expect(
      journeyParity(
        report(
          { "owner-a": threeLocal },
          { models: { wordingVariants: false } },
        ),
        olderNullExport,
      )[0],
    ).toMatchObject({
      verdict: "unverified",
      reason: "wording mode unknown (same words vs unknown)",
    });
    expect(
      journeyParity(
        report(
          { "owner-a": threeLocal },
          { models: { wordingVariants: true } },
        ),
        olderNullExport,
      )[0],
    ).toMatchObject({
      verdict: "unverified",
      reason: "wording mode unknown (wording variants vs unknown)",
    });

    // Legacy report without the wordingVariants key still matches original wording.
    expect(
      journeyParity(
        report(
          { "owner-a": threeLocal },
          { models: { sokoBotVersionId: "v39" } },
        ),
        report(
          { "owner-a": threeDeployed },
          { models: { sokoBotVersionId: "v39", wordingVariants: false } },
        ),
      )[0]?.verdict,
    ).toBe("agree");
  });

  it("groups dev wording-variant outcomes by wording (repeat - 1) % 3 and marks missing repeat unverified", () => {
    // Local failed repeat 2 (w1) step 1; sandbox failed repeat 1 (w0) step 1 -> divergent.
    const movedWording = journeyParity(
      report(
        {
          "owner-a": [
            { repeat: 1, status: "PASSED" },
            { repeat: 2, status: "FAILED", failed: [1] },
            { repeat: 3, status: "PASSED" },
          ],
        },
        { models: { wordingVariants: true } },
      ),
      report(
        {
          "owner-a": [
            { repeat: 1, status: "FAILED", failed: [1], runtime: deployed },
            { repeat: 2, status: "PASSED", runtime: deployed },
            { repeat: 3, status: "PASSED", runtime: deployed },
          ],
        },
        { models: { wordingVariants: true } },
      ),
    );
    expect(movedWording[0]?.verdict).toBe("divergent");
    expect(movedWording[0]?.reason).toContain("w1: FAILED at 1");
    expect(movedWording[0]?.reason).toContain("w0: FAILED at 1");

    // Both runtimes failed the same wording (repeat 2 -> w1, step 1) -> agree.
    const sameWording = journeyParity(
      report(
        {
          "owner-a": [
            { repeat: 1, status: "PASSED" },
            { repeat: 2, status: "FAILED", failed: [1] },
            { repeat: 3, status: "PASSED" },
          ],
        },
        { models: { wordingVariants: true } },
      ),
      report(
        {
          "owner-a": [
            { repeat: 1, status: "PASSED", runtime: deployed },
            { repeat: 2, status: "FAILED", failed: [1], runtime: deployed },
            { repeat: 3, status: "PASSED", runtime: deployed },
          ],
        },
        { models: { wordingVariants: true } },
      ),
    );
    expect(sameWording[0]?.verdict).toBe("agree");

    // Missing repeat number on a dev variant run -> unverified.
    const missingRepeat = journeyParity(
      report(
        {
          "owner-a": [
            { repeat: null, status: "PASSED" },
            { repeat: null, status: "FAILED", failed: [1] },
            { repeat: null, status: "PASSED" },
          ],
        },
        { models: { wordingVariants: true } },
      ),
      report(
        {
          "owner-a": [
            { repeat: 1, status: "PASSED", runtime: deployed },
            { repeat: 2, status: "FAILED", failed: [1], runtime: deployed },
            { repeat: 3, status: "PASSED", runtime: deployed },
          ],
        },
        { models: { wordingVariants: true } },
      ),
    );
    expect(missingRepeat[0]).toMatchObject({
      verdict: "unverified",
      reason: "repeat number not recorded for wording variants",
    });

    // Held-out journeys have no wording variants and stay order-independent.
    const holdoutVariants = journeyParity(
      report(
        {
          "owner-holdout-a": [
            { repeat: 1, status: "PASSED" },
            { repeat: 2, status: "FAILED", failed: [1] },
          ],
        },
        { models: { wordingVariants: true } },
      ),
      report(
        {
          "owner-holdout-a": [
            { repeat: 1, status: "FAILED", failed: [1], runtime: deployed },
            { repeat: 2, status: "PASSED", runtime: deployed },
          ],
        },
        { models: { wordingVariants: true } },
      ),
    );
    expect(holdoutVariants[0]?.verdict).toBe("agree");
  });

  it("returns unverified when any requested dev wording lacks a scored result on either runtime", () => {
    // Both runtimes passed the original wording (repeat 1) and errored on both variants -> unverified (not agree).
    const bothErroredVariants = journeyParity(
      report(
        {
          "owner-a": [
            { repeat: 1, status: "PASSED" },
            { repeat: 2, status: "ERROR" },
            { repeat: 3, status: "ERROR" },
          ],
        },
        { status: "COMPLETED", repeats: 3, models: { wordingVariants: true } },
      ),
      report(
        {
          "owner-a": [
            { repeat: 1, status: "PASSED", runtime: deployed },
            { repeat: 2, status: "ERROR", runtime: deployed },
            { repeat: 3, status: "ERROR", runtime: deployed },
          ],
        },
        { status: "COMPLETED", repeats: 3, models: { wordingVariants: true } },
      ),
    );
    expect(bothErroredVariants[0]?.verdict).toBe("unverified");
    expect(bothErroredVariants[0]?.reason).toContain("w1,w2");

    // One runtime passed all three, the other passed two and errored on the third -> unverified (not divergent).
    const oneMissingThird = journeyParity(
      report(
        {
          "owner-a": [
            { repeat: 1, status: "PASSED" },
            { repeat: 2, status: "PASSED" },
            { repeat: 3, status: "PASSED" },
          ],
        },
        { status: "COMPLETED", repeats: 3, models: { wordingVariants: true } },
      ),
      report(
        {
          "owner-a": [
            { repeat: 1, status: "PASSED", runtime: deployed },
            { repeat: 2, status: "PASSED", runtime: deployed },
            { repeat: 3, status: "ERROR", runtime: deployed },
          ],
        },
        { status: "COMPLETED", repeats: 3, models: { wordingVariants: true } },
      ),
    );
    expect(oneMissingThird[0]?.verdict).toBe("unverified");
    expect(oneMissingThird[0]?.reason).toContain("sandbox/gateway missing w2");

    // Even when run.repeats is omitted, incomplete dev variant coverage stays unverified.
    const omittedRepeatsPartial = journeyParity(
      report(
        {
          "owner-a": [{ repeat: 1, status: "PASSED" }],
        },
        { models: { wordingVariants: true } },
      ),
      report(
        {
          "owner-a": [{ repeat: 1, status: "PASSED", runtime: deployed }],
        },
        { models: { wordingVariants: true } },
      ),
    );
    expect(omittedRepeatsPartial[0]?.verdict).toBe("unverified");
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
