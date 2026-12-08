import { beforeEach, describe, expect, it, vi } from "vitest";

const BOT = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000c0";

const { deleteSokoBotMock, setAvatarCodeMock } = vi.hoisted(() => ({
  deleteSokoBotMock: vi.fn(),
  setAvatarCodeMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBot: {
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

const { OpenAPIHonoWithAuth } = await import("@/lib/hono");
const nestedApp = (await import("../index")).default;
const app = new OpenAPIHonoWithAuth();
app.route("/", nestedApp);

/**
 * The services refuse a live Cuso inside their write transactions (their
 * own tests cover that); the admin routes must ask them to.
 */
describe("admin writes ask the services to refuse a live Cuso (ADR 0066)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("deletes with the Cuso refusal", async () => {
    await app.request(`http://localhost/${BOT}`, { method: "DELETE" });
    expect(deleteSokoBotMock).toHaveBeenCalledWith(BOT, {
      refuseLiveCuso: true,
    });
  });

  it("sets a look with the Cuso refusal", async () => {
    await app.request(`http://localhost/${BOT}/avatar-code`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "0123456789" }),
    });
    expect(setAvatarCodeMock).toHaveBeenCalledWith(BOT, "0123456789", {
      refuseLiveCuso: true,
    });
  });
});
