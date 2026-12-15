import { beforeEach, describe, expect, it, vi } from "vitest";

const { listMock, findManyMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  findManyMock: vi.fn(),
}));
vi.mock("@vercel/blob", () => ({ list: listMock }));
vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});
vi.mock("@/lib/db/prisma", () => ({
  default: {
    driveFolder: { findMany: findManyMock },
    dataRoom: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock("@/helpers/file-workspace", () => ({
  resolveFileRequestContext: resolveFileRequestContextMock,
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), BLOB_READ_WRITE_TOKEN: "t" }),
  };
});

import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { expectCoreLogWhys } from "@/test/core-log";
import mountGet from "./get.js";

const resolveFileRequestContextMock = vi.hoisted(() => vi.fn());

function app() {
  const instance = new OpenAPIHonoWithAuth();
  instance.use("*", async (c, next) => {
    c.set("authContext", {
      actor: "user",
      userId: "u1",
      organizationId: "org_1",
      role: "user",
      authenticationMethod: "session",
    });
    await next();
  });
  mountGet(instance);
  return instance;
}

beforeEach(() => {
  resolveFileRequestContextMock.mockResolvedValue({
    workspaceId: "ws_1",
    scope: "organization",
    ownerId: "org_1",
    actor: { userId: "u1", organizationId: "org_1", kind: "interactive" },
  });
});

describe("GET /v1/drive/folders", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists the store's folder rows and their ancestors, not Blob", async () => {
    findManyMock.mockResolvedValue([{ path: "Marketing/Q4" }, { path: "Old" }]);

    const response = await app().request("/?scope=org&organizationId=org_1");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: string[] };
    expect(body.data).toEqual(["Marketing", "Marketing/Q4", "Old"]);
    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sourceScope: "ORGANIZATION", ownerId: "org_1" },
      }),
    );
    expect(listMock).not.toHaveBeenCalled();
  });

  it("lists the markers of a store without folder rows", async () => {
    findManyMock.mockResolvedValue([]);
    listMock.mockResolvedValue({
      blobs: [
        { pathname: "drive/organizations/org_1/Marketing/Q4/plan.md" },
        {
          pathname:
            "drive/organizations/org_1/Masumi Fundraising/__drive_folder__",
        },
      ],
      hasMore: false,
    });

    const response = await app().request("/?scope=org&organizationId=org_1");
    const body = (await response.json()) as { data: string[] };
    expect(body.data).toEqual(["Masumi Fundraising"]);
  });

  it("lists nothing when a store without rows cannot be listed", async () => {
    expectCoreLogWhys(
      "warn",
      "Listed drive folders without the empty ones",
      ["Blob storage could not list the folder markers"],
      ["down"],
    );
    findManyMock.mockResolvedValue([]);
    listMock.mockRejectedValue(new Error("down"));
    const response = await app().request("/?scope=org&organizationId=org_1");
    const body = (await response.json()) as { data: string[] };
    expect(body.data).toEqual([]);
  });
});
