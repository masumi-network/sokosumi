import { beforeEach, describe, expect, it, vi } from "vitest";
import { createNetworkScope } from "@/lib/db/network-scope";

const {
  turnFindUnique,
  turnFindMany,
  projectFindMany,
  jobFindMany,
  networkQueryRaw,
  preprodOn,
  scopeMock,
  sharedLayout,
} = vi.hoisted(() => ({
  turnFindUnique: vi.fn(),
  turnFindMany: vi.fn(),
  projectFindMany: vi.fn(),
  jobFindMany: vi.fn(),
  networkQueryRaw: vi.fn(),
  preprodOn: { value: false },
  scopeMock: vi.fn(),
  sharedLayout: { value: true },
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      NETWORK_PREPROD_ENABLED: preprodOn.value,
    }),
  };
});

vi.mock("@/lib/db/prisma", () => ({
  networkPrisma: () => ({
    job: { findMany: jobFindMany },
    $queryRaw: networkQueryRaw,
  }),
  default: {
    sokoBotTurn: { findUniqueOrThrow: turnFindUnique, findMany: turnFindMany },
    project: { findMany: projectFindMany },
  },
}));
vi.mock("@/lib/db/network-scope", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/db/network-scope")>();
  return {
    ...actual,
    networkUsesSharedSchema: () => sharedLayout.value,
  };
});
vi.mock("@/lib/soko-bot/context-packet-scope", () => ({
  contextPacketScope: scopeMock,
}));

import { readContext } from "./context-reads";

type ReadContextAuthorized = Parameters<typeof readContext>[0];

const TURN_ID_NOW = "01960001-0001-7001-8001-000000000000";
const TURN_ID_1 = "01960001-0001-7001-8001-000000000001";
const TURN_ID_2 = "01960001-0001-7001-8001-000000000002";
const PROJECT_ID_1 = "01960001-0001-7001-8002-000000000001";
const PROJECT_ID_2 = "01960001-0001-7001-8002-000000000002";
const WORKSPACE_ID = "01960001-0001-7001-8003-000000000001";
const BOT_ID = "01960001-0001-7001-8004-000000000001";

function makeAuthorized(
  overrides: {
    network?: "mainnet" | "preprod";
    reader?: ReadContextAuthorized["reader"];
    askedByKind?: ReadContextAuthorized["askedByKind"];
  } = {},
): ReadContextAuthorized {
  return {
    turn: { id: TURN_ID_NOW, sokoBotId: BOT_ID, workspaceId: WORKSPACE_ID },
    reader: overrides.reader ?? {
      userId: "user-1",
      audience: "TEAMMATE",
      sharedScope: null,
    },
    askedByKind:
      "askedByKind" in overrides ? overrides.askedByKind : "TEAMMATE",
    scope: createNetworkScope(overrides.network ?? "mainnet"),
  };
}

/** Recursively collects SQL text and bound values from a Prisma tagged-template call. */
function flattenTaggedSql(args: readonly unknown[]): {
  sql: string;
  values: unknown[];
} {
  const [first, ...rest] = args;
  const strings = Array.isArray(first) ? first.map(String) : [];
  let sql = "";
  const values: unknown[] = [];
  const appendValue = (value: unknown) => {
    if (
      value &&
      typeof value === "object" &&
      "strings" in value &&
      "values" in value &&
      Array.isArray(value.strings) &&
      Array.isArray(value.values)
    ) {
      const nested = flattenTaggedSql([value.strings, ...value.values]);
      sql += nested.sql;
      values.push(...nested.values);
      return;
    }
    sql += "?";
    values.push(value);
  };
  for (let i = 0; i < strings.length; i += 1) {
    sql += strings[i];
    if (i < rest.length) appendValue(rest[i]);
  }
  return { sql, values };
}

beforeEach(() => {
  vi.clearAllMocks();
  sharedLayout.value = true;
  preprodOn.value = false;
  turnFindUnique.mockResolvedValue({
    source: "CHAT",
    askedByUserId: "user-2",
    destinationRoomId: null,
    chatMention: { message: { roomId: "room-1" } },
  });
  scopeMock.mockReturnValue({
    recentTurnWhere: { scoped: true },
    projectWhere: { workspaceId: WORKSPACE_ID },
    taskWhere: {},
    jobWhere: { ownerId: "user-1" },
  });
});

describe("readContext", () => {
  it("reads the conversation with the packet's own filters, never the current turn", async () => {
    const at = new Date("2026-11-01T10:00:00Z");
    turnFindMany.mockResolvedValue([
      {
        id: TURN_ID_2,
        source: "CHAT",
        userMessage: "Budget?",
        finalAnswer: "14,500 EUR",
        createdAt: at,
      },
      {
        id: TURN_ID_1,
        source: "CHAT",
        userMessage: "x",
        finalAnswer: "y",
        createdAt: at,
      },
    ]);
    const result = await readContext(makeAuthorized(), {
      section: "conversation",
      query: "budget lisbon",
      limit: 1,
    });
    expect(scopeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        audience: "TEAMMATE",
        askedByUserId: "user-2",
        roomId: "room-1",
      }),
    );
    const [{ where }] = turnFindMany.mock.calls[0];
    expect(where.AND).toEqual(
      expect.arrayContaining([{ scoped: true }, { id: { not: TURN_ID_NOW } }]),
    );
    // scope, not this turn, no cursor, one entry per query word
    expect(where.AND).toHaveLength(5);
    expect(result).toEqual({
      turns: [
        {
          id: TURN_ID_2,
          at: at.toISOString(),
          source: "CHAT",
          message: "Budget?",
          answer: "14,500 EUR",
        },
      ],
      next: `${at.toISOString()}|${TURN_ID_2}`,
    });
  });

  it("fails closed to TEAMMATE when reader.audience or askedByKind is undefined", async () => {
    turnFindUnique.mockResolvedValue({
      source: "CHAT",
      askedByUserId: "user-2",
      destinationRoomId: "room-dest",
      chatMention: null,
    });
    turnFindMany.mockResolvedValue([]);

    await readContext(
      makeAuthorized({
        reader: { userId: "user-1", audience: undefined, sharedScope: null },
        askedByKind: undefined,
      }),
      { section: "conversation" },
    );

    expect(scopeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        audience: "TEAMMATE",
        askedByKind: "TEAMMATE",
        roomId: "room-dest",
      }),
    );
  });

  it("scopes conversation reads by Preprod network history filter", async () => {
    preprodOn.value = true;
    turnFindMany.mockResolvedValue([]);
    await readContext(makeAuthorized({ network: "preprod" }), {
      section: "conversation",
    });
    const [{ where }] = turnFindMany.mock.calls[0];
    expect(where.AND).toContainEqual({ network: "preprod" });
  });

  it("pages on (time, id), so a sibling with the same time is not skipped", async () => {
    turnFindMany.mockResolvedValue([]);
    const at = "2026-11-01T10:00:00.000Z";
    await readContext(makeAuthorized(), {
      section: "conversation",
      cursor: `${at}|${TURN_ID_2}`,
    });
    const [{ where }] = turnFindMany.mock.calls[0];
    expect(where.AND).toContainEqual({
      OR: [
        { createdAt: { lt: new Date(at) } },
        { createdAt: new Date(at), id: { lt: TURN_ID_2 } },
      ],
    });
  });

  it("returns only what fits and continues right after it, never past unread turns", async () => {
    const long = "word ".repeat(400);
    const rows = Array.from({ length: 26 }, (_, index) => ({
      id: `01960001-0001-7001-8001-0000000000${String(25 - index).padStart(2, "0")}`,
      source: "CHAT",
      userMessage: long,
      finalAnswer: long,
      createdAt: new Date(Date.UTC(2026, 10, 1, 10, 0, 59 - index)),
    }));
    turnFindMany.mockResolvedValue(rows);
    const result = (await readContext(makeAuthorized(), {
      section: "conversation",
      limit: 25,
    })) as { turns: { id: string }[]; next: string };
    expect(JSON.stringify(result).length).toBeLessThan(16_384);
    const last = rows[result.turns.length - 1];
    expect(result.turns.length).toBeLessThan(25);
    expect(result.next).toBe(`${last?.createdAt.toISOString()}|${last?.id}`);
  });

  it("shows the part of a long answer around the query match", async () => {
    turnFindMany.mockResolvedValue([
      {
        id: TURN_ID_1,
        source: "CHAT",
        userMessage: "Where is it?",
        finalAnswer: `${"filler ".repeat(200)}SECRET_NEEDLE here`,
        createdAt: new Date("2026-11-01T10:00:00Z"),
      },
    ]);
    const result = (await readContext(makeAuthorized(), {
      section: "conversation",
      query: "secret_needle",
    })) as { turns: { answer: string }[] };
    expect(result.turns[0]?.answer).toContain("SECRET_NEEDLE");
  });

  it("pages Projects with a cursor and finds words of the summary", async () => {
    const at = new Date("2026-11-02T09:00:00Z");
    const project = (id: string) => ({
      id,
      name: id,
      briefing: "Lisbon launch",
      updatedAt: at,
      _count: { tasks: 0 },
    });
    projectFindMany.mockResolvedValue([
      project(PROJECT_ID_2),
      project(PROJECT_ID_1),
    ]);
    const first = (await readContext(makeAuthorized(), {
      section: "projects",
      query: "lisbon",
      limit: 1,
    })) as { next: string };
    expect(first.next).toBe(`${at.toISOString()}|${PROJECT_ID_2}`);
    await readContext(makeAuthorized(), {
      section: "projects",
      cursor: first.next,
    });
    const [{ where: firstWhere }] = projectFindMany.mock.calls[0];
    expect(firstWhere.AND.at(-1)).toEqual({
      OR: [
        { name: { contains: "lisbon", mode: "insensitive" } },
        { briefing: { contains: "lisbon", mode: "insensitive" } },
      ],
    });
    const [{ where: secondWhere }] = projectFindMany.mock.calls[1];
    expect(secondWhere.AND).toContainEqual({
      OR: [
        { updatedAt: { lt: at } },
        { updatedAt: at, id: { lt: PROJECT_ID_2 } },
      ],
    });
  });

  it("reads jobs via authorized.scope.networkDb on the shared schema and computes Core status", async () => {
    const at = new Date("2026-11-03T12:00:00Z");
    jobFindMany.mockResolvedValue([
      {
        id: "job-open",
        name: "Market sizing",
        projectId: PROJECT_ID_1,
        jobType: "PAID",
        refundedTransactionId: null,
        createdAt: at,
        updatedAt: at,
        payByTime: null,
        submitResultTime: null,
        externalDisputeUnlockTime: null,
        purchase: { onChainStatus: "FUNDS_LOCKED", nextAction: "NONE" },
        events: [
          {
            status: "AWAITING_INPUT",
            input: null,
            inputSchema: "{}",
            createdAt: at,
          },
        ],
      },
      {
        id: "job-refunded",
        name: "Refunded run",
        projectId: null,
        jobType: "PAID",
        refundedTransactionId: "tx-refund",
        createdAt: at,
        updatedAt: at,
        payByTime: null,
        submitResultTime: null,
        externalDisputeUnlockTime: null,
        purchase: { onChainStatus: "FUNDS_LOCKED", nextAction: "NONE" },
        events: [
          {
            status: "AWAITING_INPUT",
            input: null,
            inputSchema: "{}",
            createdAt: at,
          },
        ],
      },
    ]);

    const result = await readContext(
      makeAuthorized({
        reader: { userId: "user-1", audience: "OWNER", sharedScope: null },
        askedByKind: "OWNER",
      }),
      { section: "jobs", query: "market", limit: 2 },
    );

    expect(networkQueryRaw).not.toHaveBeenCalled();
    expect(jobFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 3,
        where: {
          AND: expect.arrayContaining([
            { ownerId: "user-1", workspaceId: WORKSPACE_ID },
            { OR: [{ name: { contains: "market", mode: "insensitive" } }] },
          ]),
        },
      }),
    );
    expect(result).toEqual({
      jobs: [
        {
          id: "job-open",
          name: "Market sizing",
          status: "input_required",
          projectId: PROJECT_ID_1,
          updatedAt: at.toISOString(),
        },
        {
          id: "job-refunded",
          name: "Refunded run",
          status: "refund_resolved",
          projectId: null,
          updatedAt: at.toISOString(),
        },
      ],
    });
  });

  it("reads jobs via split-schema SQL with cursor, escaped ILIKE pattern, and hydrated purchase status", async () => {
    sharedLayout.value = false;
    const at = new Date("2026-11-03T12:00:00.000Z");
    const cursorAt = "2026-11-03T13:00:00.000Z";
    networkQueryRaw.mockResolvedValue([
      {
        id: "job-split-1",
        name: "100%_wild\\card",
        jobType: "PAID",
        projectId: PROJECT_ID_1,
        updatedAt: at,
        createdAt: at,
        payByTime: null,
        submitResultTime: null,
        externalDisputeUnlockTime: null,
        refundedTransactionId: null,
        purchase: {
          id: "purchase-1",
          createdAt: "2026-11-03T12:00:00.000",
          updatedAt: "2026-11-03T12:00:00.000",
          externalId: "ext-1",
          jobId: "job-split-1",
          onChainStatus: "FUNDS_LOCKED",
          onChainTransactionHash: null,
          onChainTransactionStatus: null,
          resultHash: null,
          nextAction: "NONE",
          nextActionErrorType: null,
          nextActionErrorNote: null,
          errorNote: null,
          errorNoteKey: null,
        },
        eventStatus: "AWAITING_INPUT",
        eventInputId: null,
        eventInputSchema: "{}",
        eventCreatedAt: at,
      },
      {
        id: "job-split-2",
        name: "100%_wild\\card refund",
        jobType: "PAID",
        projectId: null,
        updatedAt: at,
        createdAt: at,
        payByTime: null,
        submitResultTime: null,
        externalDisputeUnlockTime: null,
        refundedTransactionId: null,
        purchase: {
          id: "purchase-2",
          createdAt: "2026-11-03T12:00:00.000",
          updatedAt: "2026-11-03T12:00:00.000",
          externalId: "ext-2",
          jobId: "job-split-2",
          onChainStatus: "REFUND_WITHDRAWN",
          onChainTransactionHash: null,
          onChainTransactionStatus: null,
          resultHash: null,
          nextAction: "NONE",
          nextActionErrorType: null,
          nextActionErrorNote: null,
          errorNote: null,
          errorNoteKey: null,
        },
        eventStatus: "AWAITING_INPUT",
        eventInputId: null,
        eventInputSchema: "{}",
        eventCreatedAt: at,
      },
    ]);

    const result = await readContext(makeAuthorized(), {
      section: "jobs",
      query: "100%_wild\\card",
      cursor: `${cursorAt}|job-prev`,
      limit: 1,
    });

    expect(jobFindMany).not.toHaveBeenCalled();
    expect(networkQueryRaw).toHaveBeenCalledOnce();
    const { sql, values } = flattenTaggedSql(networkQueryRaw.mock.calls[0]);
    expect(sql).toContain("to_jsonb(p) AS purchase");
    expect(sql).toContain("ILIKE ? ESCAPE '\\'");
    expect(sql).toContain(
      'j."updatedAt" < ? OR (j."updatedAt" = ? AND j.id < ?)',
    );
    expect(values).toContain(WORKSPACE_ID);
    expect(values).toContain("%100\\%\\_wild\\\\card%");
    expect(values).toContainEqual(new Date(cursorAt));
    expect(values).toContain("job-prev");
    expect(result).toEqual({
      jobs: [
        {
          id: "job-split-1",
          name: "100%_wild\\card",
          status: "input_required",
          projectId: PROJECT_ID_1,
          updatedAt: at.toISOString(),
        },
      ],
      next: `${at.toISOString()}|job-split-1`,
    });
  });

  it("refuses a cursor it did not hand out, including malformed non-UUID ids on UUID sections", async () => {
    await expect(
      readContext(makeAuthorized(), { section: "jobs", cursor: "yesterday" }),
    ).rejects.toThrow(/cursor/);
    await expect(
      readContext(makeAuthorized(), {
        section: "projects",
        cursor: "2026-11-01T10:00:00.000Z|not-a-uuid",
      }),
    ).rejects.toThrow(/cursor/);
    await expect(
      readContext(makeAuthorized(), {
        section: "conversation",
        cursor: "2026-11-01T10:00:00.000Z|not-a-uuid",
      }),
    ).rejects.toThrow(/cursor/);
    expect(projectFindMany).not.toHaveBeenCalled();
    expect(turnFindMany).not.toHaveBeenCalled();
  });

  it("narrows by a one-letter query instead of returning everything", async () => {
    turnFindMany.mockResolvedValue([]);
    await readContext(makeAuthorized(), {
      section: "conversation",
      query: "X",
    });
    const [{ where }] = turnFindMany.mock.calls[0];
    // scope, not this turn, no cursor, and the one word
    expect(where.AND).toHaveLength(4);
    expect(where.AND.at(-1)).toEqual({
      OR: [
        { userMessage: { contains: "X", mode: "insensitive" } },
        { finalAnswer: { contains: "X", mode: "insensitive" } },
      ],
    });
  });

  it("names the sections when the input is wrong", async () => {
    await expect(
      readContext(makeAuthorized(), { section: "tasks" }),
    ).rejects.toThrow(/conversation, projects or jobs/);
  });
});
