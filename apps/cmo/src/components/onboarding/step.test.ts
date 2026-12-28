import type { CmoOverview } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";

import {
  cmoBilling,
  cmoOverview,
  cmoStrategy,
  cmoStrategyVersion,
} from "../../test-fixtures/cmo";
import { onboardingStep, planUnfitted } from "./step";

type Work = NonNullable<CmoOverview["work"]>;

const running = (kind: Work["kind"], status: Work["status"] = "running") => ({
  kind,
  status,
  startedAt: new Date("2026-10-05T09:00:00Z"),
  steps: [],
  sections: [],
  sectionsSaved: 0,
  sectionsTotal: 19,
});

const brain = cmoOverview().brandBrain as NonNullable<
  CmoOverview["brandBrain"]
>;
const question = (answer?: "yes" | "no" | "unsure") => ({
  id: `q-${answer ?? "open"}`,
  question: "Is the trial your main offer?",
  statement: "The trial is the main offer",
  section: "offer" as const,
  ...(answer ? { answer } : {}),
});
const confirmed = new Date("2026-10-05T09:05:00Z");
/** A saved Brand Brain nobody confirmed yet, no plan. */
const saved = (patch: Partial<CmoOverview> = {}) =>
  cmoOverview({ strategy: null, brandBrainConfirmedAt: null, ...patch });
/** A first plan, whole, that the founder has not approved. */
const draft = (patch: Partial<CmoOverview> = {}) =>
  cmoOverview({
    brandBrainConfirmedAt: confirmed,
    strategy: { ...cmoStrategy, changes: [] },
    ...patch,
  });

describe("onboardingStep", () => {
  it("reads the site until Cuso saves a Brand Brain", () => {
    expect(
      onboardingStep(
        cmoOverview({ brandBrain: null, strategy: null, learning: "running" }),
      ),
    ).toEqual({ step: "site", phase: "reading" });
  });

  it("fails the read once it ended without a Brand Brain", () => {
    expect(
      onboardingStep(cmoOverview({ brandBrain: null, strategy: null })).phase,
    ).toBe("failed");
    expect(
      onboardingStep(
        cmoOverview({
          brandBrain: null,
          strategy: null,
          learning: "running",
          work: running("research", "done"),
        }),
      ).phase,
    ).toBe("failed");
  });

  it("fails the read when learning failed", () => {
    expect(
      onboardingStep(
        cmoOverview({ brandBrain: null, strategy: null, learning: "failed" }),
      ),
    ).toEqual({ step: "site", phase: "failed" });
  });

  it("keeps reading while research runs before the reveal lands", () => {
    expect(onboardingStep(saved({ work: running("research") }))).toEqual({
      step: "site",
      phase: "reading",
    });
  });

  it("unlocks asking or Brand once reveal and questions land (or questions are skipped), even while research still runs", () => {
    const reveal = {
      positioning: "Rockets for founders",
      insights: [],
      buyers: [],
    };
    expect(
      onboardingStep(
        saved({
          brandBrain: { ...brain, reveal, questions: [question()] },
          work: running("research"),
        }),
      ),
    ).toEqual({ step: "site", phase: "asking" });
    expect(
      onboardingStep(
        saved({
          brandBrain: { ...brain, reveal, questions: [question("yes")] },
          work: running("research"),
        }),
      ),
    ).toEqual({ step: "brand", phase: "review" });
    expect(
      onboardingStep(
        saved({
          brandBrain: { ...brain, reveal, questions: [question()] },
          work: running("research"),
        }),
        ["questions"],
      ),
    ).toEqual({ step: "brand", phase: "review" });
    // Reveal saved before questions land: stay reading while research runs so
    // Brand never bounces back to Site/asking once questions arrive.
    expect(
      onboardingStep(
        saved({
          brandBrain: { ...brain, reveal, questions: [] },
          work: running("research"),
        }),
      ),
    ).toEqual({ step: "site", phase: "reading" });
    // Skipping questions unlocks Brand immediately even if none landed yet.
    expect(
      onboardingStep(
        saved({
          brandBrain: { ...brain, reveal, questions: [] },
          work: running("research"),
        }),
        ["questions"],
      ),
    ).toEqual({ step: "brand", phase: "review" });
    // A 0-question Brand Brain unlocks as soon as research finishes.
    expect(
      onboardingStep(
        saved({
          brandBrain: { ...brain, reveal, questions: [] },
          work: running("research", "done"),
        }),
      ),
    ).toEqual({ step: "brand", phase: "review" });
  });

  it("asks the unanswered questions before the Brand step", () => {
    const withQuestions = saved({
      brandBrain: { ...brain, questions: [question("yes"), question()] },
    });
    expect(onboardingStep(withQuestions)).toEqual({
      step: "site",
      phase: "asking",
    });
  });

  it("asks still-open questions of a Brand Brain confirmed before they moved to Site", () => {
    const legacy = saved({
      brandBrainConfirmedAt: confirmed,
      brandBrain: { ...brain, questions: [question()] },
    });
    expect(onboardingStep(legacy)).toEqual({ step: "site", phase: "asking" });
    // Answered or skipped, it goes on to ask for the plan.
    expect(onboardingStep(legacy, ["questions"])).toEqual({
      step: "plan",
      phase: "writing-needed",
    });
  });

  it("goes to Brand once every question is answered or they were skipped", () => {
    const answered = saved({
      brandBrain: { ...brain, questions: [question("yes"), question("no")] },
    });
    expect(onboardingStep(answered).step).toBe("brand");
    const open = saved({
      brandBrain: { ...brain, questions: [question()] },
    });
    expect(onboardingStep(open, ["questions"])).toEqual({
      step: "brand",
      phase: "review",
    });
    // Skipping the accounts does not skip the questions.
    expect(onboardingStep(open, ["accounts"]).phase).toBe("asking");
  });

  it("shows Brand while the Brand Brain is not confirmed", () => {
    expect(onboardingStep(saved())).toEqual({
      step: "brand",
      phase: "review",
    });
  });

  it("asks for a plan once Brand is confirmed and nothing is planned", () => {
    expect(onboardingStep(saved({ brandBrainConfirmedAt: confirmed }))).toEqual(
      { step: "plan", phase: "writing-needed" },
    );
  });

  it("waits on the planning screen when Brand is confirmed while research is still wrapping up", () => {
    expect(
      onboardingStep(
        saved({
          brandBrainConfirmedAt: confirmed,
          work: running("research"),
        }),
      ),
    ).toEqual({ step: "plan", phase: "planning" });
  });

  it("waits on the planning screen while the first plan is written", () => {
    expect(
      onboardingStep(
        saved({
          brandBrainConfirmedAt: confirmed,
          work: running("strategy"),
        }),
      ),
    ).toEqual({ step: "plan", phase: "planning" });
    // A stopped planning run keeps the screen, where Cuso offers a retry.
    expect(
      onboardingStep(
        saved({
          brandBrainConfirmedAt: confirmed,
          work: running("strategy", "failed"),
        }),
      ).phase,
    ).toBe("planning");
    expect(onboardingStep(draft({ work: running("strategy") }))).toEqual({
      step: "plan",
      phase: "planning",
    });
    expect(
      onboardingStep(
        draft({ strategy: { ...cmoStrategy, changes: [], calendar: [] } }),
      ).phase,
    ).toBe("planning");
  });

  it("keeps Site and Brand while the plan Cuso started after the research is written", () => {
    // The plan starts when the research ends, before the founder confirms.
    expect(onboardingStep(saved({ work: running("strategy") }))).toEqual({
      step: "brand",
      phase: "review",
    });
    expect(
      onboardingStep(
        saved({
          work: running("strategy"),
          brandBrain: { ...brain, questions: [question()] },
        }),
      ),
    ).toEqual({ step: "site", phase: "asking" });
    // A finished plan waits for the founder's "Looks like us" too.
    expect(onboardingStep(draft({ brandBrainConfirmedAt: null }))).toEqual({
      step: "brand",
      phase: "review",
    });
  });

  it("keeps the first plan on screen while Cuso patches it or fixes the brand", () => {
    for (const change of ["fix", "patch"] as const) {
      expect(
        onboardingStep(draft({ work: { ...running("strategy"), change } })),
      ).toEqual({ step: "plan", phase: "review" });
    }
  });

  it("reviews a whole plan, and keeps it on screen while Cuso changes it", () => {
    expect(onboardingStep(draft())).toEqual({ step: "plan", phase: "review" });
    const changed = { ...cmoStrategy, changes: ["X now once a week"] };
    expect(
      onboardingStep(draft({ strategy: changed, work: running("strategy") })),
    ).toEqual({ step: "plan", phase: "review" });
  });

  it("reviews the plan with a no that is not fitted yet", () => {
    const answered = {
      ...cmoStrategy,
      changes: [],
      questions: [
        { id: "a", question: "Right?", statement: "Right", answer: "yes" },
        { id: "b", question: "Sure?", statement: "Sure", answer: "no" },
      ] as const,
    };
    const overview = draft({
      strategy: { ...answered, questions: [...answered.questions] },
    });
    expect(onboardingStep(overview)).toEqual({ step: "plan", phase: "review" });
    expect(planUnfitted(overview)).toBe(true);
    // The fitting keeps the plan on screen.
    expect(
      onboardingStep({ ...overview, work: running("strategy") }).phase,
    ).toBe("review");
    expect(
      planUnfitted({
        ...overview,
        strategy: {
          ...answered,
          questions: [...answered.questions],
          changes: ["Fitted"],
        },
      }),
    ).toBe(false);
    // A note counts as much as a no, whichever answer it sits on.
    for (const answer of ["yes", "unsure"] as const) {
      const noted = { ...question(answer), note: "We rebrand" };
      const { note: _note, ...bare } = noted;
      const fits = (asked: typeof bare) =>
        planUnfitted({
          ...overview,
          strategy: { ...answered, questions: [asked], changes: [] },
        });
      expect(fits(noted)).toBe(true);
      expect(fits(bare)).toBe(false);
    }
    // A later no after a revision clears changes in Core, so Update strategy
    // shows again instead of Approve.
    expect(
      planUnfitted({
        ...overview,
        strategy: {
          ...answered,
          questions: [
            ...answered.questions,
            {
              id: "c",
              question: "Again?",
              statement: "Again",
              answer: "no",
            },
          ],
          changes: [],
        },
      }),
    ).toBe(true);
  });

  it("stays on Plan for a viewer who cannot approve", () => {
    expect(onboardingStep(draft({ viewerCanApprove: false }))).toEqual({
      step: "plan",
      phase: "review",
    });
  });

  it("launches once the plan is approved, while accounts are pending", () => {
    expect(
      onboardingStep(
        draft({
          ...cmoStrategyVersion(new Date()),
          onboardingStep: "accounts",
        }),
      ),
    ).toEqual({ step: "launch", phase: "review" });
  });

  describe("the checkout, before Launch", () => {
    const unpaid = (patch: Partial<CmoOverview> = {}) =>
      draft({
        ...cmoStrategyVersion(new Date()),
        onboardingStep: "checkout",
        ...patch,
      });

    it("shows the plans right after the plan is approved", () => {
      expect(onboardingStep(unpaid())).toEqual({
        step: "checkout",
        phase: "choosing",
      });
    });

    it("confirms the payment back from Polar, until the subscription shows", () => {
      expect(
        onboardingStep(unpaid(), [], { returnedFromCheckout: true }),
      ).toEqual({ step: "checkout", phase: "confirming" });
    });

    it("opens Launch once paid for, until an account is connected", () => {
      expect(onboardingStep(unpaid({ onboardingStep: "accounts" }))).toEqual({
        step: "launch",
        phase: "review",
      });
    });

    it("has no checkout for a Cuso with Tester credits", () => {
      expect(
        onboardingStep(
          draft({
            ...cmoStrategyVersion(new Date()),
            onboardingStep: "done",
            billing: cmoBilling({ hasTesterCredits: true }),
          }),
          ["accounts"],
          { returnedFromCheckout: true },
        ),
      ).toEqual({ step: "launch", phase: "review" });
    });

    it("never opens before the plan is approved", () => {
      expect(
        onboardingStep(draft({ onboardingStep: "checkout" }), ["accounts"]),
      ).toEqual({ step: "plan", phase: "review" });
    });
  });
});
