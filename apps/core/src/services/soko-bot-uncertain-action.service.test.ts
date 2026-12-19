import { beforeEach, describe, expect, it, vi } from "vitest";

const { toolCall, spend, assess } = vi.hoisted(() => ({
  toolCall: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
  spend: { updateMany: vi.fn() },
  assess: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: { sokoBotToolCall: toolCall },
}));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: async (run: (tx: unknown) => unknown) =>
    run({ sokoBotToolCall: toolCall, sokoBotAuthoritySpend: spend }),
}));
vi.mock("@/services/soko-bot-outcome.service", () => ({
  assessSokoBotIntentOutcome: assess,
}));

import {
  listUncertainSokoBotActions,
  resolveUncertainSokoBotAction,
} from "./soko-bot-uncertain-action.service";

const BOT_ID = "01960001-0001-7001-8001-000000000002";
const row = {
  id: "01960001-0001-7001-8001-0000000000a1",
  turnId: "01960001-0001-7001-8001-000000000001",
  toolCallId: "call-1",
  input: { server: "Linear", tool: "create_issue", arguments: { title: "x" } },
  createdAt: new Date("2026-12-19T10:00:00Z"),
};
const action = {
  id: row.id,
  turnId: row.turnId,
  server: "Linear",
  tool: "create_issue",
  createdAt: row.createdAt,
};

describe("uncertain MCP writes the owner settles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    toolCall.findMany.mockResolvedValue([row]);
    toolCall.findFirst.mockResolvedValue(row);
    toolCall.updateMany.mockResolvedValue({ count: 1 });
  });

  it("lists the bot's open uncertain MCP writes with their server and tool", async () => {
    expect(await listUncertainSokoBotActions(BOT_ID)).toEqual([action]);
    expect(toolCall.findMany.mock.calls[0]?.[0].where).toMatchObject({
      capability: "run_mcp_tool",
      disposition: "UNKNOWN",
      turn: { sokoBotId: BOT_ID },
    });
  });

  it("records a write the owner says ran as applied, so a repeat replays", async () => {
    const resolved = await resolveUncertainSokoBotAction(BOT_ID, row.id, "RAN");

    expect(resolved).toEqual({ ...action, outcome: "RAN" });
    const update = toolCall.updateMany.mock.calls[0]?.[0];
    expect(update.where).toMatchObject({ id: row.id, disposition: "UNKNOWN" });
    expect(update.data).toMatchObject({
      status: "COMPLETED",
      disposition: "APPLIED",
      result: { server: "Linear", tool: "create_issue", ownerConfirmed: true },
    });
    expect(update.data).not.toHaveProperty("operationKey");
    expect(spend.updateMany.mock.calls[0]?.[0].data).toEqual({
      status: "SETTLED",
    });
    expect(assess).toHaveBeenCalledWith(expect.anything(), row.turnId);
  });

  it("refuses a write the owner says did not run and frees it to run again", async () => {
    const resolved = await resolveUncertainSokoBotAction(
      BOT_ID,
      row.id,
      "DID_NOT_RUN",
    );

    expect(resolved).toEqual({ ...action, outcome: "DID_NOT_RUN" });
    expect(toolCall.updateMany.mock.calls[0]?.[0].data).toMatchObject({
      status: "FAILED",
      disposition: "REJECTED",
      operationKey: null,
    });
    expect(spend.updateMany.mock.calls[0]?.[0].data).toMatchObject({
      status: "RELEASED",
    });
    expect(assess).toHaveBeenCalledWith(expect.anything(), row.turnId);
  });

  it("answers null for a receipt that is not an open uncertain write of this bot", async () => {
    toolCall.findFirst.mockResolvedValue(null);

    expect(await resolveUncertainSokoBotAction(BOT_ID, row.id, "RAN")).toBe(
      null,
    );
    expect(toolCall.findFirst.mock.calls[0]?.[0].where).toMatchObject({
      id: row.id,
      capability: "run_mcp_tool",
      disposition: "UNKNOWN",
      turn: { sokoBotId: BOT_ID },
    });
    expect(toolCall.updateMany).not.toHaveBeenCalled();
  });

  it("answers null when another answer settled it first", async () => {
    toolCall.updateMany.mockResolvedValue({ count: 0 });

    expect(await resolveUncertainSokoBotAction(BOT_ID, row.id, "RAN")).toBe(
      null,
    );
    expect(spend.updateMany).not.toHaveBeenCalled();
  });
});
