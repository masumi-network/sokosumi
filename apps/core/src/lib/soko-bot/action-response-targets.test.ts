import { describe, expect, it } from "vitest";
import { actionLabel } from "./action-response-targets";

describe("actionLabel", () => {
  it("says how many Slack conversations were marked read", () => {
    const slack = (markedRead: number, failed = 0, remaining = 0) =>
      actionLabel({
        capability: "update_emails",
        result: { provider: "slack", markedRead, failed, remaining },
      });
    expect(slack(3)).toBe("Marked 3 Slack conversations read");
    expect(slack(1, 2, 40)).toBe(
      "Marked 1 Slack conversation read, 2 refused, 40 still to do",
    );
  });

  it("keeps the mail label for mail", () => {
    expect(
      actionLabel({
        capability: "update_emails",
        result: { updated: 2, read: true, archived: false },
      }),
    ).toBe("Updated mail");
  });

  it("never says Enriched when Enrich filled nothing or research ran", () => {
    const enrich = (result: unknown) =>
      actionLabel({ capability: "enrich_contact", result });
    expect(enrich({ filled: ["role"], credits: 1, sourceUrl: null })).toBe(
      "Enriched contact",
    );
    expect(enrich({ filled: [], credits: 0, sourceUrl: null })).toBe(
      "Checked contact",
    );
    expect(
      enrich({ profile: { name: "Pat" }, enrich: { filled: [] }, x402: null }),
    ).toBe("Researched contact");
  });
});
