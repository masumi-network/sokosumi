import { FileExtractionState, FileSourceKind } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  queryRawMock,
  resolveScopeEpochMock,
  retrieveFileCandidatesMock,
  createResultWindowMock,
} = vi.hoisted(() => ({
  queryRawMock: vi.fn(),
  resolveScopeEpochMock: vi.fn(),
  retrieveFileCandidatesMock: vi.fn(),
  createResultWindowMock: vi.fn(),
}));

vi.mock("@/config/env", () => ({
  getEnv: () => ({ BETTER_AUTH_SECRET: "test-secret" }),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: queryRawMock,
  },
}));

vi.mock("@/lib/files/evidence-scope", () => ({
  buildAuthorizedResourceSql: () => PrismaRaw.sql`TRUE`,
  resolveScopeEpoch: resolveScopeEpochMock,
}));

vi.mock("@/lib/files/retrieval", () => ({
  RESULT_WINDOW_LIMIT: 120,
  retrieveFileCandidates: retrieveFileCandidatesMock,
}));

vi.mock("@/lib/files/search-session", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/files/search-session")>();
  return {
    ...actual,
    createResultWindow: createResultWindowMock,
  };
});

import { searchFiles } from "./file-search.service";

const RESOURCE_A = "11111111-1111-4111-8111-111111111111";
const RESOURCE_B = "22222222-2222-4222-8222-222222222222";

describe("searchFiles coverage ordering", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveScopeEpochMock.mockResolvedValue("epoch-1");
    createResultWindowMock.mockResolvedValue({ id: "window-1" });
    retrieveFileCandidatesMock.mockResolvedValue({
      candidates: [
        {
          resourceId: RESOURCE_A,
          contentRevision: 1,
          metadataRevision: 1,
          bestChunkId: null,
        },
        {
          resourceId: RESOURCE_B,
          contentRevision: 1,
          metadataRevision: 1,
          bestChunkId: null,
        },
      ],
      truncated: false,
    });
  });

  it("reads window extraction coverage only after live resource authorization finishes", async () => {
    const queryOrder: string[] = [];
    let releaseLiveQuery!: () => void;
    const liveQueryGate = new Promise<void>((resolve) => {
      releaseLiveQuery = resolve;
    });
    let hiddenBeforeLiveFinished = false;

    queryRawMock.mockImplementation(async (query: { strings?: string[] }) => {
      const sql = query.strings?.join(" ") ?? "";
      if (sql.includes('AS "bestChunkText"')) {
        queryOrder.push("loadLiveResources:start");
        await liveQueryGate;
        // Resource B is hidden before live authorization completes.
        hiddenBeforeLiveFinished = true;
        queryOrder.push("loadLiveResources:end");
        return [
          {
            id: RESOURCE_A,
            displayName: "visible.pdf",
            normalizedName: "visible.pdf",
            mimeType: "application/pdf",
            sizeBytes: 128,
            sourceKind: FileSourceKind.DRIVE_UPLOAD,
            sourceId: "organizations/org-1/visible.pdf",
            sourceTaskId: null,
            sourceProjectId: null,
            updatedAt: new Date("2026-04-01T00:00:00.000Z"),
            contentRevision: 1,
            metadataRevision: 1,
            extractionState: FileExtractionState.INDEXED,
            extractionCoverage: 1,
            extractionReason: null,
            bestChunkText: null,
          },
        ];
      }
      if (sql.includes('SELECT fv."extractionState"')) {
        queryOrder.push("loadWindowExtractionStates");
        // If coverage had started in parallel before live authorization ended,
        // it would still observe RESOURCE_B as visible.
        return hiddenBeforeLiveFinished
          ? [{ extractionState: FileExtractionState.INDEXED }]
          : [
              { extractionState: FileExtractionState.INDEXED },
              { extractionState: FileExtractionState.PENDING },
            ];
      }
      if (sql.includes("file_label")) {
        queryOrder.push("hydrateLabels");
        return [];
      }
      if (sql.includes("file_project_link")) {
        queryOrder.push("hydrateLinks");
        return [];
      }
      return [];
    });

    const searchPromise = searchFiles({
      workspaceId: "ws-1",
      actor: {
        userId: "user-1",
        organizationId: "org-1",
        kind: "interactive",
      },
      query: null,
      filters: {},
      sortBy: "modified",
      sortOrder: "desc",
      cursor: null,
      limit: 20,
    });

    // Wait a tick for loadLiveResources to start, and verify coverage has NOT started yet.
    await vi.waitFor(() => {
      expect(queryOrder).toContain("loadLiveResources:start");
    });
    expect(queryOrder).not.toContain("loadWindowExtractionStates");

    releaseLiveQuery();
    const result = await searchPromise;

    expect(queryOrder.indexOf("loadLiveResources:end")).toBeLessThan(
      queryOrder.indexOf("loadWindowExtractionStates"),
    );
    expect(result.items).toHaveLength(1);
    expect(result.search.indexCoverage).toEqual({
      indexed: 1,
      processing: 0,
      filenameOnly: 0,
    });
  });
});
