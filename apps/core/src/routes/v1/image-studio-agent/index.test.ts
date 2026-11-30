import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The versioned agent surface, held to the contract it advertises.
 *
 * A standards review found this router documenting `jsonErrorResponse` —
 * `{error, message, meta}` — while serving `{ok:false,error:"unauthorized"}`
 * for a rejected grant and Zod's own `{success:false,error:{…}}` for an
 * invalid body. Both are now the documented envelope, without changing who may
 * call: the grant check is still agent-audience only, and still re-derives the
 * caller's live project access.
 *
 * Composed the way production composes it — mounted under an app carrying
 * `requestId` and Core's error handler — because that composition is what
 * renders the envelope.
 */

const state = vi.hoisted(() => ({
  secret: "test-secret-value-not-live-".repeat(2),
  access: vi.fn(),
  register: vi.fn(),
  recordInitialTurn: vi.fn(),
  readCatalog: vi.fn(),
  project: vi.fn(),
  strategy: vi.fn(),
  design: vi.fn(),
  saveHeadline: vi.fn(),
  draw: vi.fn(),
  /** The Project with a live Cuso: a CMO Project. */
  cmoProjectId: "aaaaaaaa-aaaa-4aaa-8aaa-0000000000c0",
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      IMAGE_STUDIO_AGENT_SECRET: state.secret,
    }),
  };
});
vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccessForUser: state.access,
}));
vi.mock("@/services/image-studio-jobs.service", () => ({
  createDrawnSvgJob: state.draw,
}));
vi.mock("@/services/image-studio-sessions.service", () => ({
  registerCreatedSession: state.register,
  transitionInitialTurn: state.recordInitialTurn,
}));
vi.mock("@/services/studio-ad-headline.service", () => ({
  readStudioAdHeadline: vi.fn(),
  saveStudioAdHeadline: state.saveHeadline,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    project: { findUniqueOrThrow: state.project },
    marketingStrategy: { findFirst: state.strategy },
    sokoBot: {
      findFirst: async ({ where }: { where: { projectId: string } }) =>
        where.projectId === state.cmoProjectId ? { id: "cuso" } : null,
    },
  },
}));
vi.mock("@/services/studio-product-catalog.service", () => ({
  readStudioProductCatalog: state.readCatalog,
}));

vi.mock("@/lib/design-md-blob", () => ({ readDesignMdContent: state.design }));

import { errorResponseSchema, notFound } from "@/helpers/error";
import { errorHandler } from "@/helpers/error-handler";
import { mintAgentGrant } from "@/lib/image-studio/agent-grant";
import router from "@/routes/v1/image-studio-agent/index";

const app = new Hono();
app.use(requestId());
app.onError(errorHandler);
app.route("/v1/image-studio-agent", router);

function token(audience: "agent" | "browser", ttlSeconds = 120): string {
  return mintAgentGrant(
    { userId: "user-a", projectId: "project-a", audience, ttlSeconds },
    state.secret,
  );
}

async function post(
  path: string,
  bearer: string | undefined,
  body: unknown,
): Promise<{ status: number; json: unknown }> {
  const response = await app.request(`/v1/image-studio-agent${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.secret = "test-secret-value-not-live-".repeat(2);
  state.access.mockResolvedValue({
    userId: "user-a",
    projectId: "project-a",
    workspaceId: "workspace-a",
  });
  state.register.mockResolvedValue({
    id: "00000000-0000-4000-8000-000000000001",
    eveSessionId: "wrun_A",
    wasCreated: true,
    initialTurn: "CLAIMED",
    mayDeliver: true,
    deliveryToken: "lease-1",
  });
  state.recordInitialTurn.mockResolvedValue({
    id: "00000000-0000-4000-8000-000000000001",
    eveSessionId: "wrun_A",
    initialTurn: "DELIVERED",
    accepted: true,
    mayDeliver: false,
    deliveryToken: null,
  });
});

describe("reading brand context", () => {
  function read(audience: "browser" | "agent" = "agent") {
    return app.request(
      "/v1/image-studio-agent/brand-context?projectId=other&organizationId=other",
      {
        headers: { authorization: `Bearer ${token(audience)}` },
      },
    );
  }

  it("requires an agent grant and live access before reading any context", async () => {
    expect((await read("browser")).status).toBe(401);
    state.access.mockRejectedValueOnce(notFound("Project not found"));
    expect((await read()).status).toBe(404);
    expect(state.project).not.toHaveBeenCalled();
    expect(state.strategy).not.toHaveBeenCalled();
  });

  it("returns empty context when neither source exists", async () => {
    state.project.mockResolvedValueOnce({
      brandBrain: null,
      designMdUrl: null,
    });
    state.strategy.mockResolvedValueOnce(null);
    const response = await read();
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({});
    expect(state.design).not.toHaveBeenCalled();
  });

  it("lists brand images even when the project has no written brand context", async () => {
    const assets = [
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "mascot.png" },
    ];
    state.project.mockResolvedValueOnce({
      studioBrandAssets: assets,
      brandBrain: null,
      designMdUrl: null,
    });
    state.strategy.mockResolvedValueOnce(null);
    expect((await (await read()).json()).data).toEqual({ assets });
  });

  it("returns the full Studio kit palette even without a brand brief", async () => {
    const colors = ["#123456", "#789abc", "#def012", "#345678"];
    state.project.mockResolvedValueOnce({
      brandBrain: null,
      designMdUrl: "site-design",
      studioBrandLook: { colors, fonts: [] },
    });
    state.strategy.mockResolvedValueOnce(null);
    expect((await (await read()).json()).data).toEqual({ colors });
    expect(state.design).not.toHaveBeenCalled();
  });

  it("returns saved brand images together with the Studio kit look", async () => {
    const assets = [
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "mascot.png" },
    ];
    state.project.mockResolvedValueOnce({
      studioBrandAssets: assets,
      brandBrain: null,
      designMdUrl: "site-design",
      studioBrandLook: { colors: ["#123456"], fonts: ["Inter"] },
    });
    state.strategy.mockResolvedValueOnce(null);
    expect((await (await read()).json()).data).toEqual({
      assets,
      colors: ["#123456"],
      fonts: ["Inter"],
    });
    expect(state.design).not.toHaveBeenCalled();
  });
  it("selects and caps reference copy from the authorized project", async () => {
    const long = "a".repeat(250);
    state.project.mockResolvedValueOnce({
      designMdUrl: "project-design",
      brandBrain: {
        body: {
          summary: long,
          audience: ["one", "two", "three", "four"],
          products: [],
          competitors: [],
          channels: [],
          voice: {
            tone: "Quiet",
            do: ["Be direct"],
            dont: ["Hype"],
            examples: [long],
          },
        },
      },
    });
    state.design.mockResolvedValueOnce("Palette #123456.\nfont-family: Inter;");
    state.strategy.mockResolvedValueOnce({
      approvedAt: null,
      plan: {
        month: "2026-11",
        summary: "private plan detail",
        goals: [long],
        pillars: [{ name: "Craft", share: 100 }],
        channels: [],
        calendar: [],
      },
    });
    const response = await read();
    expect(response.status).toBe(200);
    expect(state.access).toHaveBeenCalledWith({
      userId: "user-a",
      projectId: "project-a",
    });
    expect(state.project).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "project-a", workspaceId: "workspace-a" },
      }),
    );
    expect(state.strategy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { projectId: "project-a" } }),
    );
    expect((await response.json()).data).toEqual({
      brand: {
        positioning: long.slice(0, 180),
        tone: "Quiet",
        audience: ["one", "two", "three"],
        keyMessages: [long.slice(0, 180)],
        do: ["Be direct"],
        dont: ["Hype"],
      },
      strategy: {
        month: "2026-11",
        approved: false,
        goals: [long.slice(0, 180)],
        themes: ["Craft"],
      },
      colors: ["#123456"],
      fonts: ["Inter"],
    });
  });
});

describe("listing saved products", () => {
  it("looks up products only in the grant's project and omits file details", async () => {
    const id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    state.readCatalog.mockResolvedValueOnce({
      products: [
        {
          id,
          name: "Clay mug",
          photo: { id: "private-id", name: "mug.png" },
          imageUrl: "https://store.example.com/mug.png",
        },
      ],
    });
    const response = await app.request("/v1/image-studio-agent/products", {
      headers: { authorization: `Bearer ${token("agent")}` },
    });
    expect(response.status).toBe(200);
    expect(state.readCatalog).toHaveBeenCalledExactlyOnceWith("project-a");
    expect(await response.json()).toMatchObject({
      data: { products: [{ id, name: "Clay mug", hasPhoto: true }] },
    });
    const denied = await app.request("/v1/image-studio-agent/products", {
      headers: { authorization: `Bearer ${token("browser")}` },
    });
    expect(denied.status).toBe(401);
    expect(state.readCatalog).toHaveBeenCalledTimes(1);
  });
});

describe("recording a conversation", () => {
  it("answers the documented envelope when the grant is missing or wrong", async () => {
    for (const bearer of [undefined, token("browser"), token("agent", -1)]) {
      const { status, json } = await post("/sessions", bearer, {
        eveSessionId: "wrun_A",
      });

      expect(status).toBe(401);
      expect(errorResponseSchema.safeParse(json).success).toBe(true);
    }
    // Nothing behind the door was touched.
    expect(state.access).not.toHaveBeenCalled();
    expect(state.register).not.toHaveBeenCalled();
  });

  it("answers the documented envelope when the body does not validate", async () => {
    const { status, json } = await post("/sessions", token("agent"), {
      eveSessionId: 4,
    });

    // The shared validation hook, so this reads like every other /v1 route.
    expect(status).toBe(422);
    expect(errorResponseSchema.safeParse(json).success).toBe(true);
    expect(state.register).not.toHaveBeenCalled();
  });

  it("answers the documented envelope when the surface is switched off", async () => {
    state.secret = "";

    const { status, json } = await post("/sessions", token("agent"), {
      eveSessionId: "wrun_A",
    });

    // Off, not open — and said in the documented shape rather than a raw one.
    expect(status).toBe(503);
    expect(errorResponseSchema.safeParse(json).success).toBe(true);
  });

  it("records the conversation for a valid agent grant", async () => {
    const { status, json } = await post("/sessions", token("agent"), {
      eveSessionId: "wrun_A",
      clientIntentId: "intent-1",
      expectsInitialTurn: true,
    });

    expect(status).toBe(201);
    expect(json).toMatchObject({
      data: {
        eveSessionId: "wrun_A",
        created: true,
        initialTurn: "CLAIMED",
        mayDeliver: true,
        deliveryToken: "lease-1",
      },
    });
    expect(state.register).toHaveBeenCalledWith(
      expect.objectContaining({
        eveSessionId: "wrun_A",
        clientIntentId: "intent-1",
        expectsInitialTurn: true,
      }),
    );
  });
});

describe("closing out the first delivery", () => {
  it("requires the same agent grant", async () => {
    const { status, json } = await post(
      "/sessions/wrun_A/initial-turn",
      token("browser"),
      { transition: "delivered" },
    );

    expect(status).toBe(401);
    expect(errorResponseSchema.safeParse(json).success).toBe(true);
    expect(state.recordInitialTurn).not.toHaveBeenCalled();
  });

  it("records a transition the schema allows", async () => {
    const { status, json } = await post(
      "/sessions/wrun_A/initial-turn",
      token("agent"),
      { transition: "undelivered", deliveryToken: "lease-1" },
    );

    expect(status).toBe(200);
    expect(json).toMatchObject({
      data: { initialTurn: "DELIVERED", accepted: true },
    });
    expect(state.recordInitialTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        eveSessionId: "wrun_A",
        transition: "undelivered",
        deliveryToken: "lease-1",
      }),
    );
  });

  it("refuses a transition it does not define", async () => {
    const { status, json } = await post(
      "/sessions/wrun_A/initial-turn",
      token("agent"),
      { transition: "probably" },
    );

    expect(status).toBe(422);
    expect(errorResponseSchema.safeParse(json).success).toBe(true);
    expect(state.recordInitialTurn).not.toHaveBeenCalled();
  });
});

describe("writing Studio sessions in a CMO Project", () => {
  it.each([
    { path: "/sessions", body: { eveSessionId: "wrun_A" } },
    {
      path: "/sessions/wrun_A/initial-turn",
      body: { transition: "undelivered", deliveryToken: "lease-1" },
    },
  ])("refuses $path", async ({ path, body }) => {
    state.access.mockResolvedValue({
      userId: "user-a",
      projectId: state.cmoProjectId,
      workspaceId: "workspace-a",
    });

    const { status, json } = await post(path, token("agent"), body);

    expect(status).toBe(409);
    expect(json).toMatchObject({ kind: "cmo_project_read_only" });
    expect(state.register).not.toHaveBeenCalled();
    expect(state.recordInitialTurn).not.toHaveBeenCalled();
  });
});

describe("saving an export headline", () => {
  const ORDINARY_PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000a0";

  async function saveHeadline(projectId: string) {
    state.access.mockResolvedValue({
      userId: "user-a",
      projectId,
      workspaceId: "workspace-a",
    });
    const response = await app.request(
      "/v1/image-studio-agent/assets/aaaaaaaa-aaaa-4aaa-8aaa-0000000000f1/headline",
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${mintAgentGrant(
            { userId: "user-a", projectId, audience: "agent", ttlSeconds: 120 },
            state.secret,
          )}`,
        },
        body: JSON.stringify({ text: "Spring sale", expectedRevision: 0 }),
      },
    );
    return { status: response.status, json: await response.json() };
  }

  it("refuses it in a CMO Project", async () => {
    const { status, json } = await saveHeadline(state.cmoProjectId);

    expect(status).toBe(409);
    expect(json).toMatchObject({ kind: "cmo_project_read_only" });
    expect(state.saveHeadline).not.toHaveBeenCalled();
  });

  it("saves it in any other Project", async () => {
    state.saveHeadline.mockResolvedValue({ text: "Spring sale", revision: 1 });

    await saveHeadline(ORDINARY_PROJECT);

    expect(state.saveHeadline).toHaveBeenCalledTimes(1);
  });
});

describe("drawing an SVG", () => {
  const body = {
    prompt: "A square",
    svg: "<svg></svg>",
    idempotencyKey: "drawing-1",
  };
  it("returns only the job summary", async () => {
    const summary = {
      id: "job-1",
      model: "studio-draw-svg",
      status: "SUCCEEDED",
      settings: { route: "svg_diagram" },
    };
    state.draw.mockResolvedValue({ ...summary, ...body });
    const response = await post("/draw-svg", token("agent"), body);
    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({ data: summary });
    expect(JSON.stringify(response.json)).not.toContain(body.svg);
    expect(state.draw).toHaveBeenCalledWith(
      expect.objectContaining({
        ...body,
        projectId: "project-a",
        aspectRatio: "1:1",
        scope: expect.objectContaining({ network: "mainnet" }),
      }),
    );
  });
  it("refuses a Preprod request and unauthorized grants before rendering", async () => {
    expect((await post("/draw-svg", token("browser"), body)).status).toBe(401);
    const preprod = await app.request("/v1/image-studio-agent/draw-svg", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token("agent")}`,
        "x-sokosumi-network": "preprod",
      },
      body: JSON.stringify(body),
    });
    expect(preprod.status).toBe(422);
    expect(await preprod.json()).toMatchObject({
      kind: "mainnet_only_feature",
    });
    expect(state.draw).not.toHaveBeenCalled();
  });
  it("refuses a CMO project before rendering", async () => {
    state.access.mockResolvedValue({
      userId: "user-a",
      projectId: state.cmoProjectId,
      workspaceId: "workspace-a",
    });
    const response = await post("/draw-svg", token("agent"), body);
    expect(response.status).toBe(409);
    expect(response.json).toMatchObject({ kind: "cmo_project_read_only" });
    expect(state.draw).not.toHaveBeenCalled();
  });
  it("bounds the SVG before calling the service", async () => {
    expect(
      (
        await post("/draw-svg", token("agent"), {
          ...body,
          svg: "x".repeat(128 * 1024 + 1),
        })
      ).status,
    ).toBe(422);
    expect(state.draw).not.toHaveBeenCalled();
  });
});
