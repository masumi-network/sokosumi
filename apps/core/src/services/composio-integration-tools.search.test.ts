import { describe, expect, it } from "vitest";
import {
  integrationToolSearchResult,
  nativeToolRefusal,
  rankByWords,
  searchWords,
} from "./composio-integration-tools.service";

describe("native replacements", () => {
  const tool = (slug: string) => ({
    slug,
    name: slug,
    description: null,
    inputSchema: null,
    readOnly: false,
  });

  it("refuses Slack's per-conversation read cursor and names update_emails", () => {
    expect(
      nativeToolRefusal("slack_set_read_cursor_in_a_conversation"),
    ).toContain("update_emails with provider slack");
    expect(nativeToolRefusal("SLACK_SEND_MESSAGE")).toBeNull();
  });

  it("points a Slack mark-read search at update_emails", () => {
    expect(
      integrationToolSearchResult([], "mark read", "slack").note,
    ).toContain("update_emails with provider slack");
    expect(
      integrationToolSearchResult(
        [tool("SLACK_SET_READ_CURSOR_IN_A_CONVERSATION")],
        undefined,
        "slack",
      ).note,
    ).toContain("all: true");
    expect(
      integrationToolSearchResult(
        [tool("SLACK_SEND_MESSAGE")],
        "send",
        "slack",
      ),
    ).toEqual({ tools: [tool("SLACK_SEND_MESSAGE")] });
  });
});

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
