import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ default: {} }));

import {
  parseSlackMessageId,
  SLACK_INBOX,
  slackInboxEntries,
  slackMessageId,
} from "./slack-inbox";

const OWNER = "UOWNER";

describe("slack inbox", () => {
  it("keeps people's messages with where they were and whether they mention the owner", () => {
    const entries = slackInboxEntries({
      conversation: {
        id: "CLAUNCH",
        dmUserId: null,
        name: "launch",
        isDirect: false,
      },
      messages: [
        {
          user: "UALEX",
          text: `<@${OWNER}> can you review the post?`,
          ts: "1764576000.000100",
          user_profile: { real_name: "Alex Kim" },
        },
        { user: "UMIA", text: "Morning", ts: "1764576100.000200" },
        { bot_id: "B1", text: "Deploy done", ts: "1764576200.000300" },
        {
          user: "UMIA",
          subtype: "channel_join",
          text: "joined",
          ts: "1764576300.000400",
        },
        { user: OWNER, text: "On it", ts: "1764576400.000500" },
      ],
      ownerSlackId: OWNER,
      names: new Map([["UMIA", "Mia Lee"]]),
    });
    expect(entries).toEqual([
      expect.objectContaining({
        id: "CLAUNCH:1764576000.000100",
        from: "Alex Kim",
        subject: "Slack mention in #launch",
        fromOwner: false,
        createdAt: "2025-12-01T08:00:00.000Z",
      }),
      expect.objectContaining({ from: "Mia Lee", subject: "Slack #launch" }),
      expect.objectContaining({ fromOwner: true }),
    ]);
  });

  it("names a direct message as one and an unknown sender by id", () => {
    const [entry] = slackInboxEntries({
      conversation: {
        id: "DHANNAH",
        dmUserId: "UHANNAH",
        name: null,
        isDirect: true,
      },
      messages: [{ user: "UHANNAH", text: "Hi", ts: "1764576000.000100" }],
      ownerSlackId: OWNER,
      names: new Map(),
    });
    expect(entry).toMatchObject({
      subject: "Slack DM",
      from: "Slack user UHANNAH",
    });
  });

  it("round-trips a message id and refuses anything else", () => {
    const id = slackMessageId("C123", "1764576000.000100");
    expect(parseSlackMessageId(id)).toEqual({
      conversationId: "C123",
      ts: "1764576000.000100",
    });
    expect(parseSlackMessageId("eval-mail-1")).toBeNull();
  });

  it("shows a message the owner answered later as replied", () => {
    const messages = SLACK_INBOX.messages([
      {
        id: "D1:1.0",
        conversationId: "D1",
        from: "Hannah",
        createdAt: "2026-12-08T10:00:00.000Z",
        text: "Can you call?",
        fromOwner: false,
        subject: "Slack DM",
      },
      {
        id: "D1:2.0",
        conversationId: "D1",
        from: "Robin",
        createdAt: "2026-12-08T10:05:00.000Z",
        text: "Calling now",
        fromOwner: true,
      },
    ]);
    expect(messages).toEqual([
      expect.objectContaining({
        provider: "slack",
        id: "D1:1.0",
        subject: "Slack DM",
        labels: ["SLACK"],
        unread: false,
        repliedAt: "2026-12-08T10:05:00.000Z",
      }),
    ]);
  });
});
