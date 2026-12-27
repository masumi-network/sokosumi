import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { readDrafts } from "./seo-draft.service";

const io = vi.hoisted(() => ({
  status: "RUNNING",
  active: true,
  owner: vi.fn(),
}));
vi.mock("@/helpers/access-control", () => ({
  requireTaskCollaboration: vi.fn(),
}));
vi.mock("@/helpers/drive-file-pathname", () => ({
  parseDriveFilePathname: () => ({ scope: "user" }),
}));
vi.mock("@/lib/drive-blob", () => ({
  driveOwnerOf: () => ({ path: "research/claims.json" }),
  privateDriveStore: () => ({ token: "fixture" }),
}));
vi.mock("@/helpers/task-worker-context", () => ({
  requireTaskWorkerContext: async () => ({
    status: io.status,
    projectId: null,
    workspaceId: "00000000-0000-4000-8000-000000000001",
    organizationId: null,
  }),
}));
vi.mock("@/helpers/vendor-grants", () => ({
  getWorkspaceGrant: async () => null,
}));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: async (run: (tx: object) => unknown) => run({}),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    dataRoom: {
      findFirst: async () => ({ id: "00000000-0000-4000-8000-000000000002" }),
    },
  },
}));
vi.mock("@/middleware/auth", () => ({
  requireCoworkerAuthContext: () => ({
    coworkerId: "worker",
    vendorId: "vendor",
  }),
  requireFirstPartyUserAuthContext: vi.fn(),
}));
vi.mock("@/lib/seo/analysis-executor-config", () => ({
  isConfiguredSeoExecutor: () => true,
}));
vi.mock("./project-seo-store", () => ({
  requireSeoWorkspace: io.owner,
  requireSeoOwner: io.owner,
}));
vi.mock("./seo-draft-claims", () => ({
  eligibleDraftClaims: () => ({
    claims: [{ id: "claim", proposition: "Supported claim" }],
  }),
}));
vi.mock("@vercel/blob", () => ({
  get: async (pathname: string) => ({
    statusCode: 200,
    blob: { pathname },
    stream: new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode("{}"));
        c.close();
      },
    }),
  }),
}));
vi.mock("@/lib/redis", () => ({
  getRedisClient: () => ({
    get: async () =>
      io.active
        ? JSON.stringify({
            action: "share",
            page: "https://example.test/",
            pathname: "drive/users/owner/research/claims.json",
            sha256: createHash("sha256").update("{}").digest("hex"),
            expectedContext: {
              ownerId: "owner",
              organizationId: null,
              workspaceId: "00000000-0000-4000-8000-000000000001",
            },
            allowTaskReport: true,
            roomId: "00000000-0000-4000-8000-000000000002",
            projectId: null,
            taskId: "task",
            assigneeId: "worker",
            expires: Date.now() + 60000,
          })
        : null,
  }),
}));
const input = {
  evidence: "a".repeat(64),
  page: "https://example.test/",
  expectedContext: {
    ownerId: "owner",
    organizationId: null,
    workspaceId: "00000000-0000-4000-8000-000000000001",
  },
};
beforeEach(() => {
  io.status = "RUNNING";
  io.active = true;
  io.owner.mockResolvedValue(undefined);
});
it("permits completed and payment-retry publication without opening new writer reads", async () => {
  expect((await readDrafts({} as never, "task", input)).claims).toHaveLength(1);
  for (const status of ["COMPLETED", "CREDITS_TOPPED_UP"]) {
    io.status = status;
    await expect(readDrafts({} as never, "task", input)).rejects.toThrow();
    expect(
      (await readDrafts({} as never, "task", input, true)).claims,
    ).toHaveLength(1);
  }
  for (const status of ["CANCELED", "FAILED", "READY"]) {
    io.status = status;
    await expect(
      readDrafts({} as never, "task", input, true),
    ).rejects.toThrow();
  }
});
it("still rejects withdrawn or no-longer-member publication", async () => {
  io.status = "COMPLETED";
  io.active = false;
  await expect(readDrafts({} as never, "task", input, true)).rejects.toThrow();
  io.active = true;
  io.owner.mockRejectedValue(new Error("Membership lost"));
  await expect(readDrafts({} as never, "task", input, true)).rejects.toThrow(
    "Membership lost",
  );
});
