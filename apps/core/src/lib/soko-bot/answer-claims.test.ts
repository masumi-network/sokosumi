import { beforeEach, describe, expect, it, vi } from "vitest";

const { evaluateMock } = vi.hoisted(() => ({ evaluateMock: vi.fn() }));
vi.mock("ai", () => ({
  experimental_evaluate: evaluateMock,
  gateway: { evaluationModel: vi.fn() },
}));

import { expectCoreLogWhys } from "@/test/core-log";
import {
  CLAIM_PRUNE_MAX_CALLS,
  claimsAction,
  claimsActionBySentence,
  createClaimCheckBudget,
  withClaimCheckBudget,
} from "./answer-claims";

describe("claimsAction", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    [0.9, true],
    [0.5, true],
    [0.1, false],
  ])(
    "treats a claim probability of %s as a claim: %s",
    async (probability, claim) => {
      evaluateMock.mockResolvedValue({
        answers: { claimsAction: { probability } },
      });
      await expect(claimsAction("I posted it.")).resolves.toBe(claim);
    },
  );

  it("keeps the owner's writing request separate from receipts in whole and sentence checks", async () => {
    const request = "can u turn this into a more linkedin style post pls";
    const copy =
      "I gave GPT 6.3 access to Fal, Google AI Studio, and ElevenLabs to make a CMO.XYZ ad.";
    evaluateMock
      .mockResolvedValueOnce({
        answers: { claimsAction: { probability: 0.01 } },
      })
      .mockResolvedValueOnce({
        answers: { s0: { probability: 0.01 }, s1: { probability: 0.95 } },
      });
    expect(await claimsAction(copy, [], undefined, request)).toBe(false);
    expect(
      await claimsActionBySentence(
        [copy, "I published it."],
        [],
        undefined,
        request,
      ),
    ).toEqual([false, true]);
    for (const [call] of evaluateMock.mock.calls) {
      expect(call.state).toMatchObject({
        ownerRequest: request,
        confirmedChanges: [],
      });
      for (const question of Object.values(call.questions)) {
        expect(question).toMatchObject({
          instructions: expect.stringContaining("Inline drafts"),
        });
        expect(question).toMatchObject({
          instructions: expect.stringContaining(
            "Reporting existing state read from the calendar",
          ),
        });
      }
    }
  });
  it("gives Jev the changes the turn's receipts confirm", async () => {
    evaluateMock.mockResolvedValue({
      answers: { claimsAction: { probability: 0.1 } },
    });
    await claimsAction("I updated memory.", ["Updated memory"]);
    expect(evaluateMock.mock.calls[0][0].state).toEqual({
      reply: "I updated memory.",
      confirmedChanges: ["Updated memory"],
    });
    expect(
      evaluateMock.mock.calls[0][0].questions.claimsAction.instructions,
    ).toContain("scheduled or updated a check-in, schedule, or reminder");
    expect(
      evaluateMock.mock.calls[0][0].questions.claimsAction.instructions,
    ).toContain("Reporting existing state read from the calendar");
    expect(
      evaluateMock.mock.calls[0][0].questions.claimsAction.instructions,
    ).toContain("timing, timezone, status, or updated prompt/scope");
  });

  it("instructs Jev to allow confirmed ready media while keeping Started image strict", async () => {
    evaluateMock.mockResolvedValue({
      answers: { claimsAction: { probability: 0.05 } },
    });
    await expect(
      claimsAction("Your hero image is ready and saved to your Files.", [
        "Generated image (ready in Content Studio; saved to Files)",
      ]),
    ).resolves.toBe(false);
    const call = evaluateMock.mock.calls[0][0];
    expect(call.state).toEqual({
      reply: "Your hero image is ready and saved to your Files.",
      confirmedChanges: [
        "Generated image (ready in Content Studio; saved to Files)",
      ],
    });
    expect(call.questions.claimsAction.instructions).toContain(
      "confirmed ready image or video",
    );
    expect(call.questions.claimsAction.instructions).toContain(
      "only lists Started image or Started video (not ready)",
    );

    evaluateMock.mockResolvedValueOnce({
      answers: { claimsAction: { probability: 0.9 } },
    });
    await expect(
      claimsAction("Your hero image is ready and saved to your Files.", [
        "Started image",
      ]),
    ).resolves.toBe(true);
  });

  it("reports a failed or malformed check as unchecked", async () => {
    expectCoreLogWhys(
      "warn",
      "Could not check a Soko Bot reply for unconfirmed claims",
      [
        "Jev, the judging model, failed or timed out",
        "Jev, the judging model, failed or timed out",
      ],
    );
    evaluateMock
      .mockRejectedValueOnce(new Error("timeout"))
      .mockRejectedValueOnce(new Error("timeout"));
    await expect(claimsAction("Here is the draft.")).resolves.toBeNull();
    evaluateMock
      .mockResolvedValueOnce({ answers: {} })
      .mockResolvedValueOnce({ answers: {} });
    await expect(claimsAction("Here is the draft.")).resolves.toBeNull();
  });

  it("asks once more when the first check fails", async () => {
    expectCoreLogWhys(
      "warn",
      "Could not check a Soko Bot reply for unconfirmed claims",
      ["Jev, the judging model, failed or timed out"],
    );
    evaluateMock
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({
        answers: { claimsAction: { probability: 0.1 } },
      });
    await expect(claimsAction("Here is the draft.")).resolves.toBe(false);
    expect(evaluateMock).toHaveBeenCalledTimes(2);
  });
});

describe("claimsActionBySentence", () => {
  beforeEach(() => vi.clearAllMocks());

  it("scores each sentence in one batched Jev call against confirmedChanges", async () => {
    evaluateMock.mockResolvedValue({
      answers: {
        s0: { probability: 0.1 },
        s1: { probability: 0.85 },
        s2: { probability: 0.05 },
      },
    });
    const sentences = [
      "I drafted three X posts from the one-pager.",
      "I spread them across Monday, Wednesday, and Friday.",
      "They are waiting for your approval.",
    ];
    await expect(
      claimsActionBySentence(sentences, [
        "Created social post (draft awaiting approval; not scheduled)",
      ]),
    ).resolves.toEqual([false, true, false]);
    expect(evaluateMock).toHaveBeenCalledTimes(1);
    expect(evaluateMock.mock.calls[0][0].state).toEqual({
      sentences: {
        s0: sentences[0],
        s1: sentences[1],
        s2: sentences[2],
      },
      confirmedChanges: [
        "Created social post (draft awaiting approval; not scheduled)",
      ],
    });
  });

  it("retries only missing sentence keys once and returns null for still-missing keys", async () => {
    evaluateMock
      .mockResolvedValueOnce({
        answers: {
          s0: { probability: 0.1 },
        },
      })
      .mockResolvedValueOnce({
        answers: {
          s0: { probability: 0.9 },
        },
      });
    await expect(
      claimsActionBySentence(["Safe line.", "I scheduled it."], []),
    ).resolves.toEqual([false, true]);
    expect(evaluateMock).toHaveBeenCalledTimes(2);
  });

  it("stops immediately on an empty batch and caps total Jev calls across 100 lines and expired deadlines", async () => {
    const hundredLines = Array.from(
      { length: 100 },
      (_, i) => `Line ${i + 1} summary.`,
    );

    // 1. Empty evaluator reply on batch 0 -> single call, never 10 serial retries.
    evaluateMock.mockResolvedValue({ answers: {} });
    const outageResults = await claimsActionBySentence(hundredLines, []);
    expect(evaluateMock).toHaveBeenCalledTimes(1);
    expect(outageResults).toHaveLength(100);
    expect(outageResults.every((verdict) => verdict === null)).toBe(true);

    // 2. Healthy evaluator on 100 lines -> capped at CLAIM_PRUNE_MAX_CALLS (3),
    // leaving lines beyond the budget unchecked (null) and sharing budget with rechecks.
    evaluateMock.mockClear();
    evaluateMock.mockResolvedValue({
      answers: Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [`s${i}`, { probability: 0.1 }]),
      ),
    });
    const bounded = await withClaimCheckBudget(async (budget) => {
      const result = await claimsActionBySentence(hundredLines, []);
      expect(evaluateMock).toHaveBeenCalledTimes(CLAIM_PRUNE_MAX_CALLS);
      expect(budget.remainingCalls).toBe(0);
      // Subsequent two-arg recheck inside the same shared scope consumes zero extra calls.
      await expect(claimsAction("Line 1 summary.", [])).resolves.toBeNull();
      expect(evaluateMock).toHaveBeenCalledTimes(CLAIM_PRUNE_MAX_CALLS);
      return result;
    });
    expect(bounded.slice(0, 60).every((verdict) => verdict === false)).toBe(
      true,
    );
    expect(bounded.slice(60).every((verdict) => verdict === null)).toBe(true);

    // 3. Expired shared deadline skips all further evaluator calls immediately.
    evaluateMock.mockClear();
    const expired = createClaimCheckBudget(3, 0, Date.now() - 1);
    await expect(
      claimsActionBySentence(["Safe line."], [], expired),
    ).resolves.toEqual([null]);
    await expect(claimsAction("Safe line.", [], expired)).resolves.toBeNull();
    expect(evaluateMock).not.toHaveBeenCalled();
  });
});
