import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cacheLifeMock = vi.fn();
const fetchMock = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  cacheLife: (...args: unknown[]) => cacheLifeMock(...args),
}));

import {
  CoreSocialProvidersFetchError,
  getCachedCoreSocialProviders,
} from "./social-providers-cache";

describe("getCachedCoreSocialProviders", () => {
  beforeEach(() => {
    cacheLifeMock.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fetches /auth/social-providers without cookies and applies the minutes cache profile", async () => {
    fetchMock.mockResolvedValue(Response.json({ twitter: true, claude: true }));

    const result = await getCachedCoreSocialProviders("http://localhost:8787");

    expect(result).toEqual({ twitter: true, claude: true });
    expect(cacheLifeMock).toHaveBeenCalledExactlyOnceWith("minutes");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe("http://localhost:8787/auth/social-providers");
    expect(new Headers(init.headers).get("cookie")).toBeNull();
  });

  it("coerces non-true values to false, and a Core without Claude to no Claude", async () => {
    fetchMock.mockResolvedValue(Response.json({ twitter: "yes" }));

    await expect(
      getCachedCoreSocialProviders("http://localhost:8787"),
    ).resolves.toEqual({ twitter: false, claude: false });
  });

  it("throws CoreSocialProvidersFetchError on non-ok HTTP responses so outages are never cached", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 503 }));

    await expect(
      getCachedCoreSocialProviders("http://localhost:8787"),
    ).rejects.toMatchObject({
      name: "CoreSocialProvidersFetchError",
      status: 503,
    });
  });

  it("throws CoreSocialProvidersFetchError on network failures and invalid JSON", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("network down"));

    await expect(
      getCachedCoreSocialProviders("http://localhost:8787"),
    ).rejects.toBeInstanceOf(CoreSocialProvidersFetchError);

    fetchMock.mockResolvedValueOnce(
      new Response("not-json", {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(
      getCachedCoreSocialProviders("http://localhost:8787"),
    ).rejects.toBeInstanceOf(CoreSocialProvidersFetchError);
  });

  it("rethrows PPR hanging-promise rejections untouched", async () => {
    const hanging = Object.assign(new Error("Hanging promise rejection"), {
      digest: "HANGING_PROMISE_REJECTION",
    });
    fetchMock.mockRejectedValue(hanging);

    await expect(
      getCachedCoreSocialProviders("http://localhost:8787"),
    ).rejects.toBe(hanging);
  });
});
