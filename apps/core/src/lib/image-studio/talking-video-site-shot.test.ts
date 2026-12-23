import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

const { capturePageMock, withBrowserMock } = vi.hoisted(() => ({
  capturePageMock: vi.fn(),
  withBrowserMock: vi.fn(),
}));
vi.mock("@/lib/site-capture", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site-capture")>()),
  capturePage: capturePageMock,
  withBrowser: withBrowserMock,
}));

import { BrowserBusy, type CaptureViewport } from "@/lib/site-capture";
import {
  captureTalkingVideoSitePage,
  SITE_SHOT_AGENT,
} from "./talking-video-brand";

const SITE = "https://shop.example/";

describe("captureTalkingVideoSitePage", () => {
  it("names itself on the brand's site", async () => {
    withBrowserMock.mockImplementation((work) => work("browser"));
    capturePageMock.mockResolvedValue({
      screenshot: await sharp({
        create: { width: 360, height: 640, channels: 3, background: "#224466" },
      })
        .jpeg()
        .toBuffer(),
    });

    await captureTalkingVideoSitePage(SITE);

    expect(capturePageMock).toHaveBeenCalledWith(
      "browser",
      SITE,
      expect.objectContaining({ width: 360, agent: SITE_SHOT_AGENT }),
    );
    // Owners put this name in their firewall rules.
    expect(SITE_SHOT_AGENT).toMatch(/^CMOxyzBot\//);
  });

  it("throws the reason the page gave no picture", async () => {
    withBrowserMock.mockImplementation((work) => work("browser"));
    const miss = { reason: "bot_check", status: 429, by: "vercel" };
    capturePageMock.mockImplementation(
      async (_browser, _url, viewport: CaptureViewport) => {
        viewport.onMiss?.(miss as never);
        return null;
      },
    );

    await expect(captureTalkingVideoSitePage(SITE)).rejects.toMatchObject({
      name: "SiteShotUnavailable",
      miss,
    });
  });

  it("tells a page out of time from a busy browser and a full disk", async () => {
    withBrowserMock.mockRejectedValueOnce(
      new DOMException("timed out", "TimeoutError"),
    );
    await expect(captureTalkingVideoSitePage(SITE)).rejects.toMatchObject({
      miss: { reason: "timed_out" },
    });

    const busy = new BrowserBusy("queue");
    withBrowserMock.mockRejectedValueOnce(busy);
    await expect(captureTalkingVideoSitePage(SITE)).rejects.toBe(busy);

    const full = Object.assign(new Error("full"), { code: "ENOSPC" });
    withBrowserMock.mockRejectedValueOnce(full);
    await expect(captureTalkingVideoSitePage(SITE)).rejects.toBe(full);
  });
});
