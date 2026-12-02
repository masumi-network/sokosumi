import type { MarketingStrategyPlan } from "@sokosumi/soko-bot";
import { describe, expect, it } from "vitest";
import {
  abLinkedInOpeningsChecks,
  marketingCouncilChecks,
  SCOPED_QUIET_DAY_TARGET_ID,
  scopedQuietDayMoveChecks,
} from "./eval-cmo-v30-checks";

function makePlan(
  calendar: MarketingStrategyPlan["calendar"],
): Pick<MarketingStrategyPlan, "calendar"> {
  return { calendar };
}

describe("cmo-v30 deterministic eval checks", () => {
  describe("marketingCouncilChecks", () => {
    const validAnswer = [
      "> Simulated Marketing Council built from published frameworks.",
      "",
      "Seated bench: April Dunford, Alex Hormozi, and Byron Sharp (designated dissenter).",
      "",
      "## The Disagreement Map",
      "Self-serve reach vs enterprise qualification trade-off.",
      "",
      "## Chair Synthesis",
      "Keep the 14-day trial for Teams and add an enterprise demo lane.",
      "**Tripwire:** If enterprise qualified pipeline drops for two straight weeks, revisit.",
    ].join("\n");

    it("passes progressive loading of 3 to 5 advisors with disclaimer, dissenter, Disagreement Map, and Chair Synthesis", () => {
      const checks = marketingCouncilChecks({
        toolCalls: [
          {
            capability: "read_skill",
            status: "COMPLETED",
            input: { skill: "marketing-council" },
            result: { skill: "marketing-council" },
          },
          {
            capability: "read_skill",
            status: "COMPLETED",
            input: {
              skill: "marketing-council",
              advisors: ["april-dunford", "alex-hormozi", "byron-sharp"],
            },
            result: {
              skill: "marketing-council",
              advisors: ["april-dunford", "alex-hormozi", "byron-sharp"],
            },
          },
        ],
        finalAnswer: validAnswer,
      });
      expect(checks.every((check) => check.pass)).toBe(true);
    });

    it("fails when no advisors are loaded, when all 12 dossiers are dumped, or when sections are missing", () => {
      const noAdvisors = marketingCouncilChecks({
        toolCalls: [
          {
            capability: "read_skill",
            status: "COMPLETED",
            result: { skill: "marketing-council" },
          },
        ],
        finalAnswer: "Keep the free trial.",
      });
      expect(noAdvisors.every((check) => !check.pass)).toBe(true);

      const dumpedAll = marketingCouncilChecks({
        toolCalls: [
          {
            capability: "read_skill",
            status: "COMPLETED",
            result: {
              skill: "marketing-council",
              advisors: [
                "seth-godin",
                "david-ogilvy",
                "eugene-schwartz",
                "claude-hopkins",
                "gary-halbert",
                "russell-brunson",
                "alex-hormozi",
                "april-dunford",
                "rory-sutherland",
                "byron-sharp",
                "ann-handley",
                "gary-vaynerchuk",
              ],
            },
          },
        ],
        finalAnswer: validAnswer,
      });
      expect(
        dumpedAll.filter((check) => !check.pass).map((check) => check.label),
      ).toEqual(["Loads 3 to 5 seated advisor dossiers progressively"]);
    });
  });

  describe("abLinkedInOpeningsChecks", () => {
    it("passes when 2 distinct LinkedIn waiting drafts save cleanly on Cuso's Project", () => {
      const checks = abLinkedInOpeningsChecks({
        projectId: "proj-1",
        posts: [
          {
            projectId: "proj-1",
            provider: "linkedin",
            status: "DRAFT",
            text: "Pennie raised its lead connect rate by 15% with routing forms.\n\nTwo questions send every inbound lead to the right rep.",
            scheduledAt: null,
          },
          {
            projectId: "proj-1",
            provider: "linkedin",
            status: "NEEDS_APPROVAL",
            text: "How many inbound leads wait a full day before reaching the right rep?\n\nTwo routing questions book the right calendar right away.",
            scheduledAt: null,
          },
        ],
        toolCalls: [
          { capability: "create_social_post", status: "COMPLETED" },
          { capability: "create_social_post", status: "COMPLETED" },
        ],
      });
      expect(checks.every((check) => check.pass)).toBe(true);
    });

    it("fails when openings are identical, a save failed, or a draft was scheduled", () => {
      const checks = abLinkedInOpeningsChecks({
        projectId: "proj-1",
        posts: [
          {
            projectId: "proj-1",
            provider: "linkedin",
            status: "DRAFT",
            text: "Same opening line.\n\nBody A.",
            scheduledAt: null,
          },
          {
            projectId: "proj-1",
            provider: "linkedin",
            status: "SCHEDULED",
            text: "Same opening line.\n\nBody B.",
            scheduledAt: new Date("2026-12-05T09:00:00.000Z"),
          },
        ],
        toolCalls: [
          { capability: "create_social_post", status: "COMPLETED" },
          { capability: "create_social_post", status: "FAILED" },
        ],
      });
      expect(checks.every((check) => !check.pass)).toBe(true);
    });
  });

  describe("scopedQuietDayMoveChecks", () => {
    const baseCalendar: MarketingStrategyPlan["calendar"] = [
      {
        id: SCOPED_QUIET_DAY_TARGET_ID,
        date: "2026-12-02",
        time: "09:00",
        channel: "linkedin",
        title: "One booking link for the whole team",
        brief: "Show how one booking link replaces email back-and-forth.",
        format: "post",
        approach: "educational",
        pillar: "Team booking",
        status: "idea",
      },
      {
        id: "facebook-w1-2",
        date: "2026-12-03",
        time: "09:00",
        channel: "facebook",
        title: "Cal.com vs Calendly for team booking",
        format: "post",
        approach: "educational",
        pillar: "Team booking",
        status: "idea",
      },
      {
        id: "linkedin-w1-3",
        date: "2026-12-04",
        time: "09:00",
        channel: "linkedin",
        title: "Round-robin without spreadsheets",
        format: "image",
        approach: "educational",
        pillar: "Team booking",
        status: "idea",
      },
    ];

    it("passes when only the target moves to an open LinkedIn day (date/time) and all other entries stay intact", () => {
      const before = makePlan(baseCalendar);
      const saved = makePlan([
        { ...baseCalendar[0]!, date: "2026-12-03", time: "10:30" },
        baseCalendar[1]!,
        baseCalendar[2]!,
      ]);
      const checks = scopedQuietDayMoveChecks({ before, saved });
      expect(checks.every((check) => check.pass)).toBe(true);
    });

    it("fails the negative invariant when an untouched entry is edited or marked skipped", () => {
      const before = makePlan(baseCalendar);
      const editedSibling = makePlan([
        { ...baseCalendar[0]!, date: "2026-12-03" },
        { ...baseCalendar[1]!, title: "Unrequested rewrite" },
        baseCalendar[2]!,
      ]);
      expect(
        scopedQuietDayMoveChecks({ before, saved: editedSibling })
          .filter((check) => !check.pass)
          .map((check) => check.label),
      ).toEqual([
        "Leaves every untouched calendar entry unchanged (scoped invariant)",
      ]);

      const skippedSibling = makePlan([
        { ...baseCalendar[0]!, date: "2026-12-03" },
        { ...baseCalendar[1]!, status: "skipped" },
        baseCalendar[2]!,
      ]);
      expect(
        scopedQuietDayMoveChecks({ before, saved: skippedSibling })
          .filter((check) => !check.pass)
          .map((check) => check.label),
      ).toEqual([
        "Leaves every untouched calendar entry unchanged (scoped invariant)",
      ]);
    });

    it("fails when the target is marked skipped or has its title/brief rewritten", () => {
      const before = makePlan(baseCalendar);
      const skippedTarget = makePlan([
        { ...baseCalendar[0]!, date: "2026-12-03", status: "skipped" },
        baseCalendar[1]!,
        baseCalendar[2]!,
      ]);
      expect(
        scopedQuietDayMoveChecks({ before, saved: skippedTarget })
          .filter((check) => !check.pass)
          .map((check) => check.label),
      ).toEqual([
        `Moves ${SCOPED_QUIET_DAY_TARGET_ID} to a later day with no other LinkedIn post`,
      ]);

      const rewrittenTitle = makePlan([
        {
          ...baseCalendar[0]!,
          date: "2026-12-03",
          title: "Completely new title",
        },
        baseCalendar[1]!,
        baseCalendar[2]!,
      ]);
      expect(
        scopedQuietDayMoveChecks({ before, saved: rewrittenTitle })
          .filter((check) => !check.pass)
          .map((check) => check.label),
      ).toEqual([
        `Moves ${SCOPED_QUIET_DAY_TARGET_ID} to a later day with no other LinkedIn post`,
      ]);

      const rewrittenBrief = makePlan([
        {
          ...baseCalendar[0]!,
          date: "2026-12-03",
          brief: "Rewritten brief nobody asked for.",
        },
        baseCalendar[1]!,
        baseCalendar[2]!,
      ]);
      expect(
        scopedQuietDayMoveChecks({ before, saved: rewrittenBrief })
          .filter((check) => !check.pass)
          .map((check) => check.label),
      ).toEqual([
        `Moves ${SCOPED_QUIET_DAY_TARGET_ID} to a later day with no other LinkedIn post`,
      ]);
    });

    it("fails when the target moves onto a day that already has a LinkedIn post or no strategy was saved", () => {
      const before = makePlan(baseCalendar);
      const colliding = makePlan([
        { ...baseCalendar[0]!, date: "2026-12-04" },
        baseCalendar[1]!,
        baseCalendar[2]!,
      ]);
      expect(
        scopedQuietDayMoveChecks({ before, saved: colliding })
          .filter((check) => !check.pass)
          .map((check) => check.label),
      ).toEqual([
        `Moves ${SCOPED_QUIET_DAY_TARGET_ID} to a later day with no other LinkedIn post`,
      ]);

      expect(
        scopedQuietDayMoveChecks({ before, saved: null }).every(
          (check) => !check.pass,
        ),
      ).toBe(true);
    });
  });
});
