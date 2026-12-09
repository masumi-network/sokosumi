import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/middleware/auth-middleware", () => ({
  withSession:
    <TParams extends Record<string, unknown>, TResult>(
      handler: (params: TParams) => Promise<TResult>,
    ) =>
    async (params: TParams) =>
      handler(params),
}));

vi.mock("@/lib/clients/utils/core-api-base-url", () => ({
  getServerCoreApiBaseUrl: () => "https://core.test/v1",
}));

const { testApiKeyAction } = await import("./action");

const USER = {
  id: "user_1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  name: "Ada Lovelace",
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  emailVerified: true,
  image: null,
  role: "user",
};

const fetchMock =
  vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

describe("testApiKeyAction", () => {
  it("asks Core for /users/me with only the key as credential", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        data: USER,
        meta: { timestamp: "2026-01-01T00:00:00.000Z", requestId: "r1" },
      }),
    );

    const result = await testApiKeyAction({ apiKey: " soko_mainnet_abc \n" });

    expect(result).toEqual({
      ok: true,
      value: { name: "Ada Lovelace", email: "ada@example.com" },
    });
    const [input, init] = fetchMock.mock.calls[0] ?? [];
    const request = new Request(input as RequestInfo, init);
    expect(request.url).toBe("https://core.test/v1/users/me");
    expect(request.headers.get("authorization")).toBe(
      "Bearer soko_mainnet_abc",
    );
    expect(request.headers.get("cookie")).toBeNull();
  });

  it("returns Core's status when the key is refused", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ error: "Unauthorized" }, { status: 401 }),
    );

    const result = await testApiKeyAction({ apiKey: "soko_mainnet_bad" });

    expect(result).toEqual({
      ok: false,
      error: { code: "UNAUTHORIZED", status: 401 },
    });
  });

  it("keeps a Core error apart from a refused key", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ error: "InternalServerError" }, { status: 500 }),
    );

    const result = await testApiKeyAction({ apiKey: "soko_mainnet_abc" });

    expect(result).toEqual({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR", status: 500 },
    });
  });

  it("reports a failure when Core cannot be reached", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));

    const result = await testApiKeyAction({ apiKey: "soko_mainnet_abc" });

    expect(result).toEqual({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR", status: undefined },
    });
  });
});
