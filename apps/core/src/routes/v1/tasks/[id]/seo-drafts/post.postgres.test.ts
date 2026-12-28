import { createHash, randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import prisma from "@/lib/db/prisma";
import type { AuthenticationContext } from "@/middleware/auth";
import { eligibleDraftClaims } from "@/services/seo-draft-claims";
import {
  createTaskScheduleTestApp,
  jsonRequest,
} from "@/test-fixtures/task-schedule-app";
import mount from "./post";

const { executor, storage, records } = vi.hoisted(() => ({
  executor: crypto.randomUUID(),
  storage: vi.fn(),
  records: new Map<string, string>(),
}));
vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: async (_c: unknown, next: () => Promise<void>) => next(),
}));
vi.mock("@vercel/blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/blob")>()),
  get: storage,
}));
vi.mock("@/lib/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/redis")>()),
  getRedisClient: () => ({
    get: records.get.bind(records),
    set: records.set.bind(records),
    del: records.delete.bind(records),
  }),
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      DATA_ROOM_BLOB_READ_WRITE_TOKEN: "fixture",
      SEO_ANALYSIS_EXECUTOR: {
        mode: "global",
        coworkerId: executor,
        canUsePaidSearchData: true,
        canSchedule: true,
      },
    }),
  };
});
const ownerId = randomUUID(),
  workspaceId = randomUUID(),
  vendorId = randomUUID(),
  roomId = randomUUID();
const page = "https://example.test/guide",
  pathname = `drive/users/${ownerId}/research/seo.json`;
const at = new Date(Date.now() - 10000).toISOString();
const scope = {
  product: "Importer",
  version: "B",
  market: null,
  population: null,
  conditions: ["local"],
};
const packet = {
  schema: "seo-bot.content-evidence/1",
  createdAt: at,
  permission: {
    read: true,
    agreedAt: at,
    retainUntil: new Date(Date.now() + 3600000).toISOString(),
    reference: "consent",
    retentionBasis: "review",
    evaluationUse: false,
  },
  sourceUse: {
    authorized: true,
    containsPersonalData: false,
    purpose: "diagnostic_content_brief",
  },
  draftUse: {
    authorized: true,
    target: "section_draft",
    siteUrl: "https://example.test/",
    agreedAt: at,
    reference: "owner",
  },
  sources: [
    {
      id: "s",
      kind: "first_hand",
      reference: "raw",
      scope,
      suppliedBy: "tester",
      capturedAt: at,
      text: "Private log. CSV works.",
      coverage: { state: "complete_supplied_representation" },
      firstHand: {
        state: "completed",
        responsible: "owner",
        method: "private methodology",
        environment: "local",
        collectedAt: at,
        inputs: ["input"],
        outputs: ["report"],
        result: "CSV works.",
        publicationPermission: true,
      },
    },
  ],
  observations: [
    { id: "o", sourceId: "s", quote: "CSV works.", policy: "exact" },
  ],
  claims: [
    {
      id: "csv",
      scope,
      proposition: "CSV works.",
      evidence: [
        {
          observationId: "o",
          relation: "supports",
          applicability: "applies",
          review: {
            reviewedAt: at,
            reviewer: "owner",
            method: "checked",
            rationale: "output",
          },
        },
      ],
    },
  ],
};
const bytes = JSON.stringify(packet);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const expectedContext = { ownerId, workspaceId, organizationId: null };
const owner = {
  actor: "user",
  userId: ownerId,
  role: "user",
  authenticationMethod: "session",
  organizationId: null,
} as const;
const worker = { actor: "coworker", coworkerId: executor, vendorId } as const;
const consent = {
  action: "share",
  allowTaskReport: true,
  expectedContext,
  page,
  pathname,
  sha256,
};
const stored = (body = bytes) => ({
  statusCode: 200,
  blob: { pathname },
  stream: new Response(body).body,
});

it("requires consistent first-hand support, completed work, exact scope and publication rights", () => {
  for (const change of [
    (data: typeof packet) => {
      data.sources[0]!.firstHand.publicationPermission = false;
    },
    (data: typeof packet) => {
      data.sources[0]!.firstHand.state = "planned";
    },
    (data: typeof packet) => {
      data.sources[0]!.text = "unrelated";
    },
    (data: typeof packet) => {
      data.sources[0]!.scope = { ...scope, version: "C" };
    },
    (data: typeof packet) => {
      const links = data.claims[0]!.evidence;
      links.push({ ...links[0]!, relation: "contradicts" });
    },
  ]) {
    const data = structuredClone(packet);
    change(data);
    expect(eligibleDraftClaims(data, page, Date.now()).claims).toEqual([]);
  }
  expect(() =>
    eligibleDraftClaims(
      packet,
      page,
      Date.parse(packet.permission.retainUntil),
    ),
  ).toThrow();
  expect(() =>
    eligibleDraftClaims(packet, "https://other.test/", Date.now()),
  ).toThrow();
});
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres") &&
  ["127.0.0.1", "localhost"].includes(
    new URL(process.env.DATABASE_URL).hostname,
  );
describe.skipIf(!enabled)("Owner approval in a private data room", () => {
  let taskId: string;
  function post(
    auth: AuthenticationContext,
    action: "consent" | "context",
    body: unknown,
    publication = false,
  ) {
    const init = jsonRequest("POST", body);
    const headers = new Headers(init.headers);
    if (publication) headers.set("X-SEO-Draft-Publication", "1");
    return createTaskScheduleTestApp(mount, auth, null).request(
      `http://localhost/${taskId}/seo-drafts/${action}-v1`,
      { ...init, headers },
    );
  }
  async function share() {
    const response = await post(owner, "consent", consent);
    expect(response.status, await response.clone().text()).toBe(200);
    const { data } = await response.json();
    return { evidence: data.evidence, page, expectedContext };
  }
  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `${ownerId}@example.test`,
        name: "Fixture",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        workspace: { create: { id: workspaceId } },
      },
    });
    await prisma.vendor.create({
      data: {
        id: vendorId,
        name: "Fixture",
        slug: vendorId,
        coworkers: {
          create: {
            id: executor,
            slug: executor,
            name: "Fixture",
            capabilities: ["tasks"],
            isWhitelisted: true,
          },
        },
      },
    });
    await prisma.dataRoom.create({
      data: {
        id: roomId,
        workspaceId,
        sourceScope: "USER",
        ownerId,
        createdByUserId: ownerId,
        storage: "PRIVATE",
        folderPath: "research",
        token: randomUUID(),
      },
    });
    taskId = (
      await prisma.task.create({
        data: {
          ownerId,
          workspaceId,
          assigneeId: executor,
          status: "RUNNING",
          name: "SEO page",
        },
      })
    ).id;
  });
  beforeEach(() => {
    storage.mockImplementation(() => stored());
  });
  afterAll(async () => {
    await prisma.task.deleteMany({ where: { ownerId } });
    await prisma.dataRoom.deleteMany({ where: { id: roomId } });
    await prisma.coworker.deleteMany({ where: { vendorId } });
    await prisma.vendor.deleteMany({ where: { id: vendorId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
  });
  it("returns only approved claims and enforces task, actor, file version and withdrawal", async () => {
    expect(
      (
        await post(
          { ...owner, authenticationMethod: "api_key" },
          "consent",
          consent,
        )
      ).status,
    ).toBe(403);
    const input = await share();
    const response = await post(worker, "context", input);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).data).toEqual({
      version: 1,
      taskId,
      page,
      evidence: input.evidence,
      claims: [{ id: "csv", scope, proposition: "CSV works." }],
    });
    expect(
      (await post(worker, "context", { ...input, page: page + "2" })).status,
    ).toBe(404);
    expect(
      (await post({ ...worker, coworkerId: randomUUID() }, "context", input))
        .status,
    ).toBe(403);
    storage.mockImplementationOnce(() => stored(bytes + " "));
    expect((await post(worker, "context", input)).status).toBe(404);
    expect(
      (
        await post(owner, "consent", {
          action: "withdraw",
          evidence: input.evidence,
        })
      ).status,
    ).toBe(200);
    expect((await post(worker, "context", input)).status).toBe(404);
  });
  it("rechecks consent and assignment after storage I/O", async () => {
    const input = await share();
    storage.mockImplementationOnce(async () => {
      await post(owner, "consent", {
        action: "withdraw",
        evidence: input.evidence,
      });
      return stored();
    });
    expect((await post(worker, "context", input)).status).toBe(404);
    const second = await share();
    storage.mockImplementationOnce(async () => {
      await prisma.task.update({
        where: { id: taskId },
        data: { status: "COMPLETED" },
      });
      return stored();
    });
    try {
      expect((await post(worker, "context", second)).status).toBe(404);
      expect((await post(worker, "context", second, true)).status).toBe(200);
      await post(owner, "consent", {
        action: "withdraw",
        evidence: second.evidence,
      });
      expect((await post(worker, "context", second, true)).status).toBe(404);
    } finally {
      await prisma.task.update({
        where: { id: taskId },
        data: { status: "RUNNING" },
      });
    }
  });
});
