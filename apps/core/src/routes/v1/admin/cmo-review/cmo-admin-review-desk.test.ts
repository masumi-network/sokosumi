import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type {
  AuthenticationContext,
  UserAuthenticationContext,
} from "@/middleware/auth";
import { memoryRules } from "@/services/cmo-admin-review-brand.service";

import app from "./index";

const POST_A = "11111111-1111-4111-8111-111111111111";
const POST_B = "22222222-2222-4222-8222-222222222222";
const POST_C = "33333333-3333-4333-8333-333333333333";
const POST_D = "44444444-4444-4444-8444-444444444444";
const PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STRATEGY = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const BOT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const WORKSPACE = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const NOW = new Date("2026-12-29T12:00:00.000Z");
const HOUR = 3_600_000;
const SCRIPT = "Say this to the camera with a smile.";

// biome-ignore lint/suspicious/noExplicitAny: the assertions read deep into mocked Prisma call arguments and JSON bodies
type Loose = any;

const m = vi.hoisted(() => ({
  auth: { current: null as AuthenticationContext | null },
  findMany: vi.fn(),
  queryRaw: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  strategyFindUnique: vi.fn(),
  strategyFindFirst: vi.fn(),
  strategyUpdateMany: vi.fn(),
  botFindFirst: vi.fn(),
  userFindUnique: vi.fn(),
  jobFindMany: vi.fn(),
  projectFindUnique: vi.fn(),
  brainFindUnique: vi.fn(),
  memoryFindUnique: vi.fn(),
  readPlans: vi.fn(),
  cancelSocialPost: vi.fn(),
  startCmoProduction: vi.fn(),
  uploadPathname: vi.fn(),
  createUpload: vi.fn(),
  finalizeUpload: vi.fn(),
  isUploadPathname: vi.fn(),
  driveHead: vi.fn(),
  publicDriveUrl: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => {
  const client = {
    socialPost: {
      findMany: m.findMany,
      findUnique: m.findUnique,
      updateMany: m.updateMany,
    },
    marketingStrategy: {
      findUnique: m.strategyFindUnique,
      findFirst: m.strategyFindFirst,
      updateMany: m.strategyUpdateMany,
    },
    sokoBot: { findFirst: m.botFindFirst },
    user: { findUnique: m.userFindUnique },
    projectImageJob: { findMany: m.jobFindMany },
    project: { findUnique: m.projectFindUnique },
    brandBrain: { findUnique: m.brainFindUnique },
    sokoBotMemoryRevision: { findUnique: m.memoryFindUnique },
  };
  return {
    default: {
      ...client,
      $queryRaw: m.queryRaw,
      $transaction: async (fn: (tx: typeof client) => unknown) => fn(client),
    },
  };
});

vi.mock("@/services/cmo-cuso.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-cuso.service")>()),
  startCmoProduction: m.startCmoProduction,
}));

vi.mock("@/services/social-posts.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/social-posts.service")>()),
  cancelSocialPost: m.cancelSocialPost,
}));

vi.mock("@/routes/v1/workspaces/calendar/read-marketing", () => ({
  readPlans: m.readPlans,
}));

vi.mock("@/services/soko-bot-admin-post.service", () => ({
  adminSokoBotUploadPathname: m.uploadPathname,
  createAdminSokoBotUpload: m.createUpload,
  finalizeAdminSokoBotUpload: m.finalizeUpload,
  isAdminSokoBotUploadPathname: m.isUploadPathname,
}));

vi.mock("@/lib/drive-blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/drive-blob")>()),
  driveHead: m.driveHead,
  publicDriveUrl: m.publicDriveUrl,
}));

vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: async (
    c: { set: (key: string, value: unknown) => void },
    next: () => Promise<unknown>,
  ) => {
    c.set("authContext", m.auth.current);
    await next();
  },
}));

function adminAuth(
  method?: UserAuthenticationContext["authenticationMethod"],
): UserAuthenticationContext {
  return {
    actor: "user",
    userId: "admin-1",
    organizationId: null,
    role: "admin",
    ...(method ? { authenticationMethod: method } : {}),
  };
}

function buildApp() {
  const root = new OpenAPIHonoWithAuth();
  root.onError(errorHandler);
  root.route("/", app);
  return root;
}

async function call(path: string, body?: unknown) {
  const res = await buildApp().request(path, {
    method: body === undefined ? "GET" : "POST",
    ...(body === null
      ? {}
      : body !== undefined
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
  });
  return { status: res.status, body: (await res.json()) as { data: Loose } };
}

const IMAGE = {
  pathname: "drive/organizations/org-1/Content Studio/a.jpg",
  fileUrl: "https://store.public.blob.vercel-storage.com/a.jpg",
  name: "a.jpg",
  size: 1000,
  mimeType: "image/jpeg",
  kind: "image",
};

function post(overrides: Record<string, unknown>) {
  return {
    id: POST_A,
    projectId: PROJECT,
    workspaceId: WORKSPACE,
    marketingStrategyId: STRATEGY,
    provider: "linkedin",
    text: "A written post about shipping.",
    firstComment: null,
    scheduledAt: new Date(NOW.getTime() + 5 * HOUR),
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    status: "SCHEDULED",
    revision: 3,
    media: [IMAGE],
    planning: { id: "entry-a", title: "Shipping", format: "image" },
    project: { name: "Acme", websiteUrl: "https://acme.io" },
    socialConnection: null,
    ...overrides,
  };
}

function writtenPlanning(): Record<string, unknown> {
  return (m.updateMany.mock.calls.at(-1)?.[0] as { data: { planning: Loose } })
    .data.planning;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const mock of Object.values(m))
    if (typeof mock === "function") mock.mockReset();
  m.auth.current = adminAuth("api_key");
  m.updateMany.mockResolvedValue({ count: 1 });
  m.strategyUpdateMany.mockResolvedValue({ count: 1 });
  m.botFindFirst.mockResolvedValue({ id: BOT, memoryVersion: 2 });
  m.jobFindMany.mockResolvedValue([]);
  m.queryRaw.mockResolvedValue([]);
});

describe("review queue", () => {
  it("leads with posts due in 48 hours, counts them apart, and answers human calls and remakes in their own lists", async () => {
    const later = post({
      id: POST_A,
      scheduledAt: new Date(NOW.getTime() + 5 * 24 * HOUR),
    });
    const dueDraft = post({
      id: POST_B,
      status: "DRAFT",
      scheduledAt: new Date(NOW.getTime() + 20 * HOUR),
    });
    const flagged = post({
      id: POST_C,
      planning: {
        id: "entry-c",
        title: "Commercial",
        format: "image",
        humanCall: {
          status: "open",
          note: "Commercial due today 20:30 UTC: approve, cancel or remake?",
          flaggedAt: NOW.toISOString(),
          by: { kind: "agent", name: "Review agent" },
        },
      },
    });
    const remaking = post({
      id: POST_D,
      status: "DRAFT",
      media: [],
      revision: 6,
      planning: {
        id: "entry-d",
        title: "Remade",
        format: "image",
        humanReview: {
          status: "regenerating",
          reviewerName: "Alexa",
          reviewedAt: new Date(NOW.getTime() - HOUR).toISOString(),
          requestedRevision: 6,
          requestedTarget: "visual",
        },
      },
    });
    m.queryRaw.mockImplementation(
      async (_sql: TemplateStringsArray, ...values: unknown[]) => {
        const flat = values.flat();
        return [{ id: flat.includes("humanCall") ? flagged.id : remaking.id }];
      },
    );
    m.findMany.mockImplementation(
      async (args: {
        where: { status?: { in: string[] }; id?: { in: string[] } };
      }) => {
        const ids = args.where.id?.in;
        if (ids)
          return [flagged, remaking].filter((row) => ids.includes(row.id));
        return [later, dueDraft, flagged].filter((row) =>
          args.where.status?.in.includes(row.status),
        );
      },
    );
    m.jobFindMany.mockResolvedValue([
      {
        idempotencyKey: `cmo-media:${STRATEGY}:entry-d:0:image:key:1`,
        status: "RUNNING",
        createdAt: new Date(NOW.getTime() - 30 * 60_000),
      },
    ]);

    const { status, body } = await call("/queue?limit=50");
    expect(status).toBe(200);
    expect(body.data.items.map((item: { id: string }) => item.id)).toEqual([
      POST_B,
      POST_A,
    ]);
    expect(body.data).toMatchObject({
      totalPending: 2,
      dueSoonCount: 1,
      laterCount: 1,
    });
    expect(body.data.items[0].dueSoon).toBe(true);
    expect(body.data.humanCalls).toHaveLength(1);
    expect(body.data.humanCalls[0].humanCall.note).toContain("20:30 UTC");
    expect(body.data.remaking).toEqual([
      expect.objectContaining({
        id: POST_D,
        target: "visual",
        job: expect.objectContaining({
          status: "RUNNING",
          step: "image",
          active: true,
        }),
      }),
    ]);
  });
});

describe("review actions", () => {
  it("flags a post for a person, and approving it closes the call with who approved and why", async () => {
    m.findUnique.mockResolvedValue(post({}));
    const flagged = await call(`/${POST_A}/flag`, {
      note: "Commercial due today 20:30 UTC: approve, cancel or remake?",
    });
    expect(flagged.status).toBe(200);
    expect(writtenPlanning()).toMatchObject({
      humanCall: {
        status: "open",
        by: { kind: "agent", name: "Review agent" },
      },
      reviewHistory: [{ action: "flagged" }],
    });

    m.auth.current = adminAuth("session");
    m.userFindUnique.mockResolvedValue({ name: "Alexa Doe", email: "a@x.io" });
    m.findUnique.mockResolvedValue(post({ planning: writtenPlanning() }));
    const approved = await call(`/${POST_A}/approve`, {
      reason: "Matches the brief",
    });
    expect(approved.status).toBe(200);
    expect(approved.body.data.humanReview).toMatchObject({
      reviewerName: "Alexa",
      reviewedBy: { kind: "person", name: "Alexa Doe" },
      reason: "Matches the brief",
    });
    expect(writtenPlanning()).toMatchObject({
      humanCall: null,
      reviewHistory: [
        { action: "flagged" },
        {
          action: "approved",
          by: { kind: "person", name: "Alexa Doe" },
          reason: "Matches the brief",
        },
      ],
    });
  });

  it("still approves without a body, as the review agent", async () => {
    m.findUnique.mockResolvedValue(post({}));
    const approved = await call(`/${POST_A}/approve`, null);
    expect(approved.status).toBe(200);
    expect(approved.body.data.humanReview.reviewedBy).toEqual({
      kind: "agent",
      name: "Review agent",
    });
  });

  it("keeps the words before and after a rewrite", async () => {
    m.findUnique.mockResolvedValue(post({}));
    m.strategyFindUnique.mockResolvedValue(null);
    const res = await call(`/${POST_A}/rewrite`, {
      text: "A sharper post about shipping.",
      reason: "Hook was weak",
    });
    expect(res.status).toBe(200);
    expect(writtenPlanning().reviewHistory).toEqual([
      expect.objectContaining({
        action: "rewritten",
        reason: "Hook was weak",
        textBefore: "A written post about shipping.",
        textAfter: "A sharper post about shipping.",
      }),
    ]);
  });

  it("remakes a video post as an image post on its plan and post", async () => {
    const video = {
      ...IMAGE,
      pathname: "drive/x/v.mp4",
      fileUrl: "https://store.public.blob.vercel-storage.com/v.mp4",
      mimeType: "video/mp4",
      kind: "video",
    };
    m.findUnique.mockResolvedValue(
      post({
        provider: "instagram",
        media: [video],
        planning: {
          id: "entry-a",
          title: "Reel",
          format: "reel",
          script: SCRIPT,
        },
      }),
    );
    m.strategyFindUnique.mockResolvedValue({
      id: STRATEGY,
      updatedAt: NOW,
      plan: {
        month: "2026-12",
        summary: "Plan",
        goals: ["Grow"],
        pillars: [{ name: "Growth", share: 100 }],
        channels: [{ channel: "instagram", cadence: "3 a week" }],
        calendar: [
          {
            id: "entry-a",
            date: "2026-12-30",
            channel: "instagram",
            format: "reel",
            title: "Reel",
            status: "scheduled",
            script: SCRIPT,
          },
        ],
      },
    });
    const res = await call(`/${POST_A}/regenerate`, {
      target: "copy",
      pieceKind: "image",
      note: "Text cards only, no people",
      reason: "Customer wants no videos",
    });
    expect(res.status).toBe(200);
    expect(res.body.data.humanReview.requestedTarget).toBe("both");
    const write = m.updateMany.mock.calls.at(-1)?.[0] as { data: Loose };
    expect(write.data.media).toEqual([]);
    expect(write.data.planning.format).toBe("image");
    expect(write.data.planning.script).toBeUndefined();
    expect(write.data.planning.reviewHistory[0]).toMatchObject({
      action: "regenerated",
      pieceKind: "image",
      mediaBefore: [{ kind: "video" }],
    });
    const plan = (m.strategyUpdateMany.mock.calls[0]?.[0] as { data: Loose })
      .data.plan;
    expect(plan.calendar[0]).toMatchObject({
      format: "image",
      mediaRegenNote: "Text cards only, no people",
    });
    expect(plan.calendar[0].script).toBeUndefined();
  });

  it("refuses a kind the network has no plain format for", async () => {
    m.findUnique.mockResolvedValue(
      post({ provider: "instagram", planning: { id: "e", format: "image" } }),
    );
    const res = await call(`/${POST_A}/regenerate`, {
      target: "copy",
      pieceKind: "text",
    });
    expect(res.status).toBe(409);
    expect(m.updateMany).not.toHaveBeenCalled();
  });
});

describe("stuck posts", () => {
  it("groups stuck posts per Project with reasons and overdue counts", async () => {
    m.findMany.mockResolvedValue([
      {
        id: POST_A,
        projectId: PROJECT,
        provider: "x",
        status: "SCHEDULED",
        scheduledAt: new Date(NOW.getTime() - 24 * HOUR),
        lastError: "Social connection needs reconnecting",
        needsAttentionReason: null,
        project: { name: "Acme", websiteUrl: null },
      },
      {
        id: POST_B,
        projectId: PROJECT,
        provider: "x",
        status: "SCHEDULED",
        scheduledAt: new Date(NOW.getTime() + 24 * HOUR),
        lastError: "Social connection needs reconnecting",
        needsAttentionReason: null,
        project: { name: "Acme", websiteUrl: null },
      },
      {
        id: POST_C,
        projectId: PROJECT,
        provider: "x",
        status: "FAILED",
        scheduledAt: new Date(NOW.getTime() - 2 * HOUR),
        lastError: null,
        needsAttentionReason: null,
        project: { name: "Acme", websiteUrl: null },
      },
    ]);
    const { status, body } = await call("/stuck");
    expect(status).toBe(200);
    expect(body.data.projects).toEqual([
      expect.objectContaining({
        projectId: PROJECT,
        total: 3,
        overdueCount: 2,
        reasons: [
          { reason: "Social connection needs reconnecting", count: 2 },
          { reason: "Failed to publish", count: 1 },
        ],
      }),
    ]);
  });

  it("cancels a Project's overdue posts through Social's cancel and reports failures", async () => {
    m.findMany.mockResolvedValue([
      { id: POST_A, workspaceId: WORKSPACE, revision: 1 },
      { id: POST_B, workspaceId: WORKSPACE, revision: 4 },
    ]);
    m.cancelSocialPost
      .mockResolvedValueOnce({ id: POST_A, status: "CANCELED" })
      .mockRejectedValueOnce(new Error("boom"));
    const { status, body } = await call(
      `/projects/${PROJECT}/cancel-overdue`,
      null,
    );
    expect(status).toBe(200);
    expect(body.data).toMatchObject({ canceled: 1, failed: [{ id: POST_B }] });
    expect(m.cancelSocialPost).toHaveBeenCalledWith({
      projectId: PROJECT,
      workspaceId: WORKSPACE,
      userId: "admin-1",
      postId: POST_A,
      revision: 1,
    });
    const where = (m.findMany.mock.calls[0]?.[0] as { where: Loose }).where;
    expect(where.projectId).toBe(PROJECT);
    expect(where.scheduledAt.lt.getTime()).toBeLessThan(NOW.getTime());
  });

  it("cancels only what was confirmed: posts overdue at the shown time, at most the count, never the failed ones", async () => {
    m.findMany.mockResolvedValue([
      { id: POST_A, workspaceId: WORKSPACE, revision: 1 },
    ]);
    m.cancelSocialPost.mockResolvedValue({ id: POST_A, status: "CANCELED" });
    const shown = "2026-12-29T09:00:00.000Z";
    const { status, body } = await call(`/projects/${PROJECT}/cancel-overdue`, {
      scheduledBefore: shown,
      count: 1,
      skipIds: [POST_B],
    });
    expect(status).toBe(200);
    expect(body.data).toMatchObject({
      canceled: 1,
      scheduledBefore: shown,
      more: true,
    });
    const query = m.findMany.mock.calls[0]?.[0] as Loose;
    expect(query.take).toBe(1);
    expect(query.where.scheduledAt.lt.toISOString()).toBe(shown);
    expect(query.where.id).toEqual({ notIn: [POST_B] });
  });

  it("never cancels posts that were not overdue yet, even with a later cutoff", async () => {
    m.findMany.mockResolvedValue([]);
    await call(`/projects/${PROJECT}/cancel-overdue`, {
      scheduledBefore: "2026-12-30T00:00:00.000Z",
    });
    const query = m.findMany.mock.calls[0]?.[0] as Loose;
    expect(query.where.scheduledAt.lt.getTime()).toBe(
      NOW.getTime() - 15 * 60_000,
    );
  });
});

describe("brand facts", () => {
  it("reads the customer's standing rules from Cuso's memory", () => {
    expect(
      memoryRules(
        [
          "# Soko Bot memory",
          "## Active goals",
          "- Grow",
          "## Decisions",
          "- Text or still photos only, no videos. [confirmed ×2]",
          "## Preferences",
          "- None",
          "- Keep chat short",
          "## Follow-ups",
          "- Call back",
        ].join("\n"),
      ),
    ).toEqual([
      "Text or still photos only, no videos. [confirmed ×2]",
      "Keep chat short",
    ]);
  });

  it("answers website, voice, month and rules", async () => {
    m.projectFindUnique.mockResolvedValue({
      id: PROJECT,
      name: "Acme",
      websiteUrl: "https://acme.io",
      briefing: "We sell anvils.",
    });
    m.brainFindUnique.mockResolvedValue({
      body: {
        summary: "Anvils for makers",
        voice: { tone: "Dry", do: ["Be short"], dont: [] },
      },
    });
    m.strategyFindFirst.mockResolvedValue({ id: STRATEGY, updatedAt: NOW });
    m.readPlans.mockResolvedValue(
      new Map([
        [
          STRATEGY,
          { month: "2026-12", summary: "Win makers", goals: ["Signups"] },
        ],
      ]),
    );
    m.memoryFindUnique.mockResolvedValue({
      markdown: "## Decisions\n- Never post on Sundays",
      createdAt: NOW,
    });
    const { status, body } = await call(`/projects/${PROJECT}/brand`);
    expect(status).toBe(200);
    expect(body.data).toMatchObject({
      websiteUrl: "https://acme.io",
      summary: "Anvils for makers",
      voice: { tone: "Dry", do: ["Be short"], dont: [], neverSay: [] },
      strategy: { month: "2026-12", goals: ["Signups"] },
      rules: ["Never post on Sundays"],
    });
  });
});

describe("media upload", () => {
  it("refuses a file the network does not take before minting an upload", async () => {
    m.findUnique.mockResolvedValue(post({ provider: "x" }));
    const res = await call(`/${POST_A}/media/upload`, {
      filename: "clip.mov",
      contentType: "video/quicktime",
      size: 1000,
    });
    expect(res.status).toBe(400);
    expect(m.createUpload).not.toHaveBeenCalled();
  });

  it("refuses a video on an image post", async () => {
    m.findUnique.mockResolvedValue(post({}));
    const res = await call(`/${POST_A}/media/upload`, {
      filename: "clip.mp4",
      contentType: "video/mp4",
      size: 1000,
    });
    expect(res.status).toBe(409);
  });

  it("reuses a file already in the folder instead of uploading it again", async () => {
    m.findUnique.mockResolvedValue(post({}));
    m.uploadPathname.mockResolvedValue("drive/o/Content Studio/new-1a2b.jpg");
    m.driveHead.mockResolvedValue({ size: 10, contentType: "image/jpeg" });
    const res = await call(`/${POST_A}/media/upload`, {
      filename: "new-1a2b.jpg",
      contentType: "image/jpeg",
      size: 10,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      pathname: "drive/o/Content Studio/new-1a2b.jpg",
      upload: null,
    });
    expect(m.createUpload).not.toHaveBeenCalled();
  });

  it("puts the uploaded file on the post and keeps old and new media on the history", async () => {
    m.findUnique.mockResolvedValue(post({}));
    m.finalizeUpload.mockResolvedValue({ resourceId: "file-1" });
    m.driveHead.mockResolvedValue({ size: 2000, contentType: "image/png" });
    m.publicDriveUrl.mockResolvedValue(
      "https://store.public.blob.vercel-storage.com/new.png",
    );
    const res = await call(`/${POST_A}/media`, {
      pathname: "drive/o/Content Studio/new.png",
      reason: "Customer's own photo",
    });
    expect(res.status).toBe(200);
    expect(res.body.data.media).toEqual([
      {
        url: "https://store.public.blob.vercel-storage.com/new.png",
        mimeType: "image/png",
        kind: "image",
      },
    ]);
    const write = m.updateMany.mock.calls.at(-1)?.[0] as { data: Loose };
    expect(write.data.media[0]).toMatchObject({
      pathname: "drive/o/Content Studio/new.png",
      name: "new.png",
    });
    expect(write.data.planning.reviewHistory[0]).toMatchObject({
      action: "media_replaced",
      reason: "Customer's own photo",
      mediaBefore: [{ url: IMAGE.fileUrl }],
      mediaAfter: [
        { url: "https://store.public.blob.vercel-storage.com/new.png" },
      ],
    });
  });

  const APPROVED = {
    status: "approved",
    reviewerName: "Alexa",
    reviewedAt: "2026-12-28T10:00:00.000Z",
  };

  function replaceUploadedPng(planning: Record<string, unknown>) {
    m.findUnique.mockResolvedValue(
      post({
        planning: {
          id: "entry-a",
          title: "Shipping",
          format: "image",
          ...planning,
        },
      }),
    );
    m.finalizeUpload.mockResolvedValue({ resourceId: "file-1" });
    m.driveHead.mockResolvedValue({ size: 2000, contentType: "image/png" });
    m.publicDriveUrl.mockResolvedValue(
      "https://store.public.blob.vercel-storage.com/new.png",
    );
    return call(`/${POST_A}/media`, {
      pathname: "drive/o/Content Studio/new.png",
    });
  }

  it("sends an approved post back to the queue when an agent replaces its media", async () => {
    const res = await replaceUploadedPng({ humanReview: APPROVED });
    expect(res.status).toBe(200);
    expect(res.body.data.approved).toBe(false);
    expect(writtenPlanning()).toMatchObject({
      humanReview: null,
      reviewMediaRegenVersion: 0,
    });
  });

  it("keeps an approved post approved in the name of the person who replaced its media", async () => {
    m.auth.current = adminAuth("session");
    m.userFindUnique.mockResolvedValue({ name: "Alexa Doe", email: "a@x.io" });
    const res = await replaceUploadedPng({ humanReview: APPROVED });
    expect(res.body.data.approved).toBe(true);
    expect(writtenPlanning().humanReview).toMatchObject({
      status: "approved",
      reviewedAt: NOW.toISOString(),
      reviewedBy: { kind: "person", name: "Alexa Doe" },
    });
  });

  it("drops a running remake: the post waits for review and the remake no longer attaches", async () => {
    const res = await replaceUploadedPng({
      mediaRegenVersion: 2,
      humanReview: {
        ...APPROVED,
        status: "regenerating",
        previousStatus: "SCHEDULED",
      },
    });
    expect(res.status).toBe(200);
    const planning = writtenPlanning();
    expect(planning.humanReview).toMatchObject({
      status: "flagged",
      previousStatus: "SCHEDULED",
    });
    expect(planning.reviewMediaRegenVersion).toBe(2);
  });
});
