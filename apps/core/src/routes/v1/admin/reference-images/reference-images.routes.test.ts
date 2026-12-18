import { PrismaRaw as Prisma } from "@sokosumi/database/client";
import { createMiddleware } from "hono/factory";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type {
  AuthenticationContext,
  UserAuthenticationContext,
} from "@/middleware/auth";
import { requireAdminAuthContext } from "@/middleware/auth";

import router from "./index";

const IMAGE_1 = "01a1eb53-3608-720e-8fa1-84dcd2eb5ec1";
const IMAGE_2 = "01a1eb53-3608-720e-8fa1-84dcd2eb5ec2";
const IMAGE_3 = "01a1eb53-3608-720e-8fa1-84dcd2eb5ec3";

const mocks = vi.hoisted(() => ({
  authContext: { current: null as AuthenticationContext | null },
  updateMany: vi.fn(),
  queryRaw: vi.fn(),
  readUrls: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    referenceImage: { updateMany: mocks.updateMany },
    $queryRaw: mocks.queryRaw,
  },
}));

vi.mock("@/lib/blob-read-url", () => ({
  privateBlobReadUrls: mocks.readUrls,
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      REFERENCE_LIBRARY_READ_WRITE_TOKEN: "library-store",
    }),
  };
});

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  return {
    ...actual,
    authMiddleware: async (
      c: { set: (key: string, value: unknown) => void },
      next: () => Promise<unknown>,
    ) => {
      if (!mocks.authContext.current) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
        });
      }
      c.set("authContext", mocks.authContext.current);
      await next();
    },
  };
});

function context(role: "admin" | "user" = "admin") {
  return {
    actor: "user",
    userId: "admin-1",
    organizationId: null,
    role,
  } satisfies UserAuthenticationContext;
}

function buildApp() {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use(
    "*",
    createMiddleware(async (c, next) => {
      requireAdminAuthContext(c.var.authContext);
      await next();
    }),
  );
  app.route("/reference-images", router);
  return app;
}

function row(id: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    pathname: `library/posters/${id}.jpg`,
    width: 1200,
    height: 1600,
    title: "Travel poster",
    maker: "Unknown",
    date: "1951",
    source: "loc",
    credit: "Library of Congress",
    kind: "poster",
    era: "1950s",
    description: "A train crossing a bridge.",
    technique: "lithograph",
    textAmount: "little",
    usable: 4,
    reviewPriority: 1,
    reviewOrder: 7,
    reviewFlags: ["low_res"],
    reviewStatus: "PENDING",
    reviewedAt: null,
    reviewedBy: null,
    ...patch,
  };
}

const json = (body: unknown) => ({
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authContext.current = context("admin");
  mocks.readUrls.mockImplementation(async (pathnames: string[]) =>
    pathnames.map((pathname) => `https://blob.example/${pathname}?sig=1`),
  );
});

describe("admin reference images", () => {
  it.each([
    ["GET", "/reference-images"],
    ["GET", "/reference-images/summary"],
    ["POST", "/reference-images/claim"],
    ["PUT", "/reference-images/review"],
  ])("refuses a non-admin %s %s with 403", async (method, path) => {
    mocks.authContext.current = context("user");
    const response = await buildApp().request(path, {
      method,
      headers: { "content-type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify({}),
    });
    expect(response.status).toBe(403);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  describe("list", () => {
    /** Answers the page read with `page` and the count with `total`. */
    function answer(page: unknown[], total: number) {
      mocks.queryRaw.mockImplementation(async (query: Prisma.Sql) =>
        query.sql.includes("count(*)") ? [{ count: total }] : page,
      );
    }
    const calls = () =>
      mocks.queryRaw.mock.calls.map(([query]) => query as Prisma.Sql);
    const pageQuery = () => calls().find((q) => !q.sql.includes("count(*)"));
    const countQuery = () => calls().find((q) => q.sql.includes("count(*)"));
    const flat = (query: Prisma.Sql | undefined) =>
      query?.sql.replace(/\s+/g, " ") ?? "";

    it("filters pending cards and pages them in review order with a total", async () => {
      answer([row(IMAGE_1), row(IMAGE_2), row(IMAGE_3)], 57);

      const response = await buildApp().request(
        `/reference-images?priority=1&kind=poster&flag=low_res&limit=2&cursor=1.5.${IMAGE_1}`,
      );

      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.data.map((image: { id: string }) => image.id)).toEqual([
        IMAGE_1,
        IMAGE_2,
      ]);
      expect(body.data[0]).toMatchObject({
        imageUrl: `https://blob.example/library/posters/${IMAGE_1}.jpg?sig=1`,
        reviewFlags: ["low_res"],
        reviewedBy: null,
      });
      expect(body.data[0]).not.toHaveProperty("pathname");
      expect(body.data[0]).not.toHaveProperty("reviewOrder");
      expect(body.data[0]).not.toHaveProperty("embedding");
      expect(body.meta.pagination).toMatchObject({
        total: 57,
        nextCursor: `1.7.${IMAGE_2}`,
        limit: 2,
      });
      const page = pageQuery();
      expect(flat(page)).toContain(`image."reviewStatus" = 'PENDING'`);
      expect(flat(page)).toContain(
        `(image."reviewPriority", image."reviewOrder", image."id") > (?::int, ?::int, ?::uuid)`,
      );
      expect(flat(page)).toContain(
        `ORDER BY image."reviewPriority", image."reviewOrder", image."id" LIMIT`,
      );
      expect(flat(page)).not.toContain("embedding");
      expect(page?.values).toEqual(
        expect.arrayContaining([1, "poster", "low_res", 5, IMAGE_1, 3]),
      );
      expect(countQuery()?.values).toEqual(
        expect.arrayContaining([1, "poster", "low_res"]),
      );
      expect(countQuery()?.values).not.toContain(IMAGE_1);
      expect(mocks.readUrls).toHaveBeenCalledTimes(1);
      expect(mocks.readUrls).toHaveBeenCalledWith(
        [`library/posters/${IMAGE_1}.jpg`, `library/posters/${IMAGE_2}.jpg`],
        "library-store",
        30 * 60_000,
      );
    });

    it("lists reviewed images newest review first with their reviewer", async () => {
      answer(
        [
          row(IMAGE_1, {
            reviewStatus: "REMOVED",
            reviewedAt: new Date("2026-12-18T10:00:00Z"),
            reviewedBy: { id: "admin-1", name: "Alexa" },
          }),
        ],
        1,
      );

      const response = await buildApp().request(
        `/reference-images?status=REMOVED&cursor=1766052000000.${IMAGE_3}`,
      );

      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.data[0]).toMatchObject({
        reviewStatus: "REMOVED",
        reviewedAt: "2026-12-18T10:00:00.000Z",
        reviewedBy: { id: "admin-1", name: "Alexa" },
      });
      expect(body.meta.pagination).toMatchObject({
        total: 1,
        nextCursor: null,
      });
      const page = pageQuery();
      expect(page?.values).toEqual(
        expect.arrayContaining([
          "REMOVED",
          new Date(1766052000000),
          IMAGE_3,
          25,
        ]),
      );
      expect(flat(page)).toContain(
        `(image."reviewedAt", image."id") < (?::timestamp, ?::uuid)`,
      );
      expect(flat(page)).toContain(
        `ORDER BY image."reviewedAt" DESC, image."id" DESC LIMIT`,
      );
    });

    it.each([
      ["an unknown status", "status=GONE"],
      ["a priority out of range", "priority=5"],
      ["an unknown flag", "flag=ugly"],
      ["a page over 100", "limit=101"],
      ["a cursor that is no place in a list", "cursor=abc"],
      ["a bare id as cursor", `cursor=${IMAGE_1}`],
      [
        "a pending card's cursor on the removed list",
        `status=REMOVED&cursor=1.5.${IMAGE_1}`,
      ],
    ])("answers 422 for %s", async (_name, query) => {
      const response = await buildApp().request(`/reference-images?${query}`);
      expect(response.status).toBe(422);
      expect(mocks.queryRaw).not.toHaveBeenCalled();
    });
  });

  describe("review", () => {
    it("sets the status with the reviewer and time and clears the lease, the same each time", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-18T10:00:00Z"));
      mocks.updateMany.mockResolvedValue({ count: 2 });
      const body = { ids: [IMAGE_1, IMAGE_2], status: "REMOVED" };

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await buildApp().request(
          "/reference-images/review",
          json(body),
        );
        expect(response.status).toBe(200);
        expect((await response.json()).data).toEqual({
          status: "REMOVED",
          updated: 2,
        });
      }
      expect(mocks.updateMany).toHaveBeenCalledTimes(2);
      for (const call of mocks.updateMany.mock.calls) {
        expect(call[0]).toEqual({
          where: { id: { in: [IMAGE_1, IMAGE_2] } },
          data: {
            reviewStatus: "REMOVED",
            reviewedById: "admin-1",
            reviewedAt: new Date("2026-12-18T10:00:00Z"),
            reviewClaimedById: null,
            reviewClaimedAt: null,
          },
        });
      }
    });

    it("clears the reviewer and time when a card goes back to pending", async () => {
      mocks.updateMany.mockResolvedValue({ count: 1 });
      const response = await buildApp().request(
        "/reference-images/review",
        json({ ids: [IMAGE_1], status: "PENDING" }),
      );
      expect(response.status).toBe(200);
      expect(mocks.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [IMAGE_1] } },
        data: {
          reviewStatus: "PENDING",
          reviewedById: null,
          reviewedAt: null,
          reviewClaimedById: null,
          reviewClaimedAt: null,
        },
      });
    });

    it.each([
      [
        "more than 100 ids",
        { ids: Array.from({ length: 101 }, () => IMAGE_1), status: "KEPT" },
      ],
      ["no ids", { ids: [], status: "KEPT" }],
      ["an unknown status", { ids: [IMAGE_1], status: "GONE" }],
      ["an id that is not a uuid", { ids: ["nope"], status: "KEPT" }],
    ])("answers 422 for %s", async (_name, body) => {
      const response = await buildApp().request(
        "/reference-images/review",
        json(body),
      );
      expect(response.status).toBe(422);
      expect(mocks.updateMany).not.toHaveBeenCalled();
    });
  });

  describe("claim", () => {
    it("leases cards to the caller with their image URLs", async () => {
      mocks.queryRaw.mockResolvedValue([row(IMAGE_1), row(IMAGE_2)]);
      const response = await buildApp().request("/reference-images/claim", {
        ...json({ limit: 2, kind: "poster" }),
        method: "POST",
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.data.map((card: { id: string }) => card.id)).toEqual([
        IMAGE_1,
        IMAGE_2,
      ]);
      expect(body.data[1].imageUrl).toBe(
        `https://blob.example/library/posters/${IMAGE_2}.jpg?sig=1`,
      );
      const [strings, ...values] = mocks.queryRaw.mock.calls[0] ?? [];
      const claim = new Prisma.Sql(strings as string[], values);
      expect(claim.sql).toContain("FOR UPDATE SKIP LOCKED");
      expect(claim.values).toEqual(
        expect.arrayContaining(["admin-1", [1, 2, 3], "poster", 2]),
      );
    });

    it.each([
      ["a claim over 50", { limit: 51 }],
      ["an unknown priority", { priorities: [5] }],
    ])("answers 422 for %s", async (_name, body) => {
      const response = await buildApp().request("/reference-images/claim", {
        ...json(body),
        method: "POST",
      });
      expect(response.status).toBe(422);
      expect(mocks.queryRaw).not.toHaveBeenCalled();
    });
  });

  describe("summary", () => {
    it("counts by status and priority, the images still in the loop, and the removal rate", async () => {
      mocks.queryRaw.mockResolvedValue([
        { priority: 1, status: "PENDING", count: 10, inLoop: 10 },
        { priority: 1, status: "KEPT", count: 3, inLoop: 3 },
        { priority: 1, status: "REMOVED", count: 6, inLoop: 0 },
        { priority: 1, status: "UNSURE", count: 1, inLoop: 1 },
        { priority: 2, status: "PENDING", count: 20, inLoop: 20 },
        { priority: 4, status: "PENDING", count: 7, inLoop: 0 },
      ]);

      const response = await buildApp().request("/reference-images/summary");

      expect(response.status).toBe(200);
      expect((await response.json()).data).toEqual({
        total: 47,
        inLoop: 34,
        byStatus: { PENDING: 37, KEPT: 3, UNSURE: 1, REMOVED: 6 },
        byPriority: [
          {
            priority: 1,
            counts: { PENDING: 10, KEPT: 3, UNSURE: 1, REMOVED: 6 },
            removalRate: 0.6,
          },
          {
            priority: 2,
            counts: { PENDING: 20, KEPT: 0, UNSURE: 0, REMOVED: 0 },
            removalRate: null,
          },
          {
            priority: 3,
            counts: { PENDING: 0, KEPT: 0, UNSURE: 0, REMOVED: 0 },
            removalRate: null,
          },
          {
            priority: 4,
            counts: { PENDING: 7, KEPT: 0, UNSURE: 0, REMOVED: 0 },
            removalRate: null,
          },
        ],
      });
    });
  });
});
