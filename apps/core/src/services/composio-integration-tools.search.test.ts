import { describe, expect, it } from "vitest";
import { rankByWords, searchWords } from "./composio-integration-tools.service";

describe("integration tool search fallback", () => {
  it("searches the words that carry meaning, once each", () => {
    expect(searchWords("mark all my Slack messages as read")).toEqual([
      "mark",
      "slack",
      "messages",
      "read",
    ]);
    expect(searchWords("read")).toEqual(["read"]);
    expect(searchWords(undefined)).toEqual([]);
  });

  it("lists the tools with the most of the words first", () => {
    const tool = (slug: string) => ({ slug });
    expect(
      rankByWords([
        [tool("SLACK_SET_READ_CURSOR"), tool("SLACK_MARK_REMINDER")],
        [tool("SLACK_FETCH_HISTORY"), tool("SLACK_SET_READ_CURSOR")],
      ]).map((found) => found.slug),
    ).toEqual([
      "SLACK_SET_READ_CURSOR",
      "SLACK_MARK_REMINDER",
      "SLACK_FETCH_HISTORY",
    ]);
  });
});
