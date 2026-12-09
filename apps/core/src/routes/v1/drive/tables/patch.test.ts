import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";

const TABLE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000f1";
const CMO_PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const ORDINARY_PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";

const { mutateDataTableMock, currentProject } = vi.hoisted(() => ({
  mutateDataTableMock: vi.fn(),
  currentProject: { id: null as string | null },
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBot: {
      findFirst: async ({ where }: { where: { projectId: string } }) =>
        where.projectId === CMO_PROJECT ? { id: "cuso" } : null,
    },
    dataTable: {
      findFirst: async () => ({ projectId: currentProject.id }),
    },
  },
}));

vi.mock("@/helpers/data-table", () => ({
  mutateDataTable: mutateDataTableMock,
}));

vi.mock("./context", () => ({
  tableActor: async () => ({
    workspaceId: "ws-1",
    userId: "user-1",
    actorId: "user-1",
    actorKind: "user",
  }),
}));

const { default: mount } = await import("./patch");

const PERSON = {
  actor: "user",
  userId: "user-1",
  organizationId: "org-1",
  role: "user",
};
const COWORKER = { actor: "coworker", coworkerId: "cw-1", userId: "user-1" };

function patch(body: Record<string, unknown>, authContext: object = PERSON) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext as never);
    await next();
  });
  mount(app);
  app.onError(errorHandler);
  return app.request(`/${TABLE_ID}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: "k-1", version: 1, ...body }),
  });
}

describe("PATCH /drive/tables/{id} with projectId", () => {
  beforeEach(() => {
    mutateDataTableMock.mockReset();
    mutateDataTableMock.mockResolvedValue({ id: TABLE_ID });
    currentProject.id = null;
  });

  it("puts a table on an ordinary Project for a person", async () => {
    const response = await patch({ projectId: ORDINARY_PROJECT });
    expect(response.status).toBe(200);
    expect(mutateDataTableMock).toHaveBeenCalledWith(
      expect.objectContaining({ actorKind: "user" }),
      TABLE_ID,
      expect.objectContaining({ projectId: ORDINARY_PROJECT }),
    );
  });

  it.each([
    ["sets", ORDINARY_PROJECT],
    ["clears", null],
  ])("refuses a Coworker that %s the Project", async (_, projectId) => {
    const response = await patch({ projectId }, COWORKER);
    expect(response.status).toBe(403);
    expect(mutateDataTableMock).not.toHaveBeenCalled();
  });

  it("lets a Coworker rename a table without naming a Project", async () => {
    const response = await patch({ title: "Leads" }, COWORKER);
    expect(response.status).toBe(200);
    expect(mutateDataTableMock).toHaveBeenCalledTimes(1);
  });

  it("refuses moving a table onto a CMO Project", async () => {
    const response = await patch({ projectId: CMO_PROJECT });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      kind: "cmo_project_read_only",
    });
    expect(mutateDataTableMock).not.toHaveBeenCalled();
  });

  it.each([
    ["off", null],
    ["away from", ORDINARY_PROJECT],
  ])("refuses moving a table %s a CMO Project", async (_, projectId) => {
    currentProject.id = CMO_PROJECT;
    const response = await patch({ projectId });
    expect(response.status).toBe(409);
    expect(mutateDataTableMock).not.toHaveBeenCalled();
  });
});
