import { beforeEach, describe, expect, it, vi } from "vitest";

const CUSO = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000c0";
const ASSISTANT = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000a0";

const { deleteSokoBotMock, setAvatarCodeMock, liveCuso } = vi.hoisted(() => ({
  deleteSokoBotMock: vi.fn(),
  setAvatarCodeMock: vi.fn(),
  liveCuso: { value: true },
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBot: {
      // Live Cuso only when the query asks for a live Cuso by his id.
      findFirst: async ({
        where,
      }: {
        where: { id: string; archivedAt?: null; userId?: null };
      }) =>
        where.id === CUSO &&
        where.userId === null &&
        where.archivedAt === null &&
        liveCuso.value
          ? { id: CUSO }
          : null,
      findUnique: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
      }),
    },
  },
}));

vi.mock("@/services/soko-bot-deletion.service", () => ({
  deleteSokoBot: deleteSokoBotMock,
}));

vi.mock("@/services/soko-bot-avatar-code.service", () => ({
  setSokoBotAvatarCode: setAvatarCodeMock,
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  return {
    ...actual,
    authMiddleware: async (
      c: { set: (key: string, value: unknown) => void },
      next: () => Promise<void>,
    ) => {
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId: "user_admin",
        organizationId: null,
        role: "admin",
      });
      await next();
    },
  };
});

const { errorHandler } = await import("@/helpers/error-handler");
const { OpenAPIHonoWithAuth } = await import("@/lib/hono");
const nestedApp = (await import("../index")).default;
const app = new OpenAPIHonoWithAuth();
app.route("/", nestedApp);
app.onError(errorHandler);

const remove = (id: string) =>
  app.request(`http://localhost/${id}`, { method: "DELETE" });
const setLook = (id: string) =>
  app.request(`http://localhost/${id}/avatar-code`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: "0123456789" }),
  });

describe("admin writes on a live Cuso (ADR 0066)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    liveCuso.value = true;
    deleteSokoBotMock.mockResolvedValue({ deleted: true });
  });

  it("refuses deleting him with 409", async () => {
    const response = await remove(CUSO);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      kind: "cmo_project_read_only",
    });
    expect(deleteSokoBotMock).not.toHaveBeenCalled();
  });

  it("refuses a new look for him with 409", async () => {
    const response = await setLook(CUSO);
    expect(response.status).toBe(409);
    expect(setAvatarCodeMock).not.toHaveBeenCalled();
  });

  it("deletes another bot, and an archived Cuso", async () => {
    await remove(ASSISTANT);
    liveCuso.value = false;
    await remove(CUSO);
    expect(deleteSokoBotMock.mock.calls).toEqual([[ASSISTANT], [CUSO]]);
  });
});
