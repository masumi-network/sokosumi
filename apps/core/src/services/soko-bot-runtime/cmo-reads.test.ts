import { deflateRawSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  turnFind: vi.fn(),
  findCuso: vi.fn(),
  reports: vi.fn(),
  workingStrategy: vi.fn(),
  strategyVersionForProject: vi.fn(),
  readPlan: vi.fn(),
  moves: vi.fn(),
  snapshotFind: vi.fn(),
  metaBudget: vi.fn(),
}));
// A Cuso version that reads on demand, whatever versions exist.
vi.mock("@sokosumi/soko-bot", async (importActual) => {
  const actual = await importActual<typeof import("@sokosumi/soko-bot")>();
  return {
    ...actual,
    getSokoBotVersion: (id: string | null) =>
      id === "cmo-reads"
        ? {
            ...actual.getSokoBotVersion("cmo-v21"),
            skills: [
              ...actual.getSokoBotVersion("cmo-v21").skills,
              actual.CMO_CONTEXT_ON_DEMAND_SKILL,
            ],
          }
        : actual.getSokoBotVersion(id),
  };
});
vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotTurn: { findUnique: mocks.turnFind },
    sokoBotContextSnapshot: { findUnique: mocks.snapshotFind },
  },
}));
vi.mock("@/services/cmo-ad-budget.service", () => ({
  withCurrentMetaBudget: mocks.metaBudget,
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  findCusoForBot: mocks.findCuso,
}));
vi.mock("@/services/cmo-reports.service", () => ({
  listCmoReports: mocks.reports,
}));
vi.mock("@/services/cmo-strategy.service", () => ({
  cmoStrategyVersionForProject: mocks.strategyVersionForProject,
  cmoWorkingStrategy: mocks.workingStrategy,
  cmoTurnExecutesPlan: (turn: { clientTurnId: string | null }) =>
    turn.clientTurnId?.startsWith("cmo:production:") ?? false,
}));
vi.mock("@/services/marketing-strategy.service", () => ({
  readMarketingPlan: mocks.readPlan,
}));
vi.mock("@/services/brand-brain.service", () => ({
  parseBrandBrain: (value: unknown) => value ?? null,
}));
vi.mock("@/services/competitor-feed.service", () => ({
  recentCompetitorMoves: mocks.moves,
}));

import {
  persistedToolResult,
  TOOL_RESULT_MAX_BYTES,
} from "@/lib/soko-bot/persisted-value";
import type {
  AuthorizedSokoBotRuntime,
  ExecuteSokoBotToolInput,
} from "../soko-bot-runtime.service";
import {
  CMO_CALENDAR_RESPONSE_CAP_BYTES,
  CMO_READ_CAP_BYTES,
} from "./cmo-calendar-pagination";
import { executeCmoRead } from "./cmo-reads";

const NOW = new Date("2026-12-01T08:00:00Z");

function authorized(
  overrides: { versionId?: string; askedByKind?: string } = {},
): AuthorizedSokoBotRuntime {
  return {
    provenance: { network: "mainnet" },
    turn: {
      id: "turn-1",
      sokoBotId: "bot-1",
      versionId: overrides.versionId ?? "cmo-reads",
    },
    askedByKind: overrides.askedByKind ?? "OWNER",
  } as unknown as AuthorizedSokoBotRuntime;
}

function call(capability: string, input: unknown): ExecuteSokoBotToolInput {
  return { capability, input } as unknown as ExecuteSokoBotToolInput;
}

function piece(index: number, day: number, channel = "linkedin") {
  return {
    id: `piece-${index}`,
    date: `2026-12-${String(day).padStart(2, "0")}`,
    channel,
    format: "post",
    title: `Piece ${index}`,
    status: "drafted",
    pillar: index % 2 ? "Launches" : "How-tos",
    draft: "words ".repeat(200),
  };
}

describe("executeCmoRead", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.metaBudget.mockImplementation(async (_projectId, plan) => plan);
    mocks.snapshotFind.mockResolvedValue({
      packet: { workspace: { marketing: { core: {} } } },
    });
    mocks.turnFind.mockResolvedValue({
      source: "CHAT",
      clientTurnId: "chat:1",
    });
    mocks.findCuso.mockResolvedValue({
      projectId: "project-1",
      brandBrain: {
        summary: "S",
        voice: { tone: "Plain" },
        audience: [],
        products: [],
        competitors: [],
        profile: {
          pricing: {
            headline: "Three plans",
            answer: "From 9 a month",
            findings: [{ text: "Starter costs 9", source: "https://x.io" }],
          },
        },
      },
    });
    mocks.workingStrategy.mockResolvedValue({ approvedAt: NOW });
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      goals: ["More launches"],
      calendar: [
        piece(1, 2),
        piece(2, 3, "x"),
        piece(3, 20),
        piece(4, 22, "x"),
      ],
    });
  });

  it("reads only on a version with an organized context", async () => {
    await expect(
      executeCmoRead(
        call("read_strategy", { part: "goals" }),
        authorized({ versionId: "cmo-v21" }),
        NOW,
      ),
    ).rejects.toThrow(/organized context/);
    await expect(
      executeCmoRead(
        call("read_strategy", { part: "goals" }),
        authorized({ versionId: "v34" }),
        NOW,
      ),
    ).rejects.toThrow(/CMO assistant/);
  });

  it("never reads the plan for a teammate's question", async () => {
    // Core left the plan out of this turn's context.
    mocks.snapshotFind.mockResolvedValue({ packet: { workspace: {} } });
    await expect(
      executeCmoRead(call("read_calendar", {}), authorized(), NOW),
    ).rejects.toThrow(/teammate/);
  });

  // Every member of a shared Cuso asks as a TEAMMATE (ADR 0061); the eval
  // lane's owner was refused the calendar before.
  it("reads for a member whose turn carries the plan", async () => {
    await expect(
      executeCmoRead(
        call("read_strategy", { part: "goals" }),
        authorized({ askedByKind: "TEAMMATE" }),
        NOW,
      ),
    ).resolves.toMatchObject({ part: "goals" });
  });

  it("reads only the bot's own Project", async () => {
    mocks.moves.mockResolvedValue([]);
    await executeCmoRead(call("read_competitor_moves", {}), authorized(), NOW);
    expect(mocks.findCuso).toHaveBeenCalledWith("bot-1");
    expect(mocks.moves).toHaveBeenCalledWith(
      "project-1",
      NOW,
      expect.objectContaining({ take: 60 }),
    );
  });

  it("reads a range, narrowed by network, in full", async () => {
    const result = (await executeCmoRead(
      call("read_calendar", {
        from: "2026-12-01",
        to: "2026-12-07",
        network: "X",
      }),
      authorized(),
      NOW,
    )) as { pieces: { id: string; draft: string }[]; matched: number };
    expect(result.pieces.map((entry) => entry.id)).toEqual(["piece-2"]);
    expect(result.pieces[0]?.draft).toContain("words");
    expect(result.matched).toBe(1);
  });

  it("finds named pieces by id across the month", async () => {
    const result = (await executeCmoRead(
      call("read_calendar", { ids: ["piece-3", "piece-4"] }),
      authorized(),
      NOW,
    )) as { pieces: { id: string }[] };
    expect(result.pieces.map((entry) => entry.id)).toEqual([
      "piece-3",
      "piece-4",
    ]);
  });

  it("refuses a range longer than a month", async () => {
    await expect(
      executeCmoRead(
        call("read_calendar", { from: "2026-12-01", to: "2027-02-01" }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/at most 31 days/);
  });

  it("stops at the cap and counts the rest", async () => {
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: Array.from({ length: 200 }, (_, index) => piece(index, 2)),
    });
    const result = (await executeCmoRead(
      call("read_calendar", { from: "2026-12-02", to: "2026-12-02" }),
      authorized(),
      NOW,
    )) as { pieces: unknown[]; more: number; note: string };
    expect(
      Buffer.byteLength(JSON.stringify(result), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(
      Buffer.byteLength(JSON.stringify(result.pieces), "utf8"),
    ).toBeLessThanOrEqual(CMO_READ_CAP_BYTES);
    expect(result.pieces.length + result.more).toBe(200);
    expect(result.note).toMatch(/narrower range/);
  });

  it("says when nothing matches rather than leaving it to a guess", async () => {
    const result = (await executeCmoRead(
      call("read_calendar", { from: "2026-12-10", to: "2026-12-12" }),
      authorized(),
      NOW,
    )) as { note: string };
    expect(result.note).toMatch(/No piece matches/);
  });

  it("reads the approved version while it carries out the plan", async () => {
    mocks.turnFind.mockResolvedValue({
      source: "EVENT",
      clientTurnId: "cmo:production:bot:1:0",
    });
    await executeCmoRead(
      call("read_strategy", { part: "goals" }),
      authorized(),
      NOW,
    );
    expect(mocks.workingStrategy).toHaveBeenCalledWith("project-1", true);
  });

  it("reads the plan with the Meta budget the account holds now", async () => {
    mocks.metaBudget.mockImplementation(async (_projectId, plan) => ({
      ...plan,
      goals: ["Stamped"],
    }));
    const result = await executeCmoRead(
      call("read_strategy", { part: "goals" }),
      authorized(),
      NOW,
    );
    expect(mocks.metaBudget).toHaveBeenCalledWith(
      "project-1",
      expect.objectContaining({ month: "2026-12" }),
    );
    expect(JSON.stringify(result)).toContain("Stamped");
  });

  it("reads a Brand Brain section with every finding", async () => {
    const result = (await executeCmoRead(
      call("read_brand_brain", { part: "pricing" }),
      authorized(),
      NOW,
    )) as { value: { findings: { text: string }[] } };
    expect(result.value.findings[0]?.text).toBe("Starter costs 9");
  });

  it("lists reports, then reads one by id", async () => {
    mocks.reports.mockResolvedValue([
      {
        id: "r-1",
        at: "2026-11-30T09:00:00Z",
        kind: "daily",
        headline: "Daily",
        done: [],
        upNext: [],
        changes: [],
        turnId: null,
      },
      {
        id: "r-2",
        at: "2026-11-23T09:00:00Z",
        kind: "weekly",
        headline: "LinkedIn carried the week",
        results: "LinkedIn reached 4,210 people.",
        previousVersionId: "v-old",
        done: [],
        upNext: [],
        changes: [],
        turnId: null,
      },
    ]);
    const listed = (await executeCmoRead(
      call("read_report", { kind: "weekly" }),
      authorized(),
      NOW,
    )) as { reports: { id: string }[] };
    expect(listed.reports.map((report) => report.id)).toEqual(["r-2"]);
    const one = (await executeCmoRead(
      call("read_report", { id: "r-2" }),
      authorized(),
      NOW,
    )) as { report: Record<string, unknown> };
    expect(one.report.results).toBe("LinkedIn reached 4,210 people.");
    expect(one.report.previousVersionId).toBeUndefined();
    await expect(
      executeCmoRead(call("read_report", { id: "nope" }), authorized(), NOW),
    ).rejects.toThrow(/No report has this id/);
  });

  it("streams a single >24 KiB multilingual carousel entry via offset chunks and supports fields projection", async () => {
    const versionId = "01960001-0001-7001-8001-000000000111";
    const largeCarousel = {
      id: "carousel-zh-big",
      date: "2026-12-08",
      channel: "instagram",
      format: "carousel",
      title: "大型多语言轮播",
      status: "idea",
      brief: "重点介绍产品特性与定价详情",
      slides: Array.from(
        { length: 10 },
        (_, i) =>
          `第${i + 1}页 🚀 ${"多语言内容详情".repeat(130)} ${i === 9 ? "尾页旧价$19" : ""}`,
      ),
    };
    expect(
      Buffer.byteLength(JSON.stringify(largeCarousel), "utf8"),
    ).toBeGreaterThan(CMO_READ_CAP_BYTES);
    mocks.workingStrategy.mockResolvedValue({ id: versionId, approvedAt: NOW });
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [largeCarousel],
    });

    // Narrowing with fields returns structured fields directly when under 24 KiB.
    const projected = (await executeCmoRead(
      call("read_calendar", {
        ids: ["carousel-zh-big"],
        fields: ["title", "brief"],
      }),
      authorized(),
      NOW,
    )) as { pieces: Record<string, unknown>[]; matched: number };
    expect(projected.matched).toBe(1);
    expect(projected.pieces).toEqual([
      {
        id: "carousel-zh-big",
        title: "大型多语言轮播",
        brief: "重点介绍产品特性与定价详情",
      },
    ]);

    // Exact-ID full read never returns pieces: []; chunked offset reads reconstruct the full entry.
    const chunks: string[] = [];
    let offset: number | undefined;
    let steps = 0;
    while (steps < 10) {
      steps += 1;
      const page = (await executeCmoRead(
        call("read_calendar", {
          ids: ["carousel-zh-big"],
          ...(offset !== undefined ? { offset } : {}),
        }),
        authorized(),
        NOW,
      )) as {
        pieces: {
          id: string;
          partial: boolean;
          offset: number;
          nextOffset: number | null;
          chunk: string;
          availableFields: string[];
        }[];
        matched: number;
        note: string;
      };
      expect(page.matched).toBe(1);
      expect(page.pieces).toHaveLength(1);
      expect(
        Buffer.byteLength(JSON.stringify(page), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      expect(
        Buffer.byteLength(JSON.stringify(page.pieces), "utf8"),
      ).toBeLessThanOrEqual(CMO_READ_CAP_BYTES);
      const part = page.pieces[0]!;
      expect(part.id).toBe("carousel-zh-big");
      expect(part.partial).toBe(true);
      expect(part.chunk.isWellFormed()).toBe(true);
      expect(part.availableFields).toContain("slides");
      chunks.push(part.chunk);
      if (part.nextOffset === null) break;
      expect(part.nextOffset).toBeGreaterThan(part.offset);
      expect(page.note).toContain(`offset: ${part.nextOffset}`);
      offset = part.nextOffset;
    }
    expect(steps).toBeGreaterThan(1);
    const reconstructed = JSON.parse(chunks.join("")) as typeof largeCarousel;
    expect(reconstructed).toEqual(largeCarousel);
    expect(reconstructed.slides[9]).toContain("尾页旧价$19");
  });

  it("resolves project-scoped versionId on read_calendar and rejects unknown/cross-project versionId", async () => {
    const approvedId = "01960001-0001-7001-8001-000000000222";
    const otherProjectVersionId = "01960001-0001-7001-8001-000000000333";
    mocks.strategyVersionForProject.mockImplementation(
      async (projectId: string, versionId: string) =>
        projectId === "project-1" && versionId === approvedId
          ? { id: approvedId, approvedAt: NOW }
          : null,
    );
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [{ ...piece(1, 5), brief: "Approved price $29/mo" }],
    });

    const result = (await executeCmoRead(
      call("read_calendar", { versionId: approvedId, ids: ["piece-1"] }),
      authorized(),
      NOW,
    )) as {
      strategy: { versionId?: string; approved: boolean };
      pieces: { brief: string }[];
    };
    expect(mocks.strategyVersionForProject).toHaveBeenCalledWith(
      "project-1",
      approvedId,
    );
    expect(mocks.workingStrategy).not.toHaveBeenCalled();
    expect(result.strategy).toMatchObject({
      versionId: approvedId,
      approved: true,
    });
    expect(result.pieces[0]?.brief).toBe("Approved price $29/mo");

    await expect(
      executeCmoRead(
        call("read_calendar", {
          versionId: otherProjectVersionId,
          ids: ["piece-1"],
        }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/No strategy version with this id exists/);
  });

  it("fits the entire serialized read_calendar response under both 16 KiB audit and 24 KiB read caps with 20 multilingual 55-char IDs and bounds 40 worst-case IDs", async () => {
    const versionId = "01960001-0001-7001-8001-000000000444";
    const largeId = `轮播${"多语言定价轮播条目".repeat(6)}`.slice(0, 55);
    expect(largeId.length).toBe(55);
    const otherIds = Array.from({ length: 19 }, (_, i) => {
      const id =
        `条目${String(i + 1).padStart(2, "0")}${"多语言日程标志".repeat(8)}`.slice(
          0,
          55,
        );
      expect(id.length).toBe(55);
      return id;
    });
    const all20Ids = [largeId, ...otherIds];
    const largeCarousel = {
      id: largeId,
      date: "2026-12-08",
      channel: "instagram",
      format: "carousel",
      title: "大型多语言轮播",
      status: "idea",
      brief: "重点介绍产品特性与定价详情",
      slides: Array.from(
        { length: 10 },
        (_, i) =>
          `第${i + 1}页 🚀 ${"多语言内容详情".repeat(130)} ${i === 9 ? "尾页旧价$19" : ""}`,
      ),
    };
    const otherEntries = otherIds.map((id, i) => ({
      ...piece(i + 1, 2 + (i % 10)),
      id,
      draft: "short copy",
    }));
    mocks.strategyVersionForProject.mockResolvedValue({
      id: versionId,
      approvedAt: NOW,
    });
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [largeCarousel, ...otherEntries],
    });

    const firstPage = (await executeCmoRead(
      call("read_calendar", { versionId, ids: all20Ids }),
      authorized(),
      NOW,
    )) as {
      strategy: { versionId?: string; approved: boolean };
      ids: string[];
      pieces: {
        id: string;
        partial: boolean;
        offset: number;
        nextOffset: number | null;
        chunk: string;
      }[];
      matched: number;
      more: number;
      remainingIds: string[];
      note: string;
    };
    const serializedBytes = Buffer.byteLength(
      JSON.stringify(firstPage),
      "utf8",
    );
    expect(serializedBytes).toBeLessThanOrEqual(
      CMO_CALENDAR_RESPONSE_CAP_BYTES,
    );
    expect(serializedBytes).toBeLessThanOrEqual(TOOL_RESULT_MAX_BYTES);
    expect(serializedBytes).toBeLessThanOrEqual(CMO_READ_CAP_BYTES);
    expect(firstPage.strategy.versionId).toBe(versionId);
    expect(firstPage.matched).toBe(20);
    expect(firstPage.more).toBe(19);
    expect(firstPage.remainingIds).toEqual(otherIds);
    expect(firstPage.pieces).toHaveLength(1);
    expect(firstPage.pieces[0]?.partial).toBe(true);
    expect(firstPage.pieces[0]?.nextOffset).toBeGreaterThan(0);

    // Persisted audit row stores the entire page intact (no truncated preview).
    const persisted = persistedToolResult(firstPage, "read_calendar") as Record<
      string,
      unknown
    >;
    expect(persisted.truncated).toBeUndefined();
    expect(persisted.preview).toBeUndefined();
    expect(persisted).toEqual(firstPage);

    // Worst-case 40 x 64-char 4-byte emoji IDs still fit under cap with whole IDs only.
    const emojiIds = Array.from({ length: 40 }, (_, i) =>
      `${String(i).padStart(2, "0")}${"🚀".repeat(31)}`.slice(0, 64),
    );
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [
        { ...largeCarousel, id: emojiIds[0]! },
        ...emojiIds.slice(1).map((id, i) => ({
          ...piece(i + 1, 2 + (i % 10)),
          id,
          draft: "x",
        })),
      ],
    });
    const worstCase = (await executeCmoRead(
      call("read_calendar", { versionId, ids: emojiIds }),
      authorized(),
      NOW,
    )) as {
      ids: string[];
      idsMore?: number;
      remainingIds?: string[];
      remainingIdsMore?: number;
      pieces: { chunk: string; nextOffset: number | null }[];
    };
    expect(
      Buffer.byteLength(JSON.stringify(worstCase), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(worstCase.pieces[0]?.chunk.length).toBeGreaterThan(0);
    expect(worstCase.pieces[0]?.nextOffset).toBeGreaterThan(0);
    expect((worstCase.ids?.length ?? 0) + (worstCase.idsMore ?? 0)).toBe(40);
    expect(
      (worstCase.remainingIds?.length ?? 0) + (worstCase.remainingIdsMore ?? 0),
    ).toBe(39);
    for (const id of worstCase.ids ?? []) expect(emojiIds).toContain(id);
    for (const id of worstCase.remainingIds ?? [])
      expect(emojiIds).toContain(id);
  });

  it("paginates 96 identical-filter range entries via a self-contained version-pinned cursor through entry 96 even after live status changes", async () => {
    const versionId = "01960001-0001-7001-8001-000000000555";
    const otherVersionId = "01960001-0001-7001-8001-000000000666";
    const sameSlotEntries = Array.from({ length: 96 }, (_, i) => ({
      id: `same-slot-${String(i + 1).padStart(2, "0")}`,
      date: "2026-12-08",
      time: "09:00",
      channel: "x",
      format: "post",
      title: `Launch piece ${i + 1}`,
      status: "idea",
      pillar: "Launches",
      brief: `Same-slot brief ${i + 1}`,
      draft: `Launch draft ${i + 1} `.repeat(30),
    }));
    mocks.workingStrategy.mockResolvedValue({ id: versionId, approvedAt: NOW });
    mocks.strategyVersionForProject.mockImplementation(
      async (projectId: string, requestedId: string) =>
        projectId === "project-1" && requestedId === versionId
          ? { id: versionId, approvedAt: NOW }
          : null,
    );
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: sameSlotEntries,
    });

    type RangePage = {
      strategy: { versionId?: string; approved: boolean };
      from: string;
      to: string;
      pieces: { id: string; partial?: boolean; nextOffset?: number | null }[];
      matched: number;
      more?: number;
      nextCursor?: string;
      note?: string;
    };

    // fields: ["id"] stops at the 95-piece collection cap and returns a self-contained cursor for entry 96.
    const page1 = (await executeCmoRead(
      call("read_calendar", {
        from: "2026-12-08",
        to: "2026-12-08",
        network: "x",
        pillar: "Launches",
        status: "idea",
        fields: ["id"],
      }),
      authorized(),
      NOW,
    )) as RangePage;
    expect(
      Buffer.byteLength(JSON.stringify(page1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(persistedToolResult(page1, "read_calendar")).toEqual(page1);
    expect(page1.matched).toBe(96);
    expect(page1.pieces).toHaveLength(95);
    expect(page1.more).toBe(1);
    expect(page1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(page1.note).toContain("read_calendar({ cursor: nextCursor })");

    // Simulate production writing entry 1 (idea -> draft) between pages while calling read_calendar({ cursor }) ALONE.
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: sameSlotEntries.map((entry, idx) =>
        idx === 0 ? { ...entry, status: "draft" } : entry,
      ),
    });
    const page2 = (await executeCmoRead(
      call("read_calendar", { cursor: page1.nextCursor }),
      authorized(),
      NOW,
    )) as RangePage;
    expect(mocks.strategyVersionForProject).toHaveBeenCalledWith(
      "project-1",
      versionId,
    );
    expect(
      Buffer.byteLength(JSON.stringify(page2), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(persistedToolResult(page2, "read_calendar")).toEqual(page2);
    expect(page2.strategy.versionId).toBe(versionId);
    expect(page2.from).toBe("2026-12-08");
    expect(page2.to).toBe("2026-12-08");
    expect(page2.matched).toBe(95);
    expect(page2.pieces).toEqual([{ id: "same-slot-96" }]);
    expect(page2.more).toBeUndefined();
    expect(page2.nextCursor).toBeUndefined();
    expect([...page1.pieces, ...page2.pieces].map((p) => p.id)).toEqual(
      sameSlotEntries.map((e) => e.id),
    );

    // Repeating matching explicit filters alongside cursor also succeeds.
    const page2Repeated = (await executeCmoRead(
      call("read_calendar", {
        versionId,
        from: "2026-12-08",
        to: "2026-12-08",
        network: "X",
        pillar: "launches",
        status: "IDEA",
        fields: ["id"],
        cursor: page1.nextCursor,
      }),
      authorized(),
      NOW,
    )) as RangePage;
    expect(page2Repeated.pieces).toEqual([{ id: "same-slot-96" }]);

    // Multi-page full range read passing ONLY { cursor } on subsequent pages traverses all 96 entries.
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: sameSlotEntries,
    });
    const seenFullIds: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    while (pages < 40) {
      pages += 1;
      const page = (await executeCmoRead(
        call(
          "read_calendar",
          cursor
            ? { cursor }
            : {
                from: "2026-12-08",
                to: "2026-12-08",
                network: "x",
                pillar: "Launches",
                status: "idea",
              },
        ),
        authorized(),
        NOW,
      )) as RangePage;
      expect(
        Buffer.byteLength(JSON.stringify(page), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      expect(persistedToolResult(page, "read_calendar")).toEqual(page);
      expect(page.from).toBe("2026-12-08");
      expect(page.to).toBe("2026-12-08");
      expect(page.pieces.length).toBeGreaterThan(0);
      seenFullIds.push(...page.pieces.map((p) => p.id));
      if (!page.nextCursor) {
        expect(page.more).toBeUndefined();
        break;
      }
      cursor = page.nextCursor;
    }
    expect(pages).toBeGreaterThan(2);
    expect(seenFullIds).toEqual(sameSlotEntries.map((e) => e.id));

    // Live reschedules reorder readMarketingPlan's (date, time) calendar, yet
    // immutable entry-id keyset pagination neither skips unread entries moved
    // earlier nor duplicates already-read entries moved later.
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [
        { ...sameSlotEntries[95]!, time: "08:59" },
        ...sameSlotEntries.slice(0, 95),
      ],
    });
    const afterUnreadEarlier = (await executeCmoRead(
      call("read_calendar", { cursor: page1.nextCursor }),
      authorized(),
      NOW,
    )) as RangePage;
    expect(afterUnreadEarlier.matched).toBe(96);
    expect(afterUnreadEarlier.pieces).toEqual([{ id: "same-slot-96" }]);
    expect(afterUnreadEarlier.more).toBeUndefined();
    expect(afterUnreadEarlier.nextCursor).toBeUndefined();

    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [
        ...sameSlotEntries.slice(1, 96),
        { ...sameSlotEntries[0]!, time: "09:01" },
      ],
    });
    const afterReadLater = (await executeCmoRead(
      call("read_calendar", { cursor: page1.nextCursor }),
      authorized(),
      NOW,
    )) as RangePage;
    expect(afterReadLater.matched).toBe(96);
    expect(afterReadLater.pieces).toEqual([{ id: "same-slot-96" }]);
    expect(afterReadLater.more).toBeUndefined();

    // Even if the boundary entry itself moves to another day, continuation still returns entry 96 cleanly.
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: sameSlotEntries.map((entry) =>
        entry.id === "same-slot-95" ? { ...entry, date: "2026-12-09" } : entry,
      ),
    });
    const afterBoundaryMoved = (await executeCmoRead(
      call("read_calendar", { cursor: page1.nextCursor }),
      authorized(),
      NOW,
    )) as RangePage;
    expect(afterBoundaryMoved.matched).toBe(95);
    expect(afterBoundaryMoved.pieces).toEqual([{ id: "same-slot-96" }]);

    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: sameSlotEntries,
    });
    const decodedPage1Cursor = JSON.parse(
      Buffer.from(page1.nextCursor!.slice("v1.".length), "base64url").toString(
        "utf8",
      ),
    ) as Record<string, unknown>;
    const pastEndCursor = `v1.${Buffer.from(
      JSON.stringify({
        ...decodedPage1Cursor,
        afterId: "same-slot-96",
      }),
      "utf8",
    ).toString("base64url")}`;
    const pastEnd = (await executeCmoRead(
      call("read_calendar", { cursor: pastEndCursor }),
      authorized(),
      NOW,
    )) as RangePage;
    expect(pastEnd.matched).toBe(96);
    expect(pastEnd.pieces).toEqual([]);
    expect(pastEnd.note).toMatch(/No more pieces match after this cursor/);

    // Approving a pending strategy between pages changes IDs from planning IDs to SocialPost UUIDs:
    // cursor continuation must fail closed and request a restart instead of silently returning [].
    const pendingVersionId = "01960001-0001-7001-8001-000000000777";
    let pendingApprovedAt: Date | null = null;
    let versionApprovedAt: Date | null = NOW;
    mocks.strategyVersionForProject.mockImplementation(
      async (projectId: string, requestedId: string) => {
        if (projectId !== "project-1") return null;
        if (requestedId === versionId) {
          return { id: versionId, approvedAt: versionApprovedAt };
        }
        if (requestedId === pendingVersionId) {
          return { id: pendingVersionId, approvedAt: pendingApprovedAt };
        }
        return null;
      },
    );
    const pendingPage1 = (await executeCmoRead(
      call("read_calendar", {
        versionId: pendingVersionId,
        from: "2026-12-08",
        to: "2026-12-08",
        network: "x",
        pillar: "Launches",
        status: "idea",
        fields: ["id"],
      }),
      authorized(),
      NOW,
    )) as RangePage;
    expect(pendingPage1.strategy.approved).toBe(false);
    expect(pendingPage1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    pendingApprovedAt = new Date(NOW.getTime() + 1_000);
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: sameSlotEntries.map((entry, idx) => ({
        ...entry,
        id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
      })),
    });
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: pendingPage1.nextCursor }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // Approving a replacement strategy clears the previous version's approvedAt (reverting UUIDs
    // back to planning IDs): cursor continuation on the old approved cursor also fails closed.
    versionApprovedAt = null;
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: sameSlotEntries,
    });
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: page1.nextCursor }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // Single-entry mid-read materialization (plan ID -> SocialPost UUID while approvedAt stays unchanged)
    // is caught by idsDigest and fails closed cleanly.
    versionApprovedAt = NOW;
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: sameSlotEntries.map((entry, idx) =>
        idx === 95
          ? {
              ...entry,
              id: "00000000-0000-4000-8000-000000000096",
            }
          : entry,
      ),
    });
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: page1.nextCursor }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: sameSlotEntries,
    });

    // Guard invalid, ids+cursor, mismatched scope filters, and cross-project cursors.
    for (const bad of ["bad", "v1.not-base64!!!", `v1:${versionId}:95`]) {
      await expect(
        executeCmoRead(
          call("read_calendar", { cursor: bad }),
          authorized(),
          NOW,
        ),
      ).rejects.toThrow(/Invalid read_calendar cursor/);
    }
    await expect(
      executeCmoRead(
        call("read_calendar", {
          ids: ["same-slot-01"],
          cursor: page1.nextCursor,
        }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/cannot be combined with ids/);
    await expect(
      executeCmoRead(
        call("read_calendar", {
          versionId: otherVersionId,
          cursor: page1.nextCursor,
        }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/different strategy version/);
    await expect(
      executeCmoRead(
        call("read_calendar", {
          from: "2026-12-09",
          cursor: page1.nextCursor,
        }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/does not match the requested from date/);
    await expect(
      executeCmoRead(
        call("read_calendar", {
          status: "draft",
          cursor: page1.nextCursor,
        }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/does not match the requested status filter/);
    await expect(
      executeCmoRead(
        call("read_calendar", {
          fields: ["title"],
          cursor: page1.nextCursor,
        }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/does not match the requested fields projection/);

    const otherProjectCursor = `v1.${Buffer.from(
      JSON.stringify({
        v: 1,
        versionId: otherVersionId,
        approvedAtMs: NOW.getTime(),
        idsDigest: "aaaaaaaaaaaaaaaaaaaaaa",
        afterId: "same-slot-95",
        from: "2026-12-08",
        to: "2026-12-08",
      }),
      "utf8",
    ).toString("base64url")}`;
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: otherProjectCursor }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/No strategy version with this id exists/);

    // Oversized single entry in a range read emits nextCursor that advances via { cursor } alone.
    const bigEntry = {
      ...sameSlotEntries[0]!,
      id: "big-range-entry-1",
      format: "carousel",
      slides: Array.from(
        { length: 10 },
        (_, i) => `Slide ${i + 1} ${"多语言详情".repeat(160)}`,
      ),
    };
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [bigEntry, sameSlotEntries[95]!],
    });
    const chunkedRange = (await executeCmoRead(
      call("read_calendar", {
        from: "2026-12-08",
        to: "2026-12-08",
        network: "x",
        status: "idea",
      }),
      authorized(),
      NOW,
    )) as RangePage;
    expect(
      Buffer.byteLength(JSON.stringify(chunkedRange), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(chunkedRange.pieces[0]?.partial).toBe(true);
    expect(chunkedRange.pieces[0]?.nextOffset).toBeGreaterThan(0);
    expect(chunkedRange.more).toBe(1);
    expect(chunkedRange.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    const afterBig = (await executeCmoRead(
      call("read_calendar", { cursor: chunkedRange.nextCursor }),
      authorized(),
      NOW,
    )) as RangePage;
    expect(afterBig.pieces.map((p) => p.id)).toEqual(["same-slot-96"]);
    expect(afterBig.more).toBeUndefined();
  });

  it("paginates duplicate planning IDs across range page boundaries via afterOccurrence", async () => {
    const versionId = "01960001-0001-7001-8001-000000000888";
    mocks.workingStrategy.mockResolvedValue({
      id: versionId,
      approvedAt: null,
    });
    mocks.strategyVersionForProject.mockImplementation(
      async (projectId: string, requestedId: string) =>
        projectId === "project-1" && requestedId === versionId
          ? { id: versionId, approvedAt: null }
          : null,
    );

    // Two distinct pieces share the same planning ID straddling Page 1 (95) -> Page 2 (96).
    const dupBoundaryEntries = Array.from({ length: 96 }, (_, idx) => ({
      id:
        idx >= 94
          ? "same-slot-dup"
          : `same-slot-${String(idx + 1).padStart(2, "0")}`,
      date: "2026-12-08",
      time: "09:00",
      channel: "x",
      format: "post",
      title: `Release ${idx + 1}`,
      pillar: "Launches",
      status: "idea",
      brief: `Brief ${idx + 1}`,
    }));
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: dupBoundaryEntries,
    });

    type DupRangePage = {
      strategy: { versionId?: string; approved: boolean };
      pieces: {
        id: string;
        title?: string;
        partial?: boolean;
        nextOffset?: number | null;
      }[];
      matched: number;
      more?: number;
      nextCursor?: string;
    };

    const page1 = (await executeCmoRead(
      call("read_calendar", {
        from: "2026-12-08",
        to: "2026-12-08",
        network: "x",
        pillar: "Launches",
        status: "idea",
        fields: ["id", "title"],
      }),
      authorized(),
      NOW,
    )) as DupRangePage;
    expect(
      Buffer.byteLength(JSON.stringify(page1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(page1.matched).toBe(96);
    expect(page1.pieces).toHaveLength(95);
    expect(page1.pieces[94]).toEqual({
      id: "same-slot-dup",
      title: "Release 95",
    });
    expect(page1.more).toBe(1);
    expect(page1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    const decodedCursor = JSON.parse(
      Buffer.from(page1.nextCursor!.slice("v1.".length), "base64url").toString(
        "utf8",
      ),
    ) as { afterId: string; afterOccurrence: number };
    expect(decodedCursor.afterId).toBe("same-slot-dup");
    expect(decodedCursor.afterOccurrence).toBe(0);

    const page2 = (await executeCmoRead(
      call("read_calendar", { cursor: page1.nextCursor }),
      authorized(),
      NOW,
    )) as DupRangePage;
    expect(
      Buffer.byteLength(JSON.stringify(page2), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(page2.matched).toBe(96);
    expect(page2.pieces).toEqual([
      { id: "same-slot-dup", title: "Release 96" },
    ]);
    expect(page2.more).toBeUndefined();
    expect(page2.nextCursor).toBeUndefined();

    // All 96 pieces sharing the exact same planning ID still paginate cleanly with zero skips.
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: dupBoundaryEntries.map((entry) => ({
        ...entry,
        id: "dup-all",
      })),
    });
    const allDupPage1 = (await executeCmoRead(
      call("read_calendar", {
        from: "2026-12-08",
        to: "2026-12-08",
        fields: ["id", "title"],
      }),
      authorized(),
      NOW,
    )) as DupRangePage;
    expect(allDupPage1.pieces).toHaveLength(95);
    expect(allDupPage1.more).toBe(1);
    const allDupPage2 = (await executeCmoRead(
      call("read_calendar", { cursor: allDupPage1.nextCursor }),
      authorized(),
      NOW,
    )) as DupRangePage;
    expect(allDupPage2.pieces).toEqual([
      { id: "dup-all", title: "Release 96" },
    ]);
    expect(allDupPage2.more).toBeUndefined();

    // Oversized single entry sharing a duplicate ID advances cleanly to the second occurrence.
    const bigDup = {
      ...dupBoundaryEntries[0]!,
      id: "dup-big",
      title: "Big Release 1",
      format: "carousel",
      slides: Array.from(
        { length: 10 },
        (_, i) => `Slide ${i + 1} ${"多语言详情".repeat(160)}`,
      ),
    };
    const smallDup = {
      ...dupBoundaryEntries[1]!,
      id: "dup-big",
      title: "Small Release 2",
    };
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [bigDup, smallDup],
    });
    const bigDupPage1 = (await executeCmoRead(
      call("read_calendar", {
        from: "2026-12-08",
        to: "2026-12-08",
      }),
      authorized(),
      NOW,
    )) as DupRangePage;
    expect(bigDupPage1.pieces[0]?.partial).toBe(true);
    expect(bigDupPage1.more).toBe(1);
    const bigDupPage2 = (await executeCmoRead(
      call("read_calendar", { cursor: bigDupPage1.nextCursor }),
      authorized(),
      NOW,
    )) as DupRangePage;
    expect(bigDupPage2.pieces.map((p) => p.title)).toEqual(["Small Release 2"]);
    expect(bigDupPage2.more).toBeUndefined();

    // Reordering [Release 95, Release 96] -> [Release 96, Release 95] under the
    // same planning ID in the same saved proposal changes idsDigest and fails closed.
    const reorderedDupEntries = [...dupBoundaryEntries];
    [reorderedDupEntries[94], reorderedDupEntries[95]] = [
      reorderedDupEntries[95]!,
      reorderedDupEntries[94]!,
    ];
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: reorderedDupEntries,
    });
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: page1.nextCursor }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // Oversized second occurrence sharing an ID with a short first occurrence:
    // chunk continuation pins (targetId, targetOccurrence, versionId, approvedAtMs, idsDigest, fields)
    // so chunk 2 reads occurrence 1's remaining content instead of occurrence 0.
    const shortDup = {
      ...dupBoundaryEntries[0]!,
      id: "dup-short-then-big",
      title: "Short First",
    };
    const hugeDup = {
      ...dupBoundaryEntries[1]!,
      id: "dup-short-then-big",
      title: "Huge Second",
      format: "carousel",
      slides: Array.from(
        { length: 10 },
        (_, i) =>
          `第${i + 1}页 🚀 ${"多语言定价轮播详情".repeat(120)} ${i === 9 ? "尾页价格$29" : ""}`,
      ),
    };
    const trailingEntry = {
      ...dupBoundaryEntries[2]!,
      id: "z-after-dup",
      title: "Trailing Third",
    };
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [shortDup, hugeDup, trailingEntry],
    });

    type ChunkedDupPage = {
      strategy: { versionId?: string; approved: boolean };
      from?: string;
      to?: string;
      ids?: string[];
      pieces: {
        id: string;
        title?: string;
        partial?: boolean;
        offset?: number;
        nextOffset?: number | null;
        nextCursor?: string;
        chunk?: string;
      }[];
      matched: number;
      more?: number;
      nextCursor?: string;
      note?: string;
    };

    const rangeShortPage = (await executeCmoRead(
      call("read_calendar", {
        from: "2026-12-08",
        to: "2026-12-08",
        fields: ["title", "slides"],
      }),
      authorized(),
      NOW,
    )) as ChunkedDupPage;
    expect(rangeShortPage.pieces).toEqual([
      { id: "dup-short-then-big", title: "Short First" },
    ]);
    expect(rangeShortPage.more).toBe(2);
    expect(rangeShortPage.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    const chunk1Page = (await executeCmoRead(
      call("read_calendar", { cursor: rangeShortPage.nextCursor }),
      authorized(),
      NOW,
    )) as ChunkedDupPage;
    expect(
      Buffer.byteLength(JSON.stringify(chunk1Page), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(chunk1Page.pieces[0]?.partial).toBe(true);
    expect(chunk1Page.pieces[0]?.offset).toBe(0);
    expect(chunk1Page.pieces[0]?.nextOffset).toBeGreaterThan(0);
    expect(chunk1Page.pieces[0]?.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(chunk1Page.note).toContain(
      "read_calendar({ cursor: pieces[0].nextCursor })",
    );
    expect(chunk1Page.more).toBe(1);
    expect(chunk1Page.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    // Conflicting fields or offset with a chunk cursor fail closed.
    await expect(
      executeCmoRead(
        call("read_calendar", {
          cursor: chunk1Page.pieces[0]!.nextCursor,
          fields: ["brief"],
        }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/does not match the requested fields projection/);
    await expect(
      executeCmoRead(
        call("read_calendar", {
          cursor: chunk1Page.pieces[0]!.nextCursor,
          offset: 1,
        }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/does not match the requested offset/);

    // Follow advertised chunk cursor to reconstruct occurrence 1's projected fields verbatim.
    const reconstructedChunks = [chunk1Page.pieces[0]!.chunk!];
    let nextChunkCursor = chunk1Page.pieces[0]!.nextCursor;
    let lastRangeCursor = chunk1Page.nextCursor;
    let chunkSteps = 1;
    while (nextChunkCursor && chunkSteps < 12) {
      chunkSteps += 1;
      const nextPart = (await executeCmoRead(
        call("read_calendar", { cursor: nextChunkCursor }),
        authorized(),
        NOW,
      )) as ChunkedDupPage;
      expect(
        Buffer.byteLength(JSON.stringify(nextPart), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      expect(nextPart.strategy.versionId).toBe(versionId);
      expect(nextPart.from).toBe("2026-12-08");
      expect(nextPart.to).toBe("2026-12-08");
      expect(nextPart.pieces[0]?.partial).toBe(true);
      expect(nextPart.pieces[0]?.chunk?.length).toBeGreaterThan(0);
      expect(nextPart.pieces[0]?.chunk?.isWellFormed()).toBe(true);
      reconstructedChunks.push(nextPart.pieces[0]!.chunk!);
      nextChunkCursor = nextPart.pieces[0]!.nextCursor;
      lastRangeCursor = nextPart.nextCursor;
    }
    expect(chunkSteps).toBeGreaterThan(1);
    expect(nextChunkCursor).toBeUndefined();
    const reconstructedHuge = JSON.parse(reconstructedChunks.join("")) as {
      id: string;
      title: string;
      slides: string[];
    };
    expect(reconstructedHuge).toEqual({
      id: "dup-short-then-big",
      title: "Huge Second",
      slides: hugeDup.slides,
    });

    // Top-level range cursor on the final chunk advances to the trailing piece.
    const trailingPage = (await executeCmoRead(
      call("read_calendar", { cursor: lastRangeCursor }),
      authorized(),
      NOW,
    )) as ChunkedDupPage;
    expect(trailingPage.pieces).toEqual([
      { id: "z-after-dup", title: "Trailing Third" },
    ]);
    expect(trailingPage.more).toBeUndefined();

    // Mutating occurrence 1 mid-chunk fails closed instead of splicing mismatched JSON.
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [
        shortDup,
        { ...hugeDup, title: "Mutated Huge Second" },
        trailingEntry,
      ],
    });
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: chunk1Page.pieces[0]!.nextCursor }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // Exact-ID read with duplicate IDs ([shortDup, hugeDup]) also reaches both occurrences.
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [shortDup, hugeDup, trailingEntry],
    });
    const idsPage1 = (await executeCmoRead(
      call("read_calendar", { versionId, ids: ["dup-short-then-big"] }),
      authorized(),
      NOW,
    )) as ChunkedDupPage;
    expect(idsPage1.pieces.map((p) => p.title)).toEqual(["Short First"]);
    expect(idsPage1.more).toBe(1);
    expect(idsPage1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    const idsChunk1 = (await executeCmoRead(
      call("read_calendar", { cursor: idsPage1.nextCursor }),
      authorized(),
      NOW,
    )) as ChunkedDupPage;
    expect(idsChunk1.pieces[0]?.partial).toBe(true);
    expect(idsChunk1.pieces[0]?.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    const idsChunks = [idsChunk1.pieces[0]!.chunk!];
    let idsNextChunk = idsChunk1.pieces[0]!.nextCursor;
    let idsSteps = 1;
    while (idsNextChunk && idsSteps < 12) {
      idsSteps += 1;
      const part = (await executeCmoRead(
        call("read_calendar", { cursor: idsNextChunk }),
        authorized(),
        NOW,
      )) as ChunkedDupPage;
      expect(part.pieces[0]?.chunk?.length).toBeGreaterThan(0);
      idsChunks.push(part.pieces[0]!.chunk!);
      idsNextChunk = part.pieces[0]!.nextCursor;
    }
    expect(idsNextChunk).toBeUndefined();
    const reconstructedFromIds = JSON.parse(
      idsChunks.join(""),
    ) as typeof hugeDup;
    expect(reconstructedFromIds.title).toBe("Huge Second");
    expect(reconstructedFromIds.slides[9]).toContain("尾页价格$29");
  });

  it("handles exact-ID move resilience, intervening carousel continuation, 40-ID/105-dup caps, long CJK chunk budgets, and offset+page-cursor rejection", async () => {
    const versionId = "01960001-0001-7001-8001-000000000999";
    mocks.workingStrategy.mockResolvedValue({
      id: versionId,
      approvedAt: null,
    });
    mocks.strategyVersionForProject.mockImplementation(
      async (projectId: string, requestedId: string) =>
        projectId === "project-1" && requestedId === versionId
          ? { id: versionId, approvedAt: null }
          : null,
    );

    type FlexPage = {
      strategy: { versionId?: string; approved: boolean };
      ids?: string[];
      idsMore?: number;
      from?: string;
      to?: string;
      pieces: {
        id: string;
        title?: string;
        partial?: boolean;
        offset?: number;
        nextOffset?: number | null;
        nextCursor?: string;
        chunk?: string;
      }[];
      matched: number;
      more?: number;
      nextCursor?: string;
      remainingIds?: string[];
      remainingIdsMore?: number;
      note?: string;
    };

    // (1) Moving an unrelated piece from front to end of plan.calendar does not
    // shift exact-ID pagination over 96 releases sharing one planning ID.
    const unrelated = { ...piece(1, 5), id: "unrelated-front", title: "Other" };
    const dup96 = Array.from({ length: 96 }, (_, idx) => ({
      ...piece(idx + 1, 8),
      id: "dup-96-id",
      title: `Release ${idx + 1}`,
      brief: `Brief ${idx + 1}`,
    }));
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [unrelated, ...dup96],
    });
    const dupIdsPage1 = (await executeCmoRead(
      call("read_calendar", {
        versionId,
        ids: ["dup-96-id"],
        fields: ["id", "title"],
      }),
      authorized(),
      NOW,
    )) as FlexPage;
    expect(dupIdsPage1.pieces).toHaveLength(95);
    expect(dupIdsPage1.pieces[94]?.title).toBe("Release 95");
    expect(dupIdsPage1.more).toBe(1);
    expect(dupIdsPage1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    // Move unrelated piece to the end of plan.calendar.
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [...dup96, unrelated],
    });
    const dupIdsPage2 = (await executeCmoRead(
      call("read_calendar", { cursor: dupIdsPage1.nextCursor }),
      authorized(),
      NOW,
    )) as FlexPage;
    expect(dupIdsPage2.pieces).toEqual([
      { id: "dup-96-id", title: "Release 96" },
    ]);
    expect(dupIdsPage2.more).toBeUndefined();

    // (2) Intervening oversized carousel between two same-ID pieces returns every
    // piece once with zero duplicate repeats and preserves ids scope across chunks.
    const shortDupA = { ...piece(1, 8), id: "dup-pair", title: "Dup A" };
    const shortDupB = { ...piece(2, 8), id: "dup-pair", title: "Dup B" };
    const hugeCarousel = {
      ...piece(3, 8),
      id: "huge-car",
      title: "Huge Carousel",
      format: "carousel",
      brief: `Carousel brief ${"详细轮播说明".repeat(220)}`,
      draft: `Carousel draft ${"完整文案内容".repeat(300)}`,
      slides: Array.from(
        { length: 10 },
        (_, i) => `Slide ${i + 1} ${"多语言内容".repeat(40)}`,
      ),
    };
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [shortDupA, hugeCarousel, shortDupB],
    });
    const pairFirst = (await executeCmoRead(
      call("read_calendar", {
        versionId,
        ids: ["dup-pair", "huge-car"],
      }),
      authorized(),
      NOW,
    )) as FlexPage;
    expect(pairFirst.pieces.map((p) => p.title)).toEqual(["Dup A", "Dup B"]);
    expect(pairFirst.remainingIds).toEqual(["huge-car"]);

    // Also test carousel-first: chunk 2..N preserves remainingIds: ["dup-pair"] deduplicated.
    const carFirst1 = (await executeCmoRead(
      call("read_calendar", {
        versionId,
        ids: ["huge-car", "dup-pair"],
      }),
      authorized(),
      NOW,
    )) as FlexPage;
    expect(carFirst1.pieces[0]?.partial).toBe(true);
    expect(carFirst1.more).toBe(2);
    expect(carFirst1.remainingIds).toEqual(["dup-pair"]);
    const carFirst2 = (await executeCmoRead(
      call("read_calendar", { cursor: carFirst1.pieces[0]!.nextCursor }),
      authorized(),
      NOW,
    )) as FlexPage;
    expect(carFirst2.pieces[0]?.chunk?.length).toBeGreaterThan(0);
    expect(carFirst2.more).toBe(2);
    expect(carFirst2.remainingIds).toEqual(["dup-pair"]);

    // (3a) 40 x 64-char ASCII IDs with duplicate across page boundary advances cleanly without looping.
    const ascii40Ids = Array.from({ length: 40 }, (_, i) =>
      `id-${String(i).padStart(2, "0")}-${"a".repeat(58)}`.slice(0, 64),
    );
    expect(ascii40Ids.every((id) => id.length === 64)).toBe(true);
    const asciiEntries = [
      {
        ...piece(1, 8),
        id: ascii40Ids[0]!,
        title: "First Dup 0",
        brief: "b".repeat(1_800),
        visual: "v".repeat(1_800),
        draft: "x".repeat(2_800),
      },
      {
        ...piece(2, 8),
        id: ascii40Ids[0]!,
        title: "First Dup 1",
        brief: "b".repeat(1_800),
        visual: "v".repeat(1_800),
        draft: "y".repeat(2_800),
      },
      ...ascii40Ids.slice(1).map((id, i) => ({
        ...piece(i + 3, 8),
        id,
        title: `Unique ${i + 1}`,
        brief: "b".repeat(1_800),
        visual: "v".repeat(1_800),
        draft: "z".repeat(2_800),
      })),
    ];
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: asciiEntries,
    });
    const asciiPage1 = (await executeCmoRead(
      call("read_calendar", { versionId, ids: ascii40Ids }),
      authorized(),
      NOW,
    )) as FlexPage;
    expect(
      Buffer.byteLength(JSON.stringify(asciiPage1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(asciiPage1.pieces.map((p) => p.title)).toEqual(["First Dup 0"]);
    expect(asciiPage1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(asciiPage1.nextCursor!.length).toBeLessThanOrEqual(6_144);
    expect(asciiPage1.remainingIds).toBeUndefined();
    const asciiPage2 = (await executeCmoRead(
      call("read_calendar", { cursor: asciiPage1.nextCursor }),
      authorized(),
      NOW,
    )) as FlexPage;
    expect(
      Buffer.byteLength(JSON.stringify(asciiPage2), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(asciiPage2.pieces[0]?.title).toBe("First Dup 1");

    // (3b) 2 IDs with 105 occurrences of ID 2 emits deduplicated remainingIds (<= 40)
    // and survives persistedToolResult without [Truncated].
    const dup105 = Array.from({ length: 105 }, (_, i) => ({
      ...piece(i + 1, 8),
      id: "dup-105",
      title: `Copy ${i + 1}`,
    }));
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [hugeCarousel, ...dup105],
    });
    const over100Page = (await executeCmoRead(
      call("read_calendar", { versionId, ids: ["huge-car", "dup-105"] }),
      authorized(),
      NOW,
    )) as FlexPage;
    expect(
      Buffer.byteLength(JSON.stringify(over100Page), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(over100Page.more).toBe(105);
    expect(over100Page.remainingIds).toEqual(["dup-105"]);
    expect(over100Page.remainingIds!.length).toBeLessThanOrEqual(40);
    expect(persistedToolResult(over100Page, "read_calendar")).toEqual(
      over100Page,
    );

    // (4) Long 3-byte CJK fields + filters on chunked range response stays <= 15,500 B
    // with non-empty chunk progress (never zero-progress chunk: "").
    const longCjkFields = [
      "slides",
      "draft",
      "brief",
      ...Array.from({ length: 17 }, (_, i) =>
        `字段${String(i).padStart(2, "0")}${"中文长字段名称".repeat(6)}`.slice(
          0,
          40,
        ),
      ),
    ];
    const longCjkNetwork = "平台".repeat(20);
    const longCjkPillar = "支柱".repeat(40);
    const longCjkStatus = "状态".repeat(20);
    const cjkBig = {
      ...hugeCarousel,
      id: "cjk-big-1",
      channel: longCjkNetwork,
      pillar: longCjkPillar,
      status: longCjkStatus,
    };
    const cjkNext = {
      ...piece(2, 8),
      id: "cjk-big-2",
      channel: longCjkNetwork,
      pillar: longCjkPillar,
      status: longCjkStatus,
    };
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [cjkBig, cjkNext],
    });
    const cjkChunk1 = (await executeCmoRead(
      call("read_calendar", {
        from: "2026-12-08",
        to: "2026-12-08",
        network: longCjkNetwork,
        pillar: longCjkPillar,
        status: longCjkStatus,
        fields: longCjkFields,
      }),
      authorized(),
      NOW,
    )) as FlexPage;
    expect(
      Buffer.byteLength(JSON.stringify(cjkChunk1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(cjkChunk1.pieces[0]?.partial).toBe(true);
    expect(cjkChunk1.pieces[0]?.chunk?.length).toBeGreaterThan(0);
    expect(cjkChunk1.pieces[0]?.nextOffset).toBeGreaterThan(0);
    expect(cjkChunk1.pieces[0]?.nextCursor).toMatch(/^v[12]\.[A-Za-z0-9_-]+$/);
    expect(cjkChunk1.nextCursor).toMatch(/^v[12]\.[A-Za-z0-9_-]+$/);
    expect(cjkChunk1.note).not.toContain(cjkChunk1.nextCursor!);
    expect(persistedToolResult(cjkChunk1, "read_calendar")).toEqual(cjkChunk1);

    // (5) offset combined with a range cursor or ids cursor is rejected.
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: cjkChunk1.nextCursor, offset: 10 }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/offset cannot be combined with a page cursor/);
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: dupIdsPage1.nextCursor, offset: 10 }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/offset cannot be combined with a page cursor/);
  });

  it("preserves full 40-CJK-ID selections, filters/fields/approval checks, single socialPostId UUIDs, and max-CJK chunk cursors via compact index ranges", async () => {
    const versionId = "01960001-0001-7001-8001-000000001111";
    let versionApprovedAt: Date | null = null;
    mocks.workingStrategy.mockImplementation(async () => ({
      id: versionId,
      approvedAt: versionApprovedAt,
    }));
    mocks.strategyVersionForProject.mockImplementation(
      async (projectId: string, requestedId: string) =>
        projectId === "project-1" && requestedId === versionId
          ? { id: versionId, approvedAt: versionApprovedAt }
          : null,
    );

    type RangesPage = {
      strategy: { versionId?: string; approved: boolean };
      ids?: string[];
      idsMore?: number;
      pieces: {
        id: string;
        socialPostId?: string;
        title?: string;
        channel?: string;
        draft?: string;
        brief?: string;
        partial?: boolean;
        offset?: number;
        nextOffset?: number | null;
        nextCursor?: string;
        chunk?: string;
      }[];
      matched: number;
      more?: number;
      nextCursor?: string;
      remainingIds?: string[];
      remainingIdsMore?: number;
      note?: string;
    };

    const bigCarouselOf = (id: string, title: string, extra = {}) => ({
      ...piece(1, 8),
      id,
      title,
      channel: "instagram",
      format: "carousel",
      brief: `轮播说明 ${"详细多语言轮播说明".repeat(200)}`,
      visual: `视觉规范 ${"品牌多语言视觉规范".repeat(200)}`,
      draft: `Carousel copy ${"完整多语言推广文案".repeat(280)}`,
      slides: Array.from(
        { length: 10 },
        (_, i) => `第${i + 1}页 🚀 ${"详细多语言轮播文案".repeat(38)}`,
      ),
      ...extra,
    });

    // (a) 40 distinct 62-char CJK IDs with oversized first carousel: every chunk
    // reports exact more: 39, and walking all continuations yields all 40 once.
    const cjk40Ids = Array.from({ length: 40 }, (_, i) =>
      `条目${String(i).padStart(2, "0")}${"中文多语言计划标识条目编号".repeat(5)}`.slice(
        0,
        62,
      ),
    );
    expect(cjk40Ids.every((id) => id.length === 62)).toBe(true);
    const cjk40Calendar = [
      bigCarouselOf(cjk40Ids[0]!, "CJK Carousel 0"),
      ...cjk40Ids.slice(1).map((id, i) => ({
        ...piece(i + 2, 8),
        id,
        title: `CJK Piece ${i + 1}`,
        brief: `Brief ${i + 1}`,
      })),
    ];
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: cjk40Calendar,
    });

    const cjkChunk1 = (await executeCmoRead(
      call("read_calendar", { versionId, ids: cjk40Ids }),
      authorized(),
      NOW,
    )) as RangesPage;
    expect(
      Buffer.byteLength(JSON.stringify(cjkChunk1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(cjkChunk1.matched).toBe(40);
    expect(cjkChunk1.more).toBe(39);
    expect(cjkChunk1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(cjkChunk1.note).toContain("read_calendar({ cursor: nextCursor })");

    const carouselChunks = [cjkChunk1.pieces[0]!.chunk!];
    let chunkCursor = cjkChunk1.pieces[0]!.nextCursor;
    let listCursor = cjkChunk1.nextCursor;
    let chunkSteps = 1;
    while (chunkCursor && chunkSteps < 20) {
      chunkSteps += 1;
      const part = (await executeCmoRead(
        call("read_calendar", { cursor: chunkCursor }),
        authorized(),
        NOW,
      )) as RangesPage;
      expect(
        Buffer.byteLength(JSON.stringify(part), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      expect(part.more).toBe(39);
      expect(part.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
      expect(part.pieces[0]?.chunk?.length).toBeGreaterThan(0);
      carouselChunks.push(part.pieces[0]!.chunk!);
      chunkCursor = part.pieces[0]!.nextCursor;
      listCursor = part.nextCursor;
    }
    expect(chunkSteps).toBeGreaterThan(1);
    expect(chunkCursor).toBeUndefined();
    const parsedCarousel = JSON.parse(carouselChunks.join("")) as {
      id: string;
    };
    expect(parsedCarousel.id).toBe(cjk40Ids[0]);

    const seenIds = [parsedCarousel.id];
    let listSteps = 0;
    while (listCursor && listSteps < 20) {
      listSteps += 1;
      const page = (await executeCmoRead(
        call("read_calendar", { cursor: listCursor }),
        authorized(),
        NOW,
      )) as RangesPage;
      expect(
        Buffer.byteLength(JSON.stringify(page), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      seenIds.push(...page.pieces.map((p) => p.id));
      listCursor = page.nextCursor;
    }
    expect(listCursor).toBeUndefined();
    expect(seenIds).toEqual(cjk40Ids);

    // (b) Filtered ids read (network: "instagram", fields: 4) preserves filter,
    // fields, and approval/digest checks across nextCursor handoff.
    const filterCover = bigCarouselOf("cover-ig", "IG Cover");
    const offerIg = {
      ...piece(2, 8),
      id: "offer",
      channel: "instagram",
      title: "IG Offer",
      brief: "Hidden brief",
      draft: "IG draft copy",
    };
    const offerLi = {
      ...piece(3, 8),
      id: "offer",
      channel: "linkedin",
      title: "LI Offer",
      brief: "Hidden LI brief",
      draft: "LI draft copy",
    };
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [filterCover, offerIg, offerLi],
    });
    const filteredP1 = (await executeCmoRead(
      call("read_calendar", {
        versionId,
        ids: ["cover-ig", "offer"],
        network: "instagram",
        fields: ["title", "channel", "draft", "slides"],
      }),
      authorized(),
      NOW,
    )) as RangesPage;
    expect(filteredP1.more).toBe(1);
    expect(filteredP1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(filteredP1.note).toContain("read_calendar({ cursor: nextCursor })");

    const filteredP2 = (await executeCmoRead(
      call("read_calendar", { cursor: filteredP1.nextCursor }),
      authorized(),
      NOW,
    )) as RangesPage;
    expect(filteredP2.pieces).toEqual([
      {
        id: "offer",
        title: "IG Offer",
        channel: "instagram",
        draft: "IG draft copy",
      },
    ]);
    expect(filteredP2.pieces[0]?.brief).toBeUndefined();
    expect(filteredP2.more).toBeUndefined();

    // Approving the proposal between pages fails closed requesting restart.
    versionApprovedAt = new Date(NOW.getTime() + 1_000);
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: filteredP1.nextCursor }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );
    versionApprovedAt = null;

    // (c) Two pieces sharing planning ID "offer" linked to distinct socialPostId UUIDs:
    // requesting ["cover", uuid1] keeps more: 1 across chunks and returns ONLY uuid1.
    const uuid1 = "01960001-0001-7001-8001-00000000aaa1";
    const uuid2 = "01960001-0001-7001-8001-00000000aaa2";
    const coverEntry = bigCarouselOf("cover", "Cover Carousel");
    const offerPost1 = {
      ...piece(2, 8),
      id: "offer",
      socialPostId: uuid1,
      title: "Offer Post One",
    };
    const offerPost2 = {
      ...piece(3, 8),
      id: "offer",
      socialPostId: uuid2,
      title: "Offer Post Two",
    };
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: [coverEntry, offerPost1, offerPost2],
    });
    const uuidChunk1 = (await executeCmoRead(
      call("read_calendar", { versionId, ids: ["cover", uuid1] }),
      authorized(),
      NOW,
    )) as RangesPage;
    expect(uuidChunk1.more).toBe(1);
    expect(uuidChunk1.remainingIds).toEqual([uuid1]);
    expect(uuidChunk1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    const uuidChunk2 = (await executeCmoRead(
      call("read_calendar", { cursor: uuidChunk1.pieces[0]!.nextCursor }),
      authorized(),
      NOW,
    )) as RangesPage;
    expect(uuidChunk2.more).toBe(1);
    expect(uuidChunk2.remainingIds).toEqual([uuid1]);
    expect(uuidChunk2.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    const uuidAfterCover = (await executeCmoRead(
      call("read_calendar", { cursor: uuidChunk2.nextCursor }),
      authorized(),
      NOW,
    )) as RangesPage;
    expect(uuidAfterCover.pieces).toHaveLength(1);
    expect(uuidAfterCover.pieces[0]?.socialPostId).toBe(uuid1);
    expect(uuidAfterCover.pieces[0]?.title).toBe("Offer Post One");
    expect(uuidAfterCover.more).toBeUndefined();

    // (d) 40 x 64-char CJK IDs + max-length CJK fields/filters + duplicated oversized
    // first entry: both cursors fit, chunk > 0, <= 15,500 B, lossless replay, zero loops.
    const cjk64Ids = Array.from({ length: 40 }, (_, i) =>
      `长项${String(i).padStart(2, "0")}${"中文多语言营销内容计划条目标识码".repeat(4)}`.slice(
        0,
        64,
      ),
    );
    expect(cjk64Ids.every((id) => id.length === 64)).toBe(true);
    const maxCjkFields = [
      "slides",
      "draft",
      "title",
      ...Array.from({ length: 17 }, (_, i) =>
        `字段${String(i).padStart(2, "0")}${"中文长字段名称标识".repeat(5)}`.slice(
          0,
          40,
        ),
      ),
    ];
    const maxCjkNetwork = "平台".repeat(20);
    const maxCjkPillar = "支柱".repeat(40);
    const maxCjkStatus = "状态".repeat(20);
    const extremeCalendar = [
      bigCarouselOf(cjk64Ids[0]!, "Extreme Dup 0", {
        channel: maxCjkNetwork,
        pillar: maxCjkPillar,
        status: maxCjkStatus,
      }),
      {
        ...piece(2, 8),
        id: cjk64Ids[0]!,
        title: "Extreme Dup 1",
        channel: maxCjkNetwork,
        pillar: maxCjkPillar,
        status: maxCjkStatus,
      },
      ...cjk64Ids.slice(1).map((id, i) => ({
        ...piece(i + 3, 8),
        id,
        title: `Extreme Tail ${i + 1}`,
        channel: maxCjkNetwork,
        pillar: maxCjkPillar,
        status: maxCjkStatus,
      })),
    ];
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: extremeCalendar,
    });
    const extremeChunk1 = (await executeCmoRead(
      call("read_calendar", {
        versionId,
        ids: cjk64Ids,
        network: maxCjkNetwork,
        pillar: maxCjkPillar,
        status: maxCjkStatus,
        fields: maxCjkFields,
      }),
      authorized(),
      NOW,
    )) as RangesPage;
    expect(
      Buffer.byteLength(JSON.stringify(extremeChunk1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(persistedToolResult(extremeChunk1, "read_calendar")).toEqual(
      extremeChunk1,
    );
    expect(extremeChunk1.pieces[0]?.partial).toBe(true);
    expect(extremeChunk1.pieces[0]?.chunk?.length).toBeGreaterThan(0);
    expect(extremeChunk1.pieces[0]?.nextCursor).toMatch(
      /^v[12]\.[A-Za-z0-9_-]+$/,
    );
    expect(extremeChunk1.nextCursor).toMatch(/^v[12]\.[A-Za-z0-9_-]+$/);
    expect(extremeChunk1.more).toBe(40);

    const extremeAfter0: string[] = [];
    let extCursor = extremeChunk1.nextCursor;
    let extSteps = 0;
    while (extCursor && extSteps < 20) {
      extSteps += 1;
      const page = (await executeCmoRead(
        call("read_calendar", { cursor: extCursor }),
        authorized(),
        NOW,
      )) as RangesPage;
      expect(
        Buffer.byteLength(JSON.stringify(page), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      extremeAfter0.push(...page.pieces.map((p) => p.title!));
      extCursor = page.nextCursor;
    }
    expect(extCursor).toBeUndefined();
    expect(extremeAfter0).toHaveLength(40);
    expect(extremeAfter0[0]).toBe("Extreme Dup 1");
    expect(extremeAfter0[39]).toBe("Extreme Tail 39");
  });

  it("hashes unique-ID socialPostId, rechecks chunk target scope/filters on resume, and encodes 130+ interleaved ranges with safe v2 deflate", async () => {
    const versionId = "01960001-0001-7001-8001-000000002222";
    mocks.workingStrategy.mockResolvedValue({
      id: versionId,
      approvedAt: null,
    });
    mocks.strategyVersionForProject.mockImplementation(
      async (projectId: string, requestedId: string) =>
        projectId === "project-1" && requestedId === versionId
          ? { id: versionId, approvedAt: null }
          : null,
    );

    type Page = {
      pieces: {
        id: string;
        socialPostId?: string;
        title?: string;
        partial?: boolean;
        nextOffset?: number | null;
        nextCursor?: string;
        chunk?: string;
      }[];
      matched: number;
      more?: number;
      nextCursor?: string;
      note?: string;
    };

    const bigCarousel = (id: string, title: string, extra = {}) => ({
      ...piece(1, 8),
      id,
      title,
      channel: "instagram",
      pillar: "Launches",
      status: "idea",
      format: "carousel",
      brief: `轮播说明 ${"详细多语言轮播说明".repeat(200)}`,
      visual: `视觉规范 ${"品牌多语言视觉规范".repeat(200)}`,
      draft: `Carousel copy ${"完整多语言推广文案".repeat(280)}`,
      slides: Array.from(
        { length: 10 },
        (_, i) => `第${i + 1}页 🚀 ${"详细多语言轮播文案".repeat(38)}`,
      ),
      ...extra,
    });

    // (a) Relinking a pending unique-ID entry from uuidA to uuidB between pages
    // changes idsDigest and fails closed requesting restart (never returns uuidB).
    const uuidA = "01960001-0001-7001-8001-00000000bbb1";
    const uuidB = "01960001-0001-7001-8001-00000000bbb2";
    let linkedSocialPostId = uuidA;
    mocks.readPlan.mockImplementation(async () => ({
      month: "2026-12",
      calendar: [
        bigCarousel("relink-cover", "Relink Cover"),
        {
          ...piece(2, 8),
          id: "unique-slot",
          socialPostId: linkedSocialPostId,
          title: linkedSocialPostId === uuidA ? "Post A" : "Post B",
        },
      ],
    }));

    const relinkP1 = (await executeCmoRead(
      call("read_calendar", { versionId, ids: ["relink-cover", uuidA] }),
      authorized(),
      NOW,
    )) as Page;
    expect(relinkP1.more).toBe(1);
    expect(relinkP1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    // Relink unique-ID entry from uuidA -> uuidB before continuing.
    linkedSocialPostId = uuidB;
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: relinkP1.nextCursor }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // (b) Chunk resume rechecks both [from, to] date bounds and network/pillar/status
    // filters even when projected fields omit channel/date (targetDigest unchanged).
    let targetChannel = "instagram";
    let targetDate = "2026-12-08";
    mocks.readPlan.mockImplementation(async () => ({
      month: "2026-12",
      calendar: [
        bigCarousel("scope-carousel", "Scope Carousel", {
          channel: targetChannel,
          date: targetDate,
        }),
      ],
    }));

    const scopeFields = ["title", "slides", "brief", "visual", "draft"];
    const scopeChunk1 = (await executeCmoRead(
      call("read_calendar", {
        versionId,
        from: "2026-12-08",
        to: "2026-12-08",
        network: "instagram",
        fields: scopeFields,
      }),
      authorized(),
      NOW,
    )) as Page;
    expect(scopeChunk1.pieces[0]?.partial).toBe(true);
    expect(scopeChunk1.pieces[0]?.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    // Network flip instagram -> linkedin fails closed on chunk resume.
    targetChannel = "linkedin";
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: scopeChunk1.pieces[0]!.nextCursor }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // Date move outside [from, to] fails closed on chunk resume.
    targetChannel = "instagram";
    targetDate = "2026-12-09";
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: scopeChunk1.pieces[0]!.nextCursor }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // Restoring matching channel & in-range date lets chunk resume succeed cleanly.
    targetDate = "2026-12-08";
    const scopeChunk2 = (await executeCmoRead(
      call("read_calendar", { cursor: scopeChunk1.pieces[0]!.nextCursor }),
      authorized(),
      NOW,
    )) as Page;
    expect(scopeChunk2.pieces[0]?.chunk?.length).toBeGreaterThan(0);

    // (c) 130 interleaved matching entries across 34 requested IDs (cover + 33
    // socialPostId UUIDs, interleaved with 130 non-matching entries -> 130
    // non-contiguous ranges > old 128 cap): both page and chunk cursors compress
    // via v2. deflate, decode cleanly, stay <= 15,500 B, and walk every entry once.
    const uuids33 = Array.from(
      { length: 33 },
      (_, i) => `01960001-0001-7001-8001-${String(i + 1).padStart(12, "0")}`,
    );
    // This ID makes the compressed page cursor contain a payment identifier lookalike.
    const coverId = "000-cover-3341";
    const interleavedCalendar: Record<string, unknown>[] = [
      bigCarousel(coverId, "Interleaved Cover"),
    ];
    const expectedTitlesByKey = new Map<string, string[]>();
    for (const uuid of uuids33) expectedTitlesByKey.set(uuid, []);
    for (let i = 0; i < 130; i += 1) {
      const uuid = uuids33[i % uuids33.length]!;
      const matchId = `m-${String(i).padStart(3, "0")}-a`;
      const noiseId = `m-${String(i).padStart(3, "0")}-b`;
      const title = `Matched ${i}`;
      expectedTitlesByKey.get(uuid)!.push(title);
      interleavedCalendar.push(
        {
          ...piece(i + 2, 8),
          id: matchId,
          socialPostId: uuid,
          title,
          brief: `Brief ${i}`,
        },
        {
          ...piece(i + 2, 8),
          id: noiseId,
          title: `Noise ${i}`,
          brief: `Noise brief ${i}`,
        },
      );
    }
    const expectedWalkTitles = [
      "Interleaved Cover",
      ...uuids33.flatMap((uuid) => expectedTitlesByKey.get(uuid)!),
    ];
    mocks.readPlan.mockResolvedValue({
      month: "2026-12",
      calendar: interleavedCalendar,
    });

    const bigRangeChunk1 = (await executeCmoRead(
      call("read_calendar", { versionId, ids: [coverId, ...uuids33] }),
      authorized(),
      NOW,
    )) as Page;
    expect(
      Buffer.byteLength(JSON.stringify(bigRangeChunk1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    const replay = persistedToolResult(bigRangeChunk1, "read_calendar") as Page;
    expect(replay).toEqual(bigRangeChunk1);
    expect(bigRangeChunk1.matched).toBe(131);
    expect(bigRangeChunk1.more).toBe(130);
    expect(bigRangeChunk1.pieces[0]?.nextCursor).toMatch(
      /^v2\.[A-Za-z0-9_-]+$/,
    );
    expect(bigRangeChunk1.nextCursor).toMatch(/^v2\.[A-Za-z0-9_-]+$/);

    const coverParts = [bigRangeChunk1.pieces[0]!.chunk!];
    let chunkCursor = replay.pieces[0]!.nextCursor;
    let pageCursor = replay.nextCursor;
    let chunkSteps = 1;
    while (chunkCursor && chunkSteps < 20) {
      chunkSteps += 1;
      const part = (await executeCmoRead(
        call("read_calendar", { cursor: chunkCursor }),
        authorized(),
        NOW,
      )) as Page;
      expect(
        Buffer.byteLength(JSON.stringify(part), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      expect(persistedToolResult(part, "read_calendar")).toEqual(part);
      expect(part.more).toBe(130);
      coverParts.push(part.pieces[0]!.chunk!);
      chunkCursor = part.pieces[0]!.nextCursor;
      pageCursor = part.nextCursor;
    }
    expect(chunkCursor).toBeUndefined();
    const reconstructedCover = JSON.parse(coverParts.join("")) as {
      title: string;
    };
    expect(reconstructedCover.title).toBe("Interleaved Cover");

    const walkedTitles = [reconstructedCover.title];
    let pageSteps = 0;
    while (pageCursor && pageSteps < 20) {
      pageSteps += 1;
      const page = (await executeCmoRead(
        call("read_calendar", { cursor: pageCursor }),
        authorized(),
        NOW,
      )) as Page;
      expect(
        Buffer.byteLength(JSON.stringify(page), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      expect(persistedToolResult(page, "read_calendar")).toEqual(page);
      walkedTitles.push(...page.pieces.map((p) => p.title!));
      pageCursor = page.nextCursor;
    }
    expect(pageCursor).toBeUndefined();
    expect(walkedTitles).toEqual(expectedWalkTitles);

    // Fit the cover on one page, keeping the same IDs and continuation boundary.
    const shortCover = { ...piece(1, 8), id: coverId };
    mocks.readPlan.mockResolvedValueOnce({
      month: "2026-12",
      calendar: [
        shortCover,
        {
          ...interleavedCalendar[1],
          draft: "x".repeat(CMO_CALENDAR_RESPONSE_CAP_BYTES),
        },
        ...interleavedCalendar.slice(2),
      ],
    });
    const structured = (await executeCmoRead(
      call("read_calendar", { versionId, ids: [coverId, ...uuids33] }),
      authorized(),
      NOW,
    )) as Page;
    expect(structured.pieces).toEqual([shortCover]);
    expect(structured.nextCursor).toBe(bigRangeChunk1.nextCursor);
    expect(persistedToolResult(structured, "read_calendar")).toEqual(
      structured,
    );

    // (d) v2. zip-bomb and corrupted deflate payloads fail closed.
    const zipBombCursor = `v2.${deflateRawSync(Buffer.alloc(100_000, 0x20)).toString("base64url")}`;
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: zipBombCursor }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/Invalid read_calendar cursor/);
    await expect(
      executeCmoRead(
        call("read_calendar", { cursor: "v2.not-valid-deflate-stream" }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/Invalid read_calendar cursor/);
  });
});
