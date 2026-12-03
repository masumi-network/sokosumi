import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mount from "./get";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const { prismaQueryRawMock, taskFindFirstMock } = vi.hoisted(() => ({
  prismaQueryRawMock: vi.fn(),
  taskFindFirstMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  networkPrisma: () => ({ $queryRaw: prismaQueryRawMock, agent: {} }),
  default: {
    $queryRaw: prismaQueryRawMock,
    task: { findFirst: taskFindFirstMock },
  },
}));

function createApp() {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: "user_123",
      organizationId: "org_123",
      role: "user",
    });
    c.set("workspaceContext", {
      workspaceId: "11111111-1111-7111-8111-111111111111",
      userId: null,
      organizationId: "org_123",
    });
    return await next();
  });
  mount(app);
  return app;
}

/** The values bound into the raw SQL tagged template. */
function boundValues(): unknown[] {
  return prismaQueryRawMock.mock.calls[0]?.slice(1).flat(Infinity) ?? [];
}

/** Concatenated SQL text fragments passed to `$queryRaw`. */
function rawSqlText(): string {
  const call = prismaQueryRawMock.mock.calls[0];
  if (!call) return "";
  const collect = (part: unknown): string => {
    if (typeof part === "string") return part;
    if (Array.isArray(part)) return part.map(collect).join("");
    if (part && typeof part === "object" && "strings" in part) {
      const sql = part as { strings: string[]; values?: unknown[] };
      return sql.strings
        .map(
          (chunk, i) =>
            chunk +
            (i < (sql.values?.length ?? 0) ? collect(sql.values![i]) : ""),
        )
        .join("");
    }
    return "";
  };
  return collect(call[0]) + call.slice(1).map(collect).join("");
}

describe("GET /transactions/total", () => {
  beforeEach(() => {
    prismaQueryRawMock.mockReset();
    taskFindFirstMock.mockReset();
    taskFindFirstMock.mockResolvedValue({ id: "task_123" });
  });

  it("returns the net credits and row count for one Task using candidate narrowing", async () => {
    // 1.5 credits spent, 0.5 refunded.
    prismaQueryRawMock.mockResolvedValue([{ count: 2n, net: 10_000_000_000n }]);

    const response = await createApp().request(
      "/total?taskId=task_123&scope=workspace",
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ credits: 1, count: 2, network: "mainnet" });
    expect(JSON.stringify(boundValues())).toContain("task_123");
    const sql = rawSqlText();
    expect(sql).toContain("candidate_txs AS MATERIALIZED");
    expect(sql).toContain("JOIN candidate_txs");
    expect(sql).not.toContain("credit_consumption");
    expect(sql).not.toContain("soko_bot_usage");
    // Only a Task the member may open in this workspace.
    expect(taskFindFirstMock).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: "task_123",
        archivedAt: null,
        workspaceId: "11111111-1111-7111-8111-111111111111",
        OR: [
          { visibility: "PUBLIC" },
          { visibility: "PRIVATE", ownerId: "user_123" },
        ],
      }),
    });
  });

  it("aggregates unfiltered totals directly from Transaction with no relation joins", async () => {
    prismaQueryRawMock.mockResolvedValue([
      { count: 12n, net: 50_000_000_000n },
    ]);

    const response = await createApp().request("/total?scope=workspace");
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ credits: 5, count: 12, network: "mainnet" });
    const sql = rawSqlText();
    expect(sql).not.toContain("LEFT JOIN");
    expect(sql).not.toContain("credit_consumption");
    expect(sql).not.toContain("taskEvent");
  });

  it("narrows projectId totals with candidate_txs and skips display-only tables", async () => {
    prismaQueryRawMock.mockResolvedValue([{ count: 3n, net: 20_000_000_000n }]);

    const response = await createApp().request(
      "/total?scope=workspace&projectId=aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ credits: 2, count: 3, network: "mainnet" });
    const sql = rawSqlText();
    expect(sql).toContain("candidate_txs AS MATERIALIZED");
    expect(sql).toContain("JOIN candidate_txs");
    expect(sql).not.toContain("soko_bot_schedule");
    expect(sql).not.toContain("contact_list");
  });

  it("refuses a Task the member may not open without reading the ledger", async () => {
    taskFindFirstMock.mockResolvedValue(null);

    const response = await createApp().request("/total?taskId=task_123");

    expect(response.status).toBe(404);
    expect(prismaQueryRawMock).not.toHaveBeenCalled();
  });

  it("returns zero when nothing matches", async () => {
    prismaQueryRawMock.mockResolvedValue([{ count: 0n, net: null }]);

    const body = await (
      await createApp().request("/total?taskId=task_123")
    ).json();

    expect(body.data).toEqual({ credits: 0, count: 0, network: "mainnet" });
  });
});
