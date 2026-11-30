import { describe, expect, it } from "vitest";
import type { ParityReport } from "./parity";
import { graduates, pairedVerdict, splitBarBySet, splitSet } from "./split-bar";

type Row = [status: string, steps: number];

/** One repeat per journey, priced and measured like a real run. */
function report(
  rows: Record<string, Row | Row[]>,
  runOverrides?: Partial<NonNullable<ParityReport["run"]>>,
): ParityReport {
  return {
    run: {
      environment: "mainnet",
      commitSha: "86e1bfd5f5",
      models: {
        sokoBotVersionId: "v39",
        cusoVersionId: "cmo-v26",
      },
      ...runOverrides,
    },
    cases: Object.entries(rows).map(([caseId, value]) => ({
      caseId,
      results: (Array.isArray(value[0])
        ? (value as Row[])
        : [value as Row]
      ).map(([status, steps]) => ({
        status,
        judgeModel: "claude-code:claude-opus-5-5",
        output: {
          score: { stepsPassed: steps },
          totals: {
            tokenTurns: 1,
            inputTokens: 100,
            inputTokensPerTurn: 100,
            pricedUsd: 0.0001,
          },
        },
      })),
    })),
  };
}

const ids = ["owner-a", "owner-b", "owner-c", "owner-d", "owner-e"];
const split = (
  baselines: ParityReport[],
  candidate: ParityReport,
  graduated?: string[],
) =>
  splitSet({
    baselines,
    candidate,
    ids,
    minimumRepeats: 1,
    requireRealJev: false,
    graduated,
  });

// a, b, c pass on both control runs; d passes once (flaky); e never.
const control = report({
  "owner-a": ["PASSED", 2],
  "owner-b": ["PASSED", 2],
  "owner-c": ["PASSED", 2],
  "owner-d": ["PASSED", 2],
  "owner-e": ["FAILED", 0],
});
const again = report({
  "owner-a": ["PASSED", 2],
  "owner-b": ["PASSED", 2],
  "owner-c": ["PASSED", 2],
  "owner-d": ["FAILED", 1],
  "owner-e": ["FAILED", 0],
});

describe("splitSet", () => {
  it("puts only journeys passed on every baseline repeat in the regression set", () => {
    const result = split([control, again], control);
    expect(result.regression.ids).toEqual(["owner-a", "owner-b", "owner-c"]);
    expect(result.regression.gates).toBe(true);
    expect(result.capability.ids).toEqual(["owner-d", "owner-e"]);
  });

  it("treats a flaky journey's flip as noise, where the old rule called it a regression", () => {
    const candidate = report({
      "owner-a": ["PASSED", 2],
      "owner-b": ["PASSED", 2],
      "owner-c": ["PASSED", 2],
      "owner-d": ["FAILED", 1],
      "owner-e": ["FAILED", 0],
    });
    const result = split([control, again], candidate);
    expect(result.capability.passes).toMatchObject({
      gain: -1,
      noise: 1,
      verdict: "no change",
    });
    expect(result.meetsSplit).toBe(true);
  });

  it("fails on a regression-set drop, named, whatever the capability gain", () => {
    const candidate = report({
      "owner-a": ["PASSED", 2],
      "owner-b": ["FAILED", 1],
      "owner-c": ["PASSED", 2],
      "owner-d": ["PASSED", 2],
      "owner-e": ["PASSED", 2],
    });
    const result = split([control, again], candidate);
    expect(result.regression.dropped).toEqual(["owner-b"]);
    // +1 against an A/A gap of 1 is no change, and it could not buy the drop.
    expect(result.capability.passes.verdict).toBe("no change");
    expect(result.meetsSplit).toBe(false);
  });

  it("calls a gain bigger than the A/A gap a gain, and a loss bigger than it a loss", () => {
    const better = report({
      "owner-a": ["PASSED", 2],
      "owner-b": ["PASSED", 2],
      "owner-c": ["PASSED", 2],
      "owner-d": ["PASSED", 2],
      "owner-e": ["PASSED", 2],
    });
    expect(split([control, again], better).capability.passes).toMatchObject({
      control: 1,
      candidate: 2,
      gain: 1,
      noise: 1,
      verdict: "no change",
    });
    const steady = split([control, control], better);
    expect(steady.capability.passes).toMatchObject({
      noise: 0,
      verdict: "gain",
    });
    const worse = report({
      "owner-a": ["PASSED", 2],
      "owner-b": ["PASSED", 2],
      "owner-c": ["PASSED", 2],
      "owner-d": ["FAILED", 0],
      "owner-e": ["FAILED", 0],
    });
    // With control twice, owner-d passed every baseline repeat: its failure
    // is a regression, not a capability loss.
    expect(split([control, control], worse).regression.dropped).toEqual([
      "owner-d",
    ]);
    expect(split([control, control], worse).meetsSplit).toBe(false);
  });

  it("shows a regression set under 3 journeys without gating on it", () => {
    const thin = report({
      "owner-a": ["PASSED", 2],
      "owner-b": ["FAILED", 0],
      "owner-c": ["FAILED", 0],
      "owner-d": ["FAILED", 0],
      "owner-e": ["FAILED", 0],
    });
    const candidate = report({
      "owner-a": ["FAILED", 2],
      "owner-b": ["PASSED", 2],
      "owner-c": ["FAILED", 0],
      "owner-d": ["FAILED", 0],
      "owner-e": ["FAILED", 0],
    });
    const result = split([thin, thin], candidate);
    expect(result.regression).toMatchObject({
      ids: ["owner-a"],
      gates: false,
      dropped: ["owner-a"],
    });
    expect(result.meetsSplit).toBe(true);
  });

  it("needs every repeat of a regression journey on the candidate", () => {
    const repeated = report({
      ...Object.fromEntries(
        ids.map((id) => [
          id,
          [
            ["PASSED", 2],
            ["PASSED", 2],
          ],
        ]),
      ),
    });
    const oneLost = report({
      ...Object.fromEntries(
        ids.map((id) => [
          id,
          [
            ["PASSED", 2],
            ["PASSED", 2],
          ],
        ]),
      ),
      "owner-a": [
        ["PASSED", 2],
        ["ERROR", 0],
      ],
    });
    const result = split([repeated], oneLost);
    expect(result.regression.incomplete).toEqual(["owner-a"]);
    expect(result.meetsSplit).toBe(false);
  });

  it("keeps a graduated journey in the regression set though the baseline failed it", () => {
    const result = split([control, again], control, ["owner-e"]);
    expect(result.regression.ids).toContain("owner-e");
    expect(result.regression.dropped).toEqual(["owner-e"]);
  });
});

describe("an incomplete A/A run", () => {
  it("can't hide a loss: a journey missing from control again fails the split", () => {
    // Codex: A/A missing owner-d, candidate loses owner-d's pass.
    const partial: ParityReport = {
      ...again,
      cases: again.cases.filter((evalCase) => evalCase.caseId !== "owner-d"),
    };
    const candidate = report({
      "owner-a": ["PASSED", 2],
      "owner-b": ["PASSED", 2],
      "owner-c": ["PASSED", 2],
      "owner-d": ["FAILED", 1],
      "owner-e": ["FAILED", 0],
    });
    const result = split([control, partial], candidate);
    expect(result.baselineIncomplete).toEqual(["owner-d"]);
    expect(result.meetsSplit).toBe(false);
  });

  it("needs the same repeat count on control and control again", () => {
    const twice = report({
      ...Object.fromEntries(
        ids.map((id) => [
          id,
          [
            ["PASSED", 2],
            ["PASSED", 2],
          ],
        ]),
      ),
    });
    const once = report({
      ...Object.fromEntries(ids.map((id) => [id, ["PASSED", 2]])),
    });
    expect(split([twice, once], twice).baselineIncomplete).toEqual(ids);
  });

  it("refuses an A/A run from another environment", () => {
    const elsewhere: ParityReport = {
      ...again,
      run: { ...again.run, environment: "local-chatgpt-plan" },
    };
    const result = splitBarBySet({
      baselines: [control, elsewhere],
      candidate: control,
      devJourneyIds: ids,
    });
    expect(result.aaProblem).not.toBeNull();
    expect(result.meetsBar).toBe(false);
  });

  it("refuses an A/A run from a different commit, Soko Bot version, or Cuso version, or missing identity metadata", () => {
    // Full dev + held-out fixture where owner-d is 1/2 on control (already in
    // the capability set), 0/2 on A/A, and 0/2 on candidate (a 1-pass loss).
    const holdoutIds = ["owner-holdout-a"];
    const holdoutPass: Row[] = [
      ["PASSED", 2],
      ["PASSED", 2],
      ["PASSED", 2],
    ];
    const baseControl = report({
      "owner-a": [
        ["PASSED", 2],
        ["PASSED", 2],
      ],
      "owner-b": [
        ["PASSED", 2],
        ["PASSED", 2],
      ],
      "owner-c": [
        ["PASSED", 2],
        ["PASSED", 2],
      ],
      "owner-d": [
        ["PASSED", 2],
        ["FAILED", 1],
      ],
      "owner-e": [
        ["FAILED", 0],
        ["FAILED", 0],
      ],
      "owner-holdout-a": holdoutPass,
    });
    const baseLoss = report({
      "owner-a": [
        ["PASSED", 2],
        ["PASSED", 2],
      ],
      "owner-b": [
        ["PASSED", 2],
        ["PASSED", 2],
      ],
      "owner-c": [
        ["PASSED", 2],
        ["PASSED", 2],
      ],
      "owner-d": [
        ["FAILED", 1],
        ["FAILED", 1],
      ],
      "owner-e": [
        ["FAILED", 0],
        ["FAILED", 0],
      ],
      "owner-holdout-a": holdoutPass,
    });

    // Control check: an A/A from the exact same commit and versions genuinely
    // covers the 1-pass capability difference as noise and passes the bar.
    const valid = splitBarBySet({
      baselines: [baseControl, baseLoss],
      candidate: baseLoss,
      devJourneyIds: ids,
      holdoutJourneyIds: holdoutIds,
    });
    expect(valid.aaProblem).toBeNull();
    expect(valid.dev.capability.passes).toMatchObject({
      gain: -1,
      noise: 1,
      verdict: "no change",
    });
    expect(valid.meetsBar).toBe(true);

    // Every mismatched or missing A/A identity must reject the A/A and keep
    // the 1-pass loss from being masked as "no change".
    const badRuns: [string, NonNullable<ParityReport["run"]>, RegExp][] = [
      [
        "different commitSha",
        {
          ...baseLoss.run,
          commitSha: "4166dfbc02",
        },
        /different commits/i,
      ],
      [
        "different sokoBotVersionId",
        {
          ...baseLoss.run,
          models: { sokoBotVersionId: "v40", cusoVersionId: "cmo-v26" },
        },
        /different Soko Bot versions/i,
      ],
      [
        "different cusoVersionId",
        {
          ...baseLoss.run,
          models: { sokoBotVersionId: "v39", cusoVersionId: "cmo-v27" },
        },
        /different Cuso versions/i,
      ],
      [
        "missing commitSha",
        {
          ...baseLoss.run,
          commitSha: null,
        },
        /commitSha/i,
      ],
      [
        "missing sokoBotVersionId",
        {
          ...baseLoss.run,
          models: { sokoBotVersionId: null, cusoVersionId: "cmo-v26" },
        },
        /sokoBotVersionId/i,
      ],
      [
        "missing cusoVersionId",
        {
          ...baseLoss.run,
          models: { sokoBotVersionId: "v39", cusoVersionId: null },
        },
        /cusoVersionId/i,
      ],
    ];

    for (const [label, run, pattern] of badRuns) {
      const badAa: ParityReport = { ...baseLoss, run };
      const result = splitBarBySet({
        baselines: [baseControl, badAa],
        candidate: baseLoss,
        devJourneyIds: ids,
        holdoutJourneyIds: holdoutIds,
      });
      expect(result.aaProblem, label).toMatch(pattern);
      expect(result.dev.capability.passes, label).toMatchObject({
        gain: -1,
        noise: null,
        verdict: "loss",
      });
      expect(result.dev.meetsSplit, label).toBe(false);
      expect(result.meetsBar, label).toBe(false);
    }

    // Missing metadata on control itself also fails closed when A/A is supplied.
    const noCommitControl: ParityReport = {
      ...baseControl,
      run: { ...baseControl.run, commitSha: undefined },
    };
    const missingControlResult = splitBarBySet({
      baselines: [noCommitControl, baseLoss],
      candidate: baseLoss,
      devJourneyIds: ids,
      holdoutJourneyIds: holdoutIds,
    });
    expect(missingControlResult.aaProblem).toMatch(/commitSha/i);
    expect(missingControlResult.meetsBar).toBe(false);
  });
});

describe("graduates", () => {
  it("graduates a capability journey passed on 3 or more kept repeats, every one", () => {
    const kept = [
      report({ "owner-d": ["PASSED", 2], "owner-e": ["PASSED", 2] }),
      report({ "owner-d": ["PASSED", 2], "owner-e": ["FAILED", 1] }),
      report({ "owner-d": ["PASSED", 2], "owner-e": ["PASSED", 2] }),
    ];
    expect(graduates(kept, ["owner-d", "owner-e"], false)).toEqual(["owner-d"]);
    expect(graduates(kept.slice(0, 2), ["owner-d"], false)).toEqual([]);
  });
});

describe("steps averaged over repeats", () => {
  it("reads equal steps as no change, not a float-remainder gain", () => {
    // 5/3 steps on both sides, summed in a different order: 2.2e-16 apart.
    const thirds = (y: number[], z: number[]) =>
      report({
        "owner-x": [0, 0, 0].map((value): Row => ["FAILED", value]),
        "owner-y": y.map((value): Row => ["FAILED", value]),
        "owner-z": z.map((value): Row => ["FAILED", value]),
      });
    const result = splitSet({
      baselines: [thirds([0, 0, 0], [2, 2, 1])],
      candidate: thirds([1, 0, 0], [2, 1, 1]),
      ids: ["owner-x", "owner-y", "owner-z"],
      minimumRepeats: 3,
      requireRealJev: false,
    });
    expect(result.capability.stepsPassed).toMatchObject({
      gain: 0,
      verdict: "no change",
    });
  });
});

describe("pairedVerdict", () => {
  it("reads a change within the A/A gap as no change, and without A/A any change counts", () => {
    expect(pairedVerdict(2, 2)).toBe("no change");
    expect(pairedVerdict(3, 2)).toBe("gain");
    expect(pairedVerdict(-3, 2)).toBe("loss");
    expect(pairedVerdict(1, null)).toBe("gain");
    expect(pairedVerdict(0, null)).toBe("no change");
  });
});

describe("splitBarBySet", () => {
  it("needs the held-out half and the old completeness and cost checks", () => {
    const result = splitBarBySet({
      baselines: [control, again],
      candidate: control,
      devJourneyIds: ids,
    });
    expect(result.dev.meetsSplit).toBe(true);
    expect(result.holdout).toBeNull();
    expect(result.meetsBar).toBe(false);
  });
});
