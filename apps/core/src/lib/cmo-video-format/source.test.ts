import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("@sokosumi/net", () => ({ ssrfSafeFetch: fetchMock }));

import {
  downloadReferenceVideo,
  MAX_REFERENCE_VIDEO_BYTES,
  parseXStatusLink,
} from "./source";

describe("parseXStatusLink", () => {
  it.each([
    "https://x.com/aiwithaj_/status/2134638735837065489",
    "https://twitter.com/aiwithaj_/status/2134638735837065489?s=20&t=abc",
    "https://www.x.com/aiwithaj_/status/2134638735837065489/video/1",
    "https://mobile.twitter.com/aiwithaj_/status/2134638735837065489",
    "  http://x.com/aiwithaj_/statuses/2134638735837065489  ",
  ])("reads %s as one canonical link", (raw) => {
    expect(parseXStatusLink(raw)).toEqual({
      user: "aiwithaj_",
      statusId: "2134638735837065489",
      canonicalUrl: "https://x.com/aiwithaj_/status/2134638735837065489",
    });
  });

  it("reads links without a user name", () => {
    expect(parseXStatusLink("https://x.com/i/status/42")?.canonicalUrl).toBe(
      "https://x.com/i/status/42",
    );
    expect(
      parseXStatusLink("https://x.com/i/web/status/42")?.canonicalUrl,
    ).toBe("https://x.com/i/status/42");
  });

  it.each([
    "https://x.com/aiwithaj_",
    "https://x.com.evil.com/a/status/1",
    "https://youtube.com/watch?v=1",
    "ftp://x.com/a/status/1",
    "not a link",
  ])("refuses %s", (raw) => {
    expect(parseXStatusLink(raw)).toBeNull();
  });
});

describe("downloadReferenceVideo", () => {
  beforeEach(() => fetchMock.mockReset());

  it("resolves the post's first video through fxtwitter and downloads it with a size cap", async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          tweet: {
            media: {
              videos: [{ url: "https://video.twimg.com/a.mp4" }],
            },
          },
        }),
      )
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
    const bytes = await downloadReferenceVideo(
      "https://x.com/aiwithaj_/status/2134638735837065489",
    );
    expect([...bytes]).toEqual([1, 2, 3]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.fxtwitter.com/aiwithaj_/status/2134638735837065489",
    );
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://video.twimg.com/a.mp4");
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      maxResponseBytes: MAX_REFERENCE_VIDEO_BYTES,
    });
  });

  it("explains a post without a video", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ tweet: { media: null } }));
    await expect(
      downloadReferenceVideo("https://x.com/a/status/1"),
    ).rejects.toThrow("That X post has no video.");
  });

  it("explains a download that is too large or fails", async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          tweet: {
            media: { videos: [{ url: "https://video.twimg.com/a.mp4" }] },
          },
        }),
      )
      .mockRejectedValueOnce(new Error("Response exceeds maxResponseBytes"));
    await expect(
      downloadReferenceVideo("https://x.com/a/status/1"),
    ).rejects.toThrow("larger than 50 MB");
  });

  it("refuses a stored link that is not an X post", async () => {
    await expect(
      downloadReferenceVideo("https://example.com/v.mp4"),
    ).rejects.toThrow("Only X links for now.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cancels the lookup before it can start a video download", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementationOnce(async (_url, { signal }) => {
      controller.abort(new Error("Job cancelled"));
      expect(signal.aborted).toBe(true);
      return Response.json({
        tweet: {
          media: { videos: [{ url: "https://video.twimg.com/a.mp4" }] },
        },
      });
    });
    await expect(
      downloadReferenceVideo("https://x.com/a/status/1", controller.signal),
    ).rejects.toThrow("Job cancelled");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
