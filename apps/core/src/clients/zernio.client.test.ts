import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ZernioApiError,
  ZernioJobFailedError,
  zernioRequest,
} from "./zernio.client";

vi.mock("@/config/env", () => ({
  getEnv: () => ({ ZERNIO_API_KEY: "test-key" }),
}));
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn() }));

const request = vi.fn<typeof fetch>();
beforeEach(() => {
  request.mockReset();
  vi.stubGlobal("fetch", request);
  vi.mocked(delay).mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Zernio errorCodeOf", () => {
  it.each([
    [
      '{"error":{"code":"post_not_found","message":"missing"}}',
      "post_not_found",
    ],
    ['{"code":"not_nested"}', null],
    ['{"error":{"code":42}}', null],
    ['{"error":null}', null],
    ["<html>unavailable</html>", null],
    ["", null],
  ])("keeps the HTTP status and parses %s", async (body, code) => {
    request.mockResolvedValueOnce(new Response(body, { status: 404 }));
    const error = await zernioRequest("/posts/missing").catch(
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(ZernioApiError);
    expect(error).toMatchObject({ status: 404, code });
  });
});

describe("waitForZernioJob on delete", () => {
  const remove = (signal?: AbortSignal) =>
    zernioRequest("/accounts/abc", {
      method: "DELETE",
      idempotencyKey: "key",
      signal,
    });
  const job = (status: string, httpStatus = 200) =>
    Response.json({ id: "job/1", status }, { status: httpStatus });

  it("polls a queued job until running and then succeeded", async () => {
    request
      .mockResolvedValueOnce(job("queued", 202))
      .mockResolvedValueOnce(job("running"))
      .mockResolvedValueOnce(job("succeeded"));
    const signal = new AbortController().signal;
    await remove(signal);
    expect(request).toHaveBeenCalledTimes(3);
    for (const n of [2, 3])
      expect(request).toHaveBeenNthCalledWith(
        n,
        "https://api.zernio.com/v2/jobs/job%2F1",
        expect.objectContaining({ method: "GET", signal }),
      );
    expect(delay).toHaveBeenCalledTimes(2);
    expect(delay).toHaveBeenCalledWith(2000, undefined, { signal });
  });
  it("propagates the failed job id", async () => {
    request
      .mockResolvedValueOnce(job("running", 202))
      .mockResolvedValueOnce(job("failed"));
    const error = await remove().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ZernioJobFailedError);
    expect(error).toMatchObject({ jobId: "job/1" });
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("stops after 60 polls", async () => {
    request
      .mockResolvedValueOnce(job("queued", 202))
      .mockImplementation(async () => job("running"));
    await expect(remove()).rejects.toThrow(ZernioJobFailedError);
    expect(request).toHaveBeenCalledTimes(61);
    expect(delay).toHaveBeenCalledTimes(60);
  });
  it.each([200, 204])(
    "accepts a synchronous %i without polling",
    async (status) => {
      request.mockResolvedValueOnce(
        status === 204
          ? new Response(null, { status })
          : Response.json({ deleted: true }),
      );
      await remove();
      expect(request).toHaveBeenCalledTimes(1);
      expect(delay).not.toHaveBeenCalled();
    },
  );
  it("ignores a missing resource but propagates a missing job", async () => {
    request
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(job("queued", 202))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(remove()).resolves.toBeNull();
    await expect(remove()).rejects.toMatchObject({ status: 404 });
  });
  it("refuses a malformed accepted job", async () => {
    request.mockResolvedValueOnce(
      Response.json({ status: "running" }, { status: 202 }),
    );
    await expect(remove()).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });
});
