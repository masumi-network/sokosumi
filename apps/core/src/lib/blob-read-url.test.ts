import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  issueSignedToken: vi.fn(),
  presignUrl: vi.fn(),
}));
vi.mock("@vercel/blob", () => mocks);

import { privateBlobReadUrl, privateBlobReadUrls } from "./blob-read-url";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.issueSignedToken.mockResolvedValue("signed-test-capability");
  mocks.presignUrl.mockResolvedValue({
    presignedUrl: "https://blob.example/image?signature=test",
  });
});

describe("private blob read URL", () => {
  it("scopes a short-lived capability to one private object and read operation", async () => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValueOnce(now);
    expect(
      await privateBlobReadUrl(
        "projects/asset.png",
        "studio-test-store",
        600_000,
      ),
    ).toBe("https://blob.example/image?signature=test");
    expect(mocks.issueSignedToken).toHaveBeenCalledWith({
      token: "studio-test-store",
      pathname: "projects/asset.png",
      operations: ["get"],
      validUntil: now + 600_000,
    });
    expect(mocks.presignUrl).toHaveBeenCalledWith("signed-test-capability", {
      operation: "get",
      pathname: "projects/asset.png",
      access: "private",
      validUntil: now + 600_000,
    });
  });

  it("propagates signing failures without falling back to a public URL", async () => {
    mocks.issueSignedToken.mockRejectedValue(new Error("signing unavailable"));
    await expect(
      privateBlobReadUrl("projects/asset.png", "studio-test-store", 600_000),
    ).rejects.toThrow("signing unavailable");
    expect(mocks.presignUrl).not.toHaveBeenCalled();
  });
});

describe("private blob read URLs for many objects", () => {
  const VALID_MS = 1_800_000;
  // The delegation cache lives for the module, so each test signs for its own store.
  let store = 0;
  const nextStore = () => `library-store-${(store += 1)}`;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T10:00:00Z"));
    mocks.issueSignedToken.mockImplementation(
      async (options: { validUntil: number }) => ({
        delegationToken: `delegation-${mocks.issueSignedToken.mock.calls.length}`,
        clientSigningToken: "client-signing",
        validUntil: options.validUntil,
      }),
    );
    mocks.presignUrl.mockImplementation(
      async (_token: unknown, options: { pathname: string }) => ({
        presignedUrl: `https://blob.example/${options.pathname}?signature=x`,
      }),
    );
  });

  it("signs every pathname under one store-wide read delegation", async () => {
    const token = nextStore();
    const urls = await privateBlobReadUrls(
      ["library/a.jpg", "library/b.jpg", "library/c.png"],
      token,
      VALID_MS,
    );
    expect(urls).toEqual([
      "https://blob.example/library/a.jpg?signature=x",
      "https://blob.example/library/b.jpg?signature=x",
      "https://blob.example/library/c.png?signature=x",
    ]);
    expect(mocks.issueSignedToken).toHaveBeenCalledTimes(1);
    expect(mocks.issueSignedToken).toHaveBeenCalledWith({
      token,
      pathname: "*",
      operations: ["get"],
      validUntil: Date.now() + 2 * VALID_MS,
    });
    expect(mocks.presignUrl).toHaveBeenCalledWith(
      expect.objectContaining({ delegationToken: "delegation-1" }),
      {
        operation: "get",
        pathname: "library/b.jpg",
        access: "private",
        validUntil: Date.now() + VALID_MS,
      },
    );
  });

  it("reuses the delegation while a whole URL lifetime is left on it", async () => {
    const token = nextStore();
    await privateBlobReadUrls(["library/a.jpg"], token, VALID_MS);
    vi.advanceTimersByTime(25 * 60_000);
    await privateBlobReadUrls(["library/b.jpg"], token, VALID_MS);
    expect(mocks.issueSignedToken).toHaveBeenCalledTimes(1);
    expect(mocks.presignUrl).toHaveBeenLastCalledWith(
      expect.objectContaining({ delegationToken: "delegation-1" }),
      expect.objectContaining({ validUntil: Date.now() + VALID_MS }),
    );
    vi.advanceTimersByTime(10 * 60_000);
    await privateBlobReadUrls(["library/c.jpg"], token, VALID_MS);
    expect(mocks.issueSignedToken).toHaveBeenCalledTimes(2);
    expect(mocks.presignUrl).toHaveBeenLastCalledWith(
      expect.objectContaining({ delegationToken: "delegation-2" }),
      expect.anything(),
    );
  });

  it("issues one delegation for requests that arrive together", async () => {
    const token = nextStore();
    await Promise.all([
      privateBlobReadUrls(["a.jpg"], token, VALID_MS),
      privateBlobReadUrls(["b.jpg"], token, VALID_MS),
    ]);
    expect(mocks.issueSignedToken).toHaveBeenCalledTimes(1);
  });

  it("keeps one delegation per store token", async () => {
    await privateBlobReadUrls(["a.jpg"], nextStore(), VALID_MS);
    await privateBlobReadUrls(["b.jpg"], nextStore(), VALID_MS);
    expect(mocks.issueSignedToken).toHaveBeenCalledTimes(2);
  });

  it("asks again after a failed delegation", async () => {
    const token = nextStore();
    mocks.issueSignedToken.mockRejectedValueOnce(new Error("signing down"));
    await expect(
      privateBlobReadUrls(["a.jpg"], token, VALID_MS),
    ).rejects.toThrow("signing down");
    await expect(
      privateBlobReadUrls(["a.jpg"], token, VALID_MS),
    ).resolves.toHaveLength(1);
  });
});
