import { beforeEach, expect, it, vi } from "vitest";

import { conflict, notFound } from "@/helpers/error";
import { errorHandler } from "@/helpers/error-handler";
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
  MAX_ROW_TEXT_CHARS: 8000,
}));
const { consumeRollingRedisRateLimit } = vi.hoisted(() => ({
  consumeRollingRedisRateLimit: vi.fn(),
}));
vi.mock("@/lib/redis-rate-limit", () => ({ consumeRollingRedisRateLimit }));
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
  app.onError(errorHandler);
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
  draftTableRowFromText.mockReset();
  draftTableRowFromText.mockResolvedValue({ [columnId]: "Ada" });
  consumeRollingRedisRateLimit.mockReset();
  consumeRollingRedisRateLimit.mockResolvedValue(0);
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

it("paces each person per minute and per hour before any model call", async () => {
  expect((await post(app("session"))).status).toBe(200);
  expect(
    consumeRollingRedisRateLimit.mock.calls.map((call) => call[0]),
  ).toEqual([
    "tables:row-from-text:minute:user-1",
    "tables:row-from-text:hour:user-1",
  ]);

  consumeRollingRedisRateLimit.mockReset();
  consumeRollingRedisRateLimit.mockResolvedValueOnce(12_500);
  draftTableRowFromText.mockClear();
  const limited = await post(app("session"));

  expect(limited.status).toBe(429);
  expect(draftTableRowFromText).not.toHaveBeenCalled();
});

it("passes an archived table's 409 through", async () => {
  draftTableRowFromText.mockRejectedValueOnce(
    conflict("Restore this table before editing"),
  );
  expect((await post(app("session"))).status).toBe(409);
});

it("answers a retryable 503 and calls no model when the limiter cannot count", async () => {
  vi.useFakeTimers();
  try {
    consumeRollingRedisRateLimit.mockResolvedValue(undefined);
    const response = post(app("session"));
    await vi.runAllTimersAsync();
    const result = await response;

    expect(result.status).toBe(503);
    expect(result.headers.get("retry-after")).toBe("5");
    expect(draftTableRowFromText).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("waits once for a limiter that is still connecting", async () => {
  vi.useFakeTimers();
  try {
    consumeRollingRedisRateLimit
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue(0);
    const response = post(app("session"));
    await vi.runAllTimersAsync();

    expect((await response).status).toBe(200);
    expect(draftTableRowFromText).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
