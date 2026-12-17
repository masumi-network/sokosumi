// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  type CmoToday,
  CmoTodayResult,
  hiringSteps,
  monthLine,
  needsYou,
  stageHeadline,
} from "./today.ts";

/** `cuso_get_status`'s overview, as Core's `formatCmoMcpStatus` writes it. */
export function overview(patch: Partial<CmoToday> = {}): CmoToday {
  return CmoTodayResult.parse({
    projectId: "0196a000-0000-7000-8000-00000000c001",
    businessName: "Entry",
    websiteUrl: "https://entry.fyi",
    stage: "active",
    nextAction: "Agent-facing text the view never shows.",
    onboardingStep: "done",
    botStatus: "ACTIVE",
    timeZone: "Europe/Berlin",
    learning: "completed",
    brandBrainConfirmed: true,
    hasStrategy: true,
    hasApprovedStrategy: true,
    viewerCanApprove: true,
    subscriptionActive: true,
    production: { state: "ready", ready: 30, total: 30 },
    activeChannels: [
      { id: "c1", provider: "linkedin", handle: "entry", displayName: "Entry" },
    ],
    waitingDraftCount: 0,
    upNext: [],
    postCounts: {},
    ...patch,
  });
}

describe("CmoTodayResult", () => {
  it("reads Core's overview and keeps fields it does not show", () => {
    const parsed = CmoTodayResult.safeParse({
      ...overview(),
      billing: { tier: "growth" },
      work: null,
    });
    expect(parsed.success).toBe(true);
  });

  it("refuses a result that is not an overview", () => {
    expect(CmoTodayResult.safeParse({ plans: [] }).success).toBe(false);
  });

  it("takes an unknown stage, so a new Core stage still renders", () => {
    expect(overview({ stage: "something_new" }).stage).toBe("something_new");
  });
});

describe("stageHeadline", () => {
  it("names each stage in the owner's words", () => {
    expect(stageHeadline(overview({ stage: "researching" }))).toBe(
      "today.stage.researching",
    );
    expect(stageHeadline(overview({ stage: "strategy_ready" }))).toBe(
      "today.stage.strategy_ready",
    );
  });

  it("says when research failed and when Cuso is paused", () => {
    expect(
      stageHeadline(overview({ stage: "researching", learning: "failed" })),
    ).toBe("today.stage.researchFailed");
    expect(stageHeadline(overview({ botStatus: "PAUSED" }))).toBe(
      "today.stage.paused",
    );
  });

  it("is still ready to start while the subscription waits", () => {
    expect(
      stageHeadline(
        overview({ stage: "awaiting_subscription", botStatus: "PAUSED" }),
      ),
    ).toBe("today.stage.awaiting_subscription");
  });

  it("falls back to 'on it' for a stage it does not know", () => {
    expect(stageHeadline(overview({ stage: "something_new" }))).toBe(
      "today.stage.active",
    );
  });
});

describe("hiringSteps", () => {
  it("is empty once Cuso is hired", () => {
    expect(hiringSteps(overview())).toEqual([]);
  });

  it("marks Research while Cuso reads the website", () => {
    expect(
      hiringSteps(
        overview({ stage: "researching", onboardingStep: "brandBrain" }),
      ),
    ).toEqual([
      { key: "research", state: "current" },
      { key: "brand", state: "next" },
      { key: "strategy", state: "next" },
      { key: "subscribe", state: "next" },
      { key: "launch", state: "next" },
    ]);
  });

  it("follows Core's onboarding step after research", () => {
    expect(
      hiringSteps(
        overview({ stage: "strategy_ready", onboardingStep: "strategy" }),
      ).map((step) => step.state),
    ).toEqual(["done", "done", "current", "next", "next"]);
    expect(
      hiringSteps(
        overview({ stage: "producing", onboardingStep: "accounts" }),
      ).map((step) => step.state),
    ).toEqual(["done", "done", "done", "done", "current"]);
  });

  it("shows none while an agent sign-up waits to pay", () => {
    expect(
      hiringSteps(
        overview({
          stage: "awaiting_subscription",
          onboardingStep: "brandBrain",
        }),
      ),
    ).toEqual([]);
  });
});

describe("needsYou", () => {
  it("is empty when nothing waits", () => {
    expect(needsYou(overview())).toEqual([]);
  });

  it("counts the posts that wait and links the Calendar", () => {
    expect(needsYou(overview({ waitingDraftCount: 4 }))).toEqual([
      {
        key: "drafts",
        title: "4 posts wait for your OK",
        detail: "Nothing goes out until you approve it.",
        action: "Review posts",
        path: "/calendar",
      },
    ]);
    expect(needsYou(overview({ waitingDraftCount: 1 }))[0]?.title).toBe(
      "1 post waits for your OK",
    );
  });

  it("asks for the strategy only from someone who may approve it", () => {
    const ready = { stage: "strategy_ready", onboardingStep: "strategy" };
    expect(needsYou(overview(ready)).map((need) => need.key)).toEqual([
      "strategy",
    ]);
    expect(
      needsYou(overview({ ...ready, viewerCanApprove: false })).map(
        (need) => need.key,
      ),
    ).toEqual([]);
  });

  it("asks to check the Brand Brain until it is confirmed", () => {
    expect(
      needsYou(
        overview({
          stage: "brand_brain_ready",
          onboardingStep: "brandBrain",
          brandBrainConfirmed: false,
        }),
      ).map((need) => need.key),
    ).toEqual(["brand"]);
  });

  it("asks for a channel when none is connected", () => {
    expect(
      needsYou(overview({ activeChannels: [] })).map((need) => need.path),
    ).toEqual(["/channels"]);
    expect(
      needsYou(
        overview({ onboardingStep: "accounts", activeChannels: [] }),
      ).map((need) => need.key),
    ).toEqual(["connect"]);
  });

  it("asks for the subscription first and nothing else before it", () => {
    expect(
      needsYou(
        overview({
          stage: "awaiting_subscription",
          onboardingStep: "brandBrain",
          activeChannels: [],
        }),
      ).map((need) => need.key),
    ).toEqual(["subscribe"]);
  });

  it("asks a web owner to subscribe once the strategy is approved", () => {
    const checkout = overview({
      stage: "active",
      onboardingStep: "checkout",
      activeChannels: [],
      waitingDraftCount: 0,
    });
    expect(needsYou(checkout).map((need) => need.key)).toEqual(["subscribe"]);
    expect(stageHeadline(checkout)).toBe("today.stage.awaiting_subscription");
    expect(
      hiringSteps(checkout).find((step) => step.state === "current")?.key,
    ).toBe("subscribe");
  });

  it("lists the posts first when several things wait", () => {
    expect(
      needsYou(overview({ waitingDraftCount: 2, activeChannels: [] })).map(
        (need) => need.key,
      ),
    ).toEqual(["drafts", "connect"]);
  });
});

describe("monthLine", () => {
  it("counts the posts made", () => {
    expect(
      monthLine(
        overview({ production: { state: "running", ready: 12, total: 30 } }),
      ),
    ).toEqual({ text: "12 of 30 posts made", ready: 12, total: 30 });
  });

  it("says what happens while there is nothing to count", () => {
    expect(
      monthLine(
        overview({ production: { state: "planning", ready: 0, total: 0 } }),
      ),
    ).toEqual({ text: "Cuso is planning the month." });
    expect(
      monthLine(
        overview({ production: { state: "waiting", ready: 0, total: 0 } }),
      ),
    ).toBeNull();
  });

  it("adds a note when posts take longer", () => {
    expect(
      monthLine(
        overview({ production: { state: "stuck", ready: 20, total: 30 } }),
      ),
    ).toEqual({
      text: "20 of 30 posts made",
      ready: 20,
      total: 30,
      note: "Some posts are taking longer. Cuso keeps trying.",
    });
  });
});
