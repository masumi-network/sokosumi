import type { Browser } from "puppeteer-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { streamFetch } = vi.hoisted(() => ({ streamFetch: vi.fn() }));
vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ssrfSafeStreamFetch: streamFetch,
}));

import {
  BOT_CHECK_MAX_TEXT,
  botCheckInHeaders,
  findBotCheck,
} from "./site-bot-check";
import { capturePage } from "./site-capture";

function onPage(page: { title?: string; text?: string; has?: string }) {
  vi.stubGlobal("document", {
    title: page.title ?? "",
    body: { innerText: page.text ?? "" },
    querySelector: (selector: string) =>
      page.has && selector.includes(page.has) ? {} : null,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("botCheckInHeaders", () => {
  it.each([
    [{ "x-vercel-mitigated": "challenge" }, "vercel"],
    [{ "x-vercel-mitigated": "deny" }, "vercel"],
    [{ "cf-mitigated": "challenge" }, "cloudflare"],
    [{ "x-amzn-waf-action": "captcha" }, "aws_waf"],
    [{ server: "cloudflare", "x-vercel-id": "fra1::abc" }, null],
  ])("reads %o as %s", (headers, by) => {
    expect(botCheckInHeaders(headers as Record<string, string>)).toBe(by);
  });
});

describe("findBotCheck", () => {
  it.each([
    [{ title: "Just a moment..." }, "unknown"],
    [{ title: "Vercel Security Checkpoint" }, "unknown"],
    [{ has: "_Incapsula_Resource" }, "imperva"],
    [{ has: "captcha-delivery.com" }, "datadome"],
    [{ title: "Roastery", text: "Coffee, roasted to order." }, null],
    [{ title: "Just a moment of calm: our teas" }, null],
  ])("reads %o as %s", (page, by) => {
    onPage(page);
    expect(findBotCheck(BOT_CHECK_MAX_TEXT)).toBe(by);
  });

  it("keeps a real page that holds a captcha", () => {
    onPage({ has: "#px-captcha", text: "Our coffee. ".repeat(200) });
    expect(findBotCheck(BOT_CHECK_MAX_TEXT)).toBeNull();
  });
});

describe("capturePage on a site that turns us away", () => {
  const CHROME = "Mozilla/5.0 HeadlessChrome/159.0.0.0";

  /** A browser whose one page gets this answer; styles never load. */
  function browser(answer: {
    status: number;
    headers?: Record<string, string>;
    inPage?: string | null;
  }) {
    const page = {
      setViewport: vi.fn(),
      setUserAgent: vi.fn(),
      evaluateOnNewDocument: vi.fn(),
      setRequestInterception: vi.fn(),
      on: vi.fn(),
      goto: vi.fn(async () => ({
        status: () => answer.status,
        headers: () => answer.headers ?? {},
      })),
      waitForNetworkIdle: vi.fn(async () => undefined),
      evaluate: vi.fn(async (run: unknown) =>
        run === findBotCheck ? (answer.inPage ?? null) : true,
      ),
      screenshot: vi.fn(),
      close: vi.fn(async () => undefined),
    };
    const chrome: Browser = Object.assign(Object.create(null), {
      createBrowserContext: async () => ({
        newPage: async () => page,
        close: async () => undefined,
      }),
      userAgent: async () => CHROME,
    });
    return { page, browser: chrome };
  }

  beforeEach(() => {
    streamFetch.mockReset();
    streamFetch.mockResolvedValue(new Response("", { status: 200 }));
  });

  it.each([
    [
      { status: 429, headers: { "x-vercel-mitigated": "challenge" } },
      { reason: "bot_check", status: 429, by: "vercel" },
    ],
    [
      { status: 200, inPage: "imperva" },
      { reason: "bot_check", status: 200, by: "imperva" },
    ],
    [{ status: 403 }, { reason: "refused", status: 403 }],
  ])(
    "takes no picture of %o, says why and does not load it again",
    async (answer, miss) => {
      const { page, browser: chrome } = browser(answer);
      const onMiss = vi.fn();

      await expect(
        capturePage(chrome, "https://shop.example/", {
          width: 390,
          height: 844,
          onMiss,
        }),
      ).resolves.toBeNull();

      expect(onMiss).toHaveBeenCalledExactlyOnceWith(miss);
      expect(page.goto).toHaveBeenCalledOnce();
      expect(page.screenshot).not.toHaveBeenCalled();
    },
  );

  it("names a broken page apart from one that turned us away", async () => {
    const { page, browser: chrome } = browser({ status: 200 });
    const onMiss = vi.fn();
    await capturePage(chrome, "https://shop.example/", {
      width: 390,
      height: 844,
      onMiss,
    });
    expect(onMiss).toHaveBeenCalledExactlyOnceWith({
      reason: "styles_missing",
    });
    expect(page.goto).toHaveBeenCalledTimes(2);
  });

  it("adds our name to the browser's own only when a capture asks for it", async () => {
    const named = browser({ status: 403 });
    await capturePage(named.browser, "https://shop.example/", {
      width: 390,
      height: 844,
      agent: "CMOxyzBot/1.0",
    });
    expect(named.page.setUserAgent).toHaveBeenCalledExactlyOnceWith({
      userAgent: `${CHROME} CMOxyzBot/1.0`,
    });
    expect(streamFetch).toHaveBeenLastCalledWith(
      "https://shop.example/",
      expect.objectContaining({
        headers: { "user-agent": `${CHROME} CMOxyzBot/1.0` },
      }),
    );

    const plain = browser({ status: 403 });
    await capturePage(plain.browser, "https://shop.example/");
    expect(plain.page.setUserAgent).not.toHaveBeenCalled();
    expect(streamFetch.mock.lastCall?.[1]).not.toHaveProperty("headers");
  });
});
