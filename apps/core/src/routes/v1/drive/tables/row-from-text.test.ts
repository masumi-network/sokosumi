import { beforeEach, expect, it, vi } from "vitest";

import { notFound } from "@/helpers/error";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mount from "./row-from-text";

const { draftTableRowFromText } = vi.hoisted(() => ({
  draftTableRowFromText: vi.fn(),
}));

vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: (await import("@/test-fixtures/auth-middleware"))
    .stubAuthMiddleware,
}));
vi.mock("@/helpers/data-table-row-from-text", () => ({
  draftTableRowFromText,
}));
vi.mock("./context", () => ({
  tableActor: async () => ({ actorKind: "user" }),
}));

const tableId = "11111111-1111-4111-8111-111111111111";
const columnId = "22222222-2222-4222-8222-222222222222";

function app(authenticationMethod: string) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("authContext", {
      actor: "user",
      userId: "user-1",
      authenticationMethod,
    } as never);
    await next();
  });
  mount(app);
  return app;
}

function post(target: OpenAPIHonoWithAuth, text = "Ada, 12 seats") {
  return target.request(`/${tableId}/row-from-text`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
  });
}

beforeEach(() => {
  draftTableRowFromText.mockResolvedValue({ [columnId]: "Ada" });
});

it("returns the draft row for a person", async () => {
  const response = await post(app("session"));

  expect(response.status).toBe(200);
  expect((await response.json()).data).toEqual({
    values: { [columnId]: "Ada" },
  });
  expect(draftTableRowFromText).toHaveBeenCalledWith(
    { actorKind: "user" },
    tableId,
    "Ada, 12 seats",
  );
});

it("refuses API keys and OAuth tokens", async () => {
  expect((await post(app("api_key"))).status).toBe(403);
  expect((await post(app("oauth"))).status).toBe(403);
  expect(draftTableRowFromText).not.toHaveBeenCalled();
});

it("refuses empty text", async () => {
  expect((await post(app("session"), "   ")).status).toBe(422);
});

it("keeps a missing table a 404 and turns a model failure into a 503", async () => {
  draftTableRowFromText.mockRejectedValueOnce(notFound("Table not found"));
  expect((await post(app("session"))).status).toBe(404);
  draftTableRowFromText.mockRejectedValueOnce(new Error("timeout"));
  expect((await post(app("session"))).status).toBe(503);
});
