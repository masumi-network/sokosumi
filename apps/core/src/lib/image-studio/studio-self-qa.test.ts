import { describe, expect, it, vi } from "vitest";
import {
  type StudioQaScore,
  type StudioQaState,
  selectStudioImage,
  studioSceneDirection,
} from "./studio-self-qa";

const first = { url: "original", width: 800, height: 1000 };
const second = { ...first, url: "remake" };
function grade(overall: number, composition = 4): StudioQaScore {
  const good = { score: 4, reason: "Exact copy" };
  return {
    model: "judge",
    costUsd: 0.01,
    latencyMs: 20,
    verdict: {
      overall,
      criteria: {
        composition: { score: composition, reason: "Correct the visible seam" },
        brief_adherence: good,
        product_fidelity: good,
        ad_effectiveness: good,
        brand_fit: good,
        text_quality: good,
      },
      issues: [],
      observations: {
        safe: true,
        logoPresent: null,
        garbledText: false,
        text: [],
      },
    },
  };
}
function lane() {
  let state: StudioQaState | undefined;
  const deps = {
    imageEstimateUsd: 0.15,
    checkpoint: vi.fn(async (value: StudioQaState) => {
      state = value;
    }),
    score: vi.fn(async (_url: string) => grade(4.5)),
    submit: vi.fn(async (_critique: string) => "internal-request"),
    poll: vi.fn(
      async (_id: string): Promise<typeof second | "pending"> => second,
    ),
  };
  return {
    deps,
    state: () => state,
    advance: () => selectStudioImage(first, state, deps),
  };
}
describe("Studio image QA settlement", () => {
  it("accepts a passing first render with no internal image spend", async () => {
    const l = lane();
    expect(await l.advance()).toEqual(first);
    expect(await l.advance()).toEqual(first);
    expect(l.deps.submit).not.toHaveBeenCalled();
    expect(l.state()?.estimatedCostUsd).toBeCloseTo(0.16);
  });
  it.each([
    [4.8, 2],
    [4, 1],
    [2, 1],
  ])(
    "retains the higher score after grading the single internal remake at %s",
    async (score, winner) => {
      const l = lane();
      l.deps.score
        .mockResolvedValueOnce(grade(4, 3))
        .mockResolvedValueOnce(grade(score));
      expect(await l.advance()).toBeNull();
      expect(l.deps.submit).toHaveBeenCalledWith("Correct the visible seam");
      expect(await l.advance()).toEqual(winner === 2 ? second : first);
      await l.advance();
      expect(l.deps.submit).toHaveBeenCalledTimes(1);
      expect(l.deps.score).toHaveBeenCalledTimes(2);
      expect(l.state()?.winner).toBe(winner);
      expect(l.state()?.estimatedCostUsd).toBeCloseTo(0.32);
    },
  );
  it("prefers a fix for mandatory copy geometry over the higher overall score", async () => {
    const l = lane();
    l.deps.score
      .mockResolvedValueOnce({
        ...grade(5),
        findings: [{ id: "headline_clearance", pass: false }],
      })
      .mockResolvedValueOnce({
        ...grade(4),
        findings: [{ id: "headline_clearance", pass: true }],
      });
    await l.advance();
    expect(l.deps.submit).toHaveBeenCalledWith(
      expect.stringContaining("whole headline"),
    );
    expect(await l.advance()).toEqual(second);
  });
  it("uses confirmed line count and size when the original had no readable geometry", async () => {
    const l = lane();
    l.deps.score
      .mockResolvedValueOnce({
        ...grade(4),
        findings: [
          { id: "headline_lines", pass: null },
          { id: "headline_height", pass: null },
          { id: "headline_clearance", pass: null },
        ],
      })
      .mockResolvedValueOnce({
        ...grade(4),
        findings: [
          { id: "headline_lines", pass: true },
          { id: "headline_height", pass: true },
          { id: "headline_clearance", pass: false },
        ],
      });
    await l.advance();
    expect(await l.advance()).toEqual(second);
  });
  it("requests a repair for weak brand fidelity even at a strong overall score", async () => {
    const l = lane();
    const score = grade(4.5);
    score.verdict.criteria.brand_fit = {
      score: 3,
      reason: "Match the saved palette in the setting.",
    };
    l.deps.score.mockResolvedValueOnce(score);
    await l.advance();
    expect(l.deps.submit).toHaveBeenCalledWith(
      score.verdict.criteria.brand_fit.reason,
    );
  });
  it("delivers the original when either judge is unavailable", async () => {
    const l = lane();
    l.deps.score.mockRejectedValueOnce(Error());
    expect(await l.advance()).toEqual(first);
    expect(l.deps.submit).not.toHaveBeenCalled();
    const r = lane();
    r.deps.score.mockResolvedValueOnce(grade(3)).mockRejectedValueOnce(Error());
    await r.advance();
    expect(await r.advance()).toEqual(first);
  });
  it("waits for the queued remake without another submission or grade", async () => {
    const l = lane();
    l.deps.score.mockResolvedValueOnce(grade(3));
    l.deps.poll.mockResolvedValueOnce("pending");
    await l.advance();
    expect(await l.advance()).toBeNull();
    expect(l.state()?.phase).toBe("waiting");
    expect(await l.advance()).toEqual(second);
    expect(l.deps.submit).toHaveBeenCalledTimes(1);
    expect(l.deps.score).toHaveBeenCalledTimes(2);
  });
  it("does not repeat an ambiguous submit after a worker crash", async () => {
    const l = lane();
    expect(
      await selectStudioImage(
        first,
        { phase: "submitting", startedAt: 0 },
        l.deps,
      ),
    ).toEqual(first);
    expect(l.deps.submit).not.toHaveBeenCalled();
  });
});

it("reserves full-width rows in portrait even when the planner omits lineLock", () => {
  const intent = { requiredLines: ["Cold Brew.", "Wide Awake!"] };
  expect(studioSceneDirection(intent, false, "", true)).toContain(
    "exactly two horizontal rows across the full width",
  );
  expect(studioSceneDirection(intent, false)).not.toContain(
    "exactly two horizontal rows",
  );
});
