import { beforeEach, describe, expect, it, vi } from "vitest";

const { executeMock, activeIntegrationsMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
  activeIntegrationsMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ default: {} }));
vi.mock("@/services/composio-integration-tools.service", () => ({
  executeIntegrationTool: executeMock,
}));
vi.mock("@/services/soko-bot-integrations.service", () => ({
  activeIntegrationsForBot: activeIntegrationsMock,
}));

import type { TriagedMail } from "@/lib/soko-bot/mail-triage";
import {
  autoReadBulkSlack,
  markAllSlackRead,
  markSlackMessagesRead,
} from "./soko-bot-slack.service";

const integration = {
  provider: { id: "slack", name: "Slack" },
  composioAccountId: "ca_1",
  sokoBotId: "bot-1",
} as never;

const channels = [
  { id: "C1", name: "general", is_member: true },
  { id: "C2", name: "random", is_member: false },
  { id: "D1", is_im: true, user: "U2" },
  { id: "C3", name: "empty", is_member: true },
];

/** A Slack whose history returns `newest` per channel, or throws its error. */
function slack(newest: Record<string, string | Error | null>) {
  executeMock.mockImplementation(
    async (_integration: unknown, slug: string, args: { channel?: string }) => {
      if (slug === "SLACK_LIST_CONVERSATIONS")
        return { channels, response_metadata: { next_cursor: "" } };
      if (slug === "SLACK_FETCH_CONVERSATION_HISTORY") {
        const ts = newest[args.channel ?? ""];
        if (ts instanceof Error) throw ts;
        return { messages: ts ? [{ ts }] : [] };
      }
      if (slug === "SLACK_SET_READ_CURSOR_IN_A_CONVERSATION") return {};
      throw new Error(`unexpected ${slug}`);
    },
  );
}

const marks = () =>
  executeMock.mock.calls
    .filter(([, slug]) => slug === "SLACK_SET_READ_CURSOR_IN_A_CONVERSATION")
    .map(([, , args]) => args);

describe("markAllSlackRead", () => {
  beforeEach(() => vi.clearAllMocks());

  it("marks every conversation the owner is in read up to its newest message", async () => {
    slack({ C1: "100.000100", D1: "200.000200", C3: null });
    const result = await markAllSlackRead(integration, {});
    expect(marks()).toEqual([
      { channel: "C1", ts: "100.000100" },
      { channel: "D1", ts: "200.000200" },
    ]);
    expect(result).toMatchObject({
      conversations: 3,
      markedRead: 2,
      empty: 1,
      failed: 0,
      remaining: 0,
    });
    expect(result.pageToken).toBeUndefined();
  });

  it("reports a conversation Slack refused and goes on with the rest", async () => {
    slack({
      C1: new Error("Slack: channel_not_found"),
      D1: "200.000200",
      C3: "300.000300",
    });
    const result = await markAllSlackRead(integration, {});
    expect(result).toMatchObject({ markedRead: 2, failed: 1 });
    expect(result.failures).toEqual([
      { conversation: "#general", error: "Slack: channel_not_found" },
    ]);
  });

  it("stops at a rate limit with a token the next call goes on from", async () => {
    slack({
      C1: "100.000100",
      D1: new Error("Slack: ratelimited"),
      C3: "300.000300",
    });
    const first = await markAllSlackRead(integration, {});
    expect(first.pageToken).toBe("1");
    expect(first.remaining).toBe(2);
    expect(first.note).toContain("slow down");

    vi.clearAllMocks();
    slack({ C1: "100.000100", D1: "200.000200", C3: "300.000300" });
    const second = await markAllSlackRead(integration, {
      pageToken: first.pageToken,
    });
    expect(marks().map((mark) => mark.channel)).toEqual(["D1", "C3"]);
    expect(second).toMatchObject({ markedRead: 2, remaining: 0 });
  });

  it("leaves the rest for the next call once its time is up", async () => {
    slack({ C1: "100.000100", D1: "200.000200", C3: "300.000300" });
    const result = await markAllSlackRead(integration, { budgetMs: -1 });
    expect(result).toMatchObject({
      markedRead: 0,
      remaining: 3,
      pageToken: "0",
    });
  });
});

describe("markSlackMessagesRead", () => {
  beforeEach(() => vi.clearAllMocks());

  it("marks each conversation once, up to its newest given message", async () => {
    slack({});
    const result = await markSlackMessagesRead(integration, [
      "C1:100.000100",
      "C1:300.000300",
      "D1:200.000200",
      "not-a-slack-id",
    ]);
    expect(marks()).toEqual([
      { channel: "C1", ts: "300.000300" },
      { channel: "D1", ts: "200.000200" },
    ]);
    expect(result).toMatchObject({ markedRead: 2, failed: 1 });
  });
});

describe("autoReadBulkSlack", () => {
  beforeEach(() => vi.clearAllMocks());

  const item = (
    id: string,
    conversation: string,
    tag: TriagedMail["tag"],
    at: string,
  ): TriagedMail => ({
    message: {
      provider: "slack",
      id,
      threadId: conversation,
      from: "x",
      to: [],
      subject: "Slack #general",
      snippet: "",
      receivedAt: at,
      unread: true,
      labels: ["SLACK"],
    },
    tag,
    probability: 0.9,
    matchesRule: false,
  });

  it("marks only conversations whose new messages are all bulk", async () => {
    slack({});
    activeIntegrationsMock.mockResolvedValue([integration]);
    const log = { warn: vi.fn(), getContext: () => ({}) };
    const result = await autoReadBulkSlack(
      "bot-1",
      [
        item("C1:1.000001", "C1", "BULK", "2026-12-08T10:00:00.000Z"),
        item("C1:2.000002", "C1", "BULK", "2026-12-08T11:00:00.000Z"),
        item("C2:3.000003", "C2", "BULK", "2026-12-08T10:00:00.000Z"),
        item("C2:4.000004", "C2", "URGENT", "2026-12-08T11:00:00.000Z"),
        item("C3:5.000005", "C3", null, "2026-12-08T10:00:00.000Z"),
      ],
      log,
    );
    expect(marks()).toEqual([{ channel: "C1", ts: "2.000002" }]);
    expect(result).toEqual({ markedRead: 1, failed: 0 });
    expect(log.warn).not.toHaveBeenCalled();
  });
});
