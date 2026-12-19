import { beforeEach, describe, expect, it, vi } from "vitest";
import { rowStore } from "@/test-fixtures/where-match";

const { db, assess } = vi.hoisted(() => ({
  db: {
    toolCall: null as unknown as ReturnType<typeof rowStore>,
    spend: null as unknown as ReturnType<typeof rowStore>,
  },
  assess: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    get sokoBotToolCall() {
      return db.toolCall;
    },
  },
}));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: async (run: (tx: unknown) => unknown) =>
    run({ sokoBotToolCall: db.toolCall, sokoBotAuthoritySpend: db.spend }),
}));
vi.mock("@/services/soko-bot-outcome.service", () => ({
  assessSokoBotIntentOutcome: assess,
}));

import { TOOL_CALL_STALE_MS } from "@/services/soko-bot-runtime/execution-limits";
import {
  listUncertainSokoBotActions,
  resolveUncertainSokoBotAction,
} from "./soko-bot-uncertain-action.service";

const BOT_ID = "01960001-0001-7001-8001-000000000002";
const ID = "01960001-0001-7001-8001-0000000000a1";
const TURN_ID = "01960001-0001-7001-8001-000000000001";
const createdAt = new Date("2026-12-19T10:00:00Z");

/** A sent MCP write whose dispatch ended without a reply. */
function receipt(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    turnId: TURN_ID,
    toolCallId: "call-1",
    capability: "run_mcp_tool",
    status: "FAILED",
    disposition: "UNKNOWN",
    verification: "NONE",
    operationKey: "op-1",
    input: { server: "Linear", tool: "create_issue", arguments: {} },
    createdAt,
    updatedAt: new Date(),
    ...overrides,
  };
}
const heldSpend = () => ({
  turnId: TURN_ID,
  toolCallId: "call-1",
  status: "UNKNOWN",
  operationKey: "op-1",
  updatedAt: new Date(),
});
const action = {
  id: ID,
  turnId: TURN_ID,
  server: "Linear",
  tool: "create_issue",
  createdAt,
};

function seed(row: Record<string, unknown> = receipt()) {
  db.toolCall = rowStore([row]);
  db.spend = rowStore([heldSpend()]);
}

describe("uncertain MCP writes the owner settles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
  });

  it("lists a sent write whose dispatch ended without a reply", async () => {
    expect(await listUncertainSokoBotActions(BOT_ID)).toEqual([action]);
  });

  it("looks up a turn's open writes however old the turn is", async () => {
    const findMany = vi.spyOn(db.toolCall, "findMany");

    expect(await listUncertainSokoBotActions(BOT_ID, TURN_ID)).toEqual([
      action,
    ]);
    expect(findMany.mock.calls[0]?.[0].where).toMatchObject({
      turnId: TURN_ID,
      turn: { sokoBotId: BOT_ID },
    });
    expect(findMany.mock.calls[0]?.[0].where.turn).not.toHaveProperty(
      "createdAt",
    );
  });

  it("records a write the owner says ran as applied and settles its spend", async () => {
    const resolved = await resolveUncertainSokoBotAction(BOT_ID, ID, "RAN");

    expect(resolved).toEqual({ ...action, outcome: "RAN" });
    expect(db.toolCall.rows[0]).toMatchObject({
      status: "COMPLETED",
      disposition: "APPLIED",
      operationKey: "op-1",
      result: { server: "Linear", tool: "create_issue", ownerConfirmed: true },
    });
    expect(db.spend.rows[0]).toMatchObject({
      status: "SETTLED",
      operationKey: "op-1",
    });
    expect(assess).toHaveBeenCalledWith(expect.anything(), TURN_ID);
  });

  it("frees a write the owner says did not run and releases its held spend", async () => {
    const resolved = await resolveUncertainSokoBotAction(
      BOT_ID,
      ID,
      "DID_NOT_RUN",
    );

    expect(resolved).toEqual({ ...action, outcome: "DID_NOT_RUN" });
    expect(db.toolCall.rows[0]).toMatchObject({
      status: "FAILED",
      disposition: "REJECTED",
      operationKey: null,
    });
    expect(db.spend.rows[0]).toMatchObject({
      status: "RELEASED",
      operationKey: null,
    });
    expect(assess).toHaveBeenCalledWith(expect.anything(), TURN_ID);
  });

  it("settles an abandoned dispatch once it is older than the stale window", async () => {
    seed(
      receipt({
        status: "PENDING",
        updatedAt: new Date(Date.now() - TOOL_CALL_STALE_MS - 1_000),
      }),
    );
    db.spend.rows[0]!.status = "RESERVED";

    expect(await listUncertainSokoBotActions(BOT_ID)).toEqual([action]);
    expect(
      await resolveUncertainSokoBotAction(BOT_ID, ID, "DID_NOT_RUN"),
    ).toMatchObject({ outcome: "DID_NOT_RUN" });
    expect(db.spend.rows[0]).toMatchObject({ status: "RELEASED" });
  });

  it.each([
    ["still in flight", { status: "PENDING" }],
    ["answered by the server", { status: "COMPLETED" }],
    ["already settled", { status: "FAILED", disposition: "REJECTED" }],
    ["not an MCP write", { capability: "send_email" }],
  ])("leaves a write that is %s alone", async (_, overrides) => {
    seed(receipt(overrides));
    const before = { ...db.toolCall.rows[0] };

    expect(await listUncertainSokoBotActions(BOT_ID)).toEqual([]);
    expect(
      await resolveUncertainSokoBotAction(BOT_ID, ID, "DID_NOT_RUN"),
    ).toBeNull();
    expect(db.toolCall.rows[0]).toEqual(before);
    expect(db.spend.rows[0]).toMatchObject({
      status: "UNKNOWN",
      operationKey: "op-1",
    });
    expect(assess).not.toHaveBeenCalled();
  });

  it("checks eligibility in the same conditional update that settles it", async () => {
    // The row ended between the read and the write: the write must not land.
    vi.spyOn(db.toolCall, "findFirst").mockResolvedValueOnce(receipt());
    db.toolCall.rows[0]!.status = "PENDING";

    expect(await resolveUncertainSokoBotAction(BOT_ID, ID, "RAN")).toBeNull();
    expect(db.toolCall.rows[0]).toMatchObject({
      status: "PENDING",
      disposition: "UNKNOWN",
    });
    expect(db.spend.rows[0]).toMatchObject({ status: "UNKNOWN" });
  });
});
