import { createMiddleware } from "hono/factory";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type {
  AuthenticationContext,
  UserAuthenticationContext,
} from "@/middleware/auth";
import { requireAdminAuthContext } from "@/middleware/auth";

import mountDeleteAdminCmoVideoFormat from "./[id]/delete";
import mountUpdateAdminCmoVideoFormat from "./[id]/patch";
import mountRetryAdminCmoVideoFormat from "./[id]/retry/post";
import mountListAdminCmoVideoFormats from "./get";
import mountCreateAdminCmoVideoFormat from "./post";

const ID = "01a111e2-9c09-7180-9552-44161a45e89d";

const { db, afterResponseMock, authContextState } = vi.hoisted(() => ({
  authContextState: { current: null as AuthenticationContext | null },
  afterResponseMock: vi.fn(),
  db: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock("@/lib/db/prisma", () => ({ default: { cmoVideoFormat: db } }));
vi.mock("@/helpers/after-response", () => ({
  afterResponse: afterResponseMock,
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  return {
    ...actual,
    authMiddleware: async (
      c: { set: (key: string, value: unknown) => void },
      next: () => Promise<unknown>,
    ) => {
      if (!authContextState.current) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
        });
      }
      c.set("authContext", authContextState.current);
      await next();
    },
  };
});

function authContext(role: "admin" | "user") {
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
  mountListAdminCmoVideoFormats(app);
  mountCreateAdminCmoVideoFormat(app);
  mountUpdateAdminCmoVideoFormat(app);
  mountRetryAdminCmoVideoFormat(app);
  mountDeleteAdminCmoVideoFormat(app);
  return app;
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    createdAt: new Date("2026-12-20T10:00:00Z"),
    updatedAt: new Date("2026-12-20T10:00:00Z"),
    createdById: "admin-1",
    sourceUrl: "https://x.com/aiwithaj_/status/2134638735837065489",
    title: "",
    kinds: ["hook"],
    needsPresenter: false,
    aspectRatio: null,
    durationSec: null,
    cutTimes: null,
    card: null,
    soundCard: null,
    status: "ANALYZING",
    error: null,
    enabled: true,
    ...overrides,
  };
}

function json(method: string, body: unknown) {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

describe("admin cmo-video-formats routes", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    authContextState.current = authContext("admin");
  });

  it("rejects non-admin users on every route", async () => {
    authContextState.current = authContext("user");
    const app = buildApp();
    const responses = await Promise.all([
      app.request("/"),
      app.request("/", json("POST", { url: "https://x.com/a/status/1" })),
      app.request(`/${ID}`, json("PATCH", { enabled: false })),
      app.request(`/${ID}/retry`, { method: "POST" }),
      app.request(`/${ID}`, { method: "DELETE" }),
    ]);
    expect(responses.map((res) => res.status)).toEqual([
      403, 403, 403, 403, 403,
    ]);
    expect(db.create).not.toHaveBeenCalled();
    expect(db.deleteMany).not.toHaveBeenCalled();
  });

  it("lists formats newest first with their cards", async () => {
    db.findMany.mockResolvedValue([
      row({
        status: "READY",
        title: "Mascot montage",
        aspectRatio: "16:9",
        durationSec: 7.03,
        cutTimes: [0.07, 0.13],
        card: {
          name: "Logo montage",
          summary: "Fast montage",
          durationSec: 7.03,
          constants: ["Logo in the centre"],
          palette: "Blue",
          typography: "Sans",
          sound: "Beats",
          examples: { objectId: "private" },
          referenceSha256: "private",
          beats: [],
        },
        soundCard: { summary: "Blips", bpm: 125, genre: [], sections: [] },
        kinds: ["hook", "not-a-kind"],
      }),
    ]);
    const res = await buildApp().request("/");
    expect(res.status).toBe(200);
    expect(db.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: "desc" } }),
    );
    const { data } = (await res.json()) as {
      data: Array<Record<string, unknown>>;
    };
    expect(data[0]).toMatchObject({
      title: "Mascot montage",
      kinds: ["hook"],
      cutTimes: [0.07, 0.13],
      card: { summary: "Fast montage" },
      soundCard: { bpm: 125 },
    });
    expect(data[0]?.card).not.toHaveProperty("examples");
    expect(data[0]?.card).not.toHaveProperty("referenceSha256");
  });

  it("creates a format from an X link and starts the analysis after the response", async () => {
    db.findUnique.mockResolvedValue(null);
    db.create.mockResolvedValue(row({ kinds: ["brand_ident"] }));
    const res = await buildApp().request(
      "/",
      json("POST", {
        url: "https://twitter.com/aiwithaj_/status/2134638735837065489?s=20",
        kinds: ["brand_ident", "brand_ident"],
      }),
    );
    expect(res.status).toBe(201);
    expect(db.create).toHaveBeenCalledWith({
      data: {
        createdById: "admin-1",
        sourceUrl: "https://x.com/aiwithaj_/status/2134638735837065489",
        kinds: ["brand_ident"],
        needsPresenter: false,
      },
    });
    expect(afterResponseMock).toHaveBeenCalledTimes(1);
  });

  it("returns the existing format for a link already in the library", async () => {
    db.findUnique.mockResolvedValue(row({ status: "READY" }));
    const res = await buildApp().request(
      "/",
      json("POST", {
        url: "https://x.com/aiwithaj_/status/2134638735837065489",
      }),
    );
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { id: string } };
    expect(data.id).toBe(ID);
    expect(db.create).not.toHaveBeenCalled();
    expect(afterResponseMock).not.toHaveBeenCalled();
  });

  it("returns the winner when a concurrent create took the link", async () => {
    db.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(row());
    db.create.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );
    const res = await buildApp().request(
      "/",
      json("POST", {
        url: "https://x.com/aiwithaj_/status/2134638735837065489",
      }),
    );
    expect(res.status).toBe(200);
    expect(afterResponseMock).not.toHaveBeenCalled();
  });

  it("refuses links that are not X posts", async () => {
    const res = await buildApp().request(
      "/",
      json("POST", { url: "https://www.youtube.com/watch?v=abc" }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { message: string };
    expect(body.message).toContain("Only X links for now");
    expect(db.create).not.toHaveBeenCalled();
  });

  it("refuses unknown kinds with 422", async () => {
    const res = await buildApp().request(
      "/",
      json("POST", { url: "https://x.com/a/status/1", kinds: ["vlog"] }),
    );
    expect(res.status).toBe(422);
  });

  it("updates title, kinds, presenter and enabled", async () => {
    db.updateMany.mockResolvedValue({ count: 1 });
    db.findUnique.mockResolvedValue(
      row({ title: "Ident", enabled: false, needsPresenter: true }),
    );
    const res = await buildApp().request(
      `/${ID}`,
      json("PATCH", {
        title: " Ident ",
        kinds: ["story"],
        needsPresenter: true,
        enabled: false,
      }),
    );
    expect(res.status).toBe(200);
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { id: ID },
      data: {
        title: "Ident",
        kinds: ["story"],
        needsPresenter: true,
        enabled: false,
      },
    });
  });

  it("answers 404 when patching a missing format", async () => {
    db.updateMany.mockResolvedValue({ count: 0 });
    const res = await buildApp().request(
      `/${ID}`,
      json("PATCH", { enabled: true }),
    );
    expect(res.status).toBe(404);
  });

  it("retries a failed analysis", async () => {
    db.updateMany.mockResolvedValue({ count: 1 });
    db.findUnique.mockResolvedValue(row());
    const res = await buildApp().request(`/${ID}/retry`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(db.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: "ANALYZING", error: null },
      }),
    );
    expect(afterResponseMock).toHaveBeenCalledTimes(1);
  });

  it("refuses to retry a ready format", async () => {
    db.updateMany.mockResolvedValue({ count: 0 });
    db.findUnique.mockResolvedValue(row({ status: "READY" }));
    const res = await buildApp().request(`/${ID}/retry`, { method: "POST" });
    expect(res.status).toBe(409);
    expect(afterResponseMock).not.toHaveBeenCalled();
  });

  it("deletes a format, and answers 404 for a missing one", async () => {
    db.deleteMany.mockResolvedValueOnce({ count: 1 });
    db.deleteMany.mockResolvedValueOnce({ count: 0 });
    const app = buildApp();
    expect((await app.request(`/${ID}`, { method: "DELETE" })).status).toBe(
      204,
    );
    expect((await app.request(`/${ID}`, { method: "DELETE" })).status).toBe(
      404,
    );
  });
});
