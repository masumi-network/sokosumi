import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isInDataRoom: vi.fn<(pathname: string) => Promise<boolean>>(),
  publicDriveUrl: vi.fn<(pathname: string) => Promise<string | null>>(),
  redis: null as null | {
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
  },
}));

vi.mock("@/lib/drive-blob", () => ({
  isInDataRoom: mocks.isInDataRoom,
  publicDriveUrl: mocks.publicDriveUrl,
}));
vi.mock("@/lib/redis", () => ({ getRedisClient: () => mocks.redis }));

const HOUR = 60 * 60 * 1000;

async function load() {
  vi.resetModules();
  return await import("@/lib/drive-public-url");
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-15T10:00:00Z") });
  mocks.isInDataRoom.mockReset().mockResolvedValue(false);
  mocks.publicDriveUrl
    .mockReset()
    .mockImplementation(async (pathname) => `https://blob.test/${pathname}`);
  mocks.redis = null;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("cachedPublicDriveUrl", () => {
  it("answers a second read from the process without asking Blob", async () => {
    const { cachedPublicDriveUrl, NO_PUBLIC_URLS } = await load();
    const sources = { ...NO_PUBLIC_URLS };
    expect(await cachedPublicDriveUrl("a.png", sources)).toBe(
      "https://blob.test/a.png",
    );
    expect(await cachedPublicDriveUrl("a.png", sources)).toBe(
      "https://blob.test/a.png",
    );
    expect(mocks.publicDriveUrl).toHaveBeenCalledTimes(1);
    expect(sources).toEqual({ process: 1, shared: 0, blob: 1, missing: 0 });
  });

  it("asks Blob again once the copy expired", async () => {
    const { cachedPublicDriveUrl } = await load();
    await cachedPublicDriveUrl("a.png");
    vi.advanceTimersByTime(HOUR + 1);
    await cachedPublicDriveUrl("a.png");
    expect(mocks.publicDriveUrl).toHaveBeenCalledTimes(2);
  });

  it("hides a Data Room file even while a copy is cached", async () => {
    const { cachedPublicDriveUrl } = await load();
    await cachedPublicDriveUrl("a.png");
    mocks.isInDataRoom.mockResolvedValue(true);
    expect(await cachedPublicDriveUrl("a.png")).toBeNull();
  });

  it("treats a failed Data Room check as a Data Room file", async () => {
    const { cachedPublicDriveUrl, NO_PUBLIC_URLS } = await load();
    mocks.isInDataRoom.mockRejectedValue(new Error("db down"));
    const sources = { ...NO_PUBLIC_URLS };
    expect(await cachedPublicDriveUrl("a.png", sources)).toBeNull();
    expect(mocks.publicDriveUrl).not.toHaveBeenCalled();
    expect(sources.missing).toBe(1);
  });

  it("returns null for a Blob failure and does not cache it", async () => {
    const { cachedPublicDriveUrl } = await load();
    mocks.publicDriveUrl.mockRejectedValueOnce(new Error("not found"));
    expect(await cachedPublicDriveUrl("a.png")).toBeNull();
    expect(await cachedPublicDriveUrl("a.png")).toBe("https://blob.test/a.png");
    expect(mocks.publicDriveUrl).toHaveBeenCalledTimes(2);
  });

  it("reads a corrupt Redis copy as missing and writes a fresh one", async () => {
    mocks.redis = {
      get: vi.fn().mockResolvedValue("{not json"),
      set: vi.fn().mockResolvedValue("OK"),
    };
    const { cachedPublicDriveUrl, NO_PUBLIC_URLS } = await load();
    const sources = { ...NO_PUBLIC_URLS };
    expect(await cachedPublicDriveUrl("a.png", sources)).toBe(
      "https://blob.test/a.png",
    );
    expect(sources.blob).toBe(1);
    expect(mocks.redis.set).toHaveBeenCalledWith(
      "cmo:chat-work:url:a.png",
      JSON.stringify({
        url: "https://blob.test/a.png",
        expiresAt: Date.now() + HOUR,
      }),
      "PX",
      HOUR,
    );
  });

  it("keeps at most MAX_PROCESS_URLS copies, dropping the oldest", async () => {
    const { cachedPublicDriveUrl, MAX_PROCESS_URLS } = await load();
    for (let i = 0; i <= MAX_PROCESS_URLS; i += 1)
      await cachedPublicDriveUrl(`f${i}.png`);
    mocks.publicDriveUrl.mockClear();
    // f0 was evicted for the last one; f1 and the newest are still held.
    await cachedPublicDriveUrl(`f${MAX_PROCESS_URLS}.png`);
    await cachedPublicDriveUrl("f1.png");
    expect(mocks.publicDriveUrl).not.toHaveBeenCalled();
    await cachedPublicDriveUrl("f0.png");
    expect(mocks.publicDriveUrl).toHaveBeenCalledWith("f0.png");
  });

  it("drops expired copies before evicting live ones", async () => {
    // A Redis copy keeps its own expiry, so a newer entry can expire first.
    mocks.redis = {
      get: vi.fn(async (key: string) =>
        key.endsWith("soon.png")
          ? JSON.stringify({
              url: "https://blob.test/soon.png",
              expiresAt: Date.now() + 1_000,
            })
          : null,
      ),
      set: vi.fn().mockResolvedValue("OK"),
    };
    const { cachedPublicDriveUrl, MAX_PROCESS_URLS } = await load();
    await cachedPublicDriveUrl("first.png");
    await cachedPublicDriveUrl("soon.png");
    for (let i = 2; i < MAX_PROCESS_URLS; i += 1)
      await cachedPublicDriveUrl(`f${i}.png`);
    vi.advanceTimersByTime(1_001);
    // Full: soon.png has expired and goes; first.png, the oldest, stays.
    await cachedPublicDriveUrl("new.png");
    mocks.publicDriveUrl.mockClear();
    await cachedPublicDriveUrl("first.png");
    expect(mocks.publicDriveUrl).not.toHaveBeenCalled();
  });
});
