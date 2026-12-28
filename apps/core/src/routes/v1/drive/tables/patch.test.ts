import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";

const TABLE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000f1";
const ORDINARY_PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";

const { mutateDataTableMock } = vi.hoisted(() => ({
  mutateDataTableMock: vi.fn(),
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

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
});
