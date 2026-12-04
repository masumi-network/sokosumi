import { describe, expect, it } from "vitest";
import {
  formatChatHistory,
  formatSeoSummary,
  formatStatusSummary,
} from "../src/harness/format.js";

describe("cmo-cli formatters", () => {
  it("formats Brand Brain objects cleanly without falling back to raw JSON", () => {
    const out = formatStatusSummary("brand_brain", {
      businessName: "provenmetal.com",
      websiteUrl: "https://provenmetal.com/",
      brandBrain: {
        summary: "Fast PCB quoting and production.",
        voice: {
          tone: "Clear, direct, practical.",
          do: ["Name the board capability"],
          dont: ["Use hype words"],
        },
        audience: ["Hardware startup founders"],
        products: ["Circuit board fabrication"],
        offers: [{ name: "PCB Fab", what: "Custom boards" }],
      },
    });

    expect(out).toContain("Brand:       provenmetal.com");
    expect(out).toContain("Voice:       Clear, direct, practical.");
    expect(out).toContain("+ Name the board capability");
    expect(out).toContain("- Use hype words");
    expect(out).toContain("Hardware startup founders");
    expect(out).not.toContain('"brandBrain"');
  });

  it("formats billing section summary", () => {
    const out = formatStatusSummary("billing", {
      businessName: "provenmetal.com",
      subscriptionActive: false,
      billing: {
        tier: null,
        interval: null,
        availableCredits: 247.74,
        hasTesterCredits: true,
      },
      nextAction: "Cuso is active.",
    });

    expect(out).toContain("Plan:     Tester credits");
    expect(out).toContain("Credits:  248 available");
  });

  it("formats nested SEO audit results and findings", () => {
    const out = formatSeoSummary({
      websiteUrl: "https://provenmetal.com/",
      keywordSearchesLeft: 25,
      audit: {
        status: "paused",
        latest: {
          observedAt: "2026-12-02T06:51:16.314Z",
          checked: 486,
          passed: 405,
          failedChecks: 18,
          issues: [
            {
              severity: "major",
              title: "Search terms in title",
              detail: "lead intent group: quick turn pcb",
            },
          ],
        },
      },
    });

    expect(out).toContain(
      "Audit:    405/486 passed · 18 failed · audited 2026-12-02",
    );
    expect(out).toContain("Keywords: 25 searches left");
    expect(out).toContain("[major] Search terms in title");
    expect(out).not.toContain('"failedChecks"');
  });

  it("skips blank placeholder messages in chat history", () => {
    const out = formatChatHistory([
      {
        id: "1",
        senderRole: "member",
        senderName: "Patrick",
        content: "hi",
        createdAt: "2026-12-04T06:20:00Z",
      },
      {
        id: "2",
        senderRole: "cuso",
        senderName: "Cuso",
        content: "   ",
        createdAt: "2026-12-04T06:20:01Z",
      },
    ]);

    expect(out).toContain("[2026-12-04 06:20] Patrick:\nhi");
    expect(out).not.toContain("Cuso:");
  });
});
