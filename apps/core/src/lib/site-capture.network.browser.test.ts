import { execFileSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import type { Browser, Page } from "puppeteer-core";
import { afterEach, describe, expect, it, vi } from "vitest";

const { site, CHROME_PATHS } = vi.hoisted(() => ({
  site: { html: "", onFetch: async () => {} },
  CHROME_PATHS: [
    process.env.CHROMIUM_EXECUTABLE_PATH,
    "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ],
}));

vi.mock("@sokosumi/net", () => {
  const answer = async () => {
    await site.onFetch();
    return new Response(site.html, {
      headers: { "content-type": "text/html" },
    });
  };
  return { ssrfSafeFetch: answer, ssrfSafeStreamFetch: answer };
});

/** A Chrome on this machine: GitHub's Ubuntu runners have one. */
const CHROME = CHROME_PATHS.find(
  (candidate) => candidate && existsSync(candidate),
);
vi.mock("@/config/env", () => ({
  getEnv: () => ({ CHROMIUM_EXECUTABLE_PATH: CHROME }),
}));

import { capturePage, readPageText, withBrowser } from "./site-capture";

/** This machine's own address: WebRTC does not use the loopback interface. */
const OWN_ADDRESS =
  Object.values(networkInterfaces())
    .flat()
    .find((entry) => entry?.family === "IPv4" && !entry.internal)?.address ??
  "127.0.0.1";

/** The process that holds this browser's network, which it starts again. */
async function networkProcess(browser: Browser): Promise<number | undefined> {
  const session = await browser.target().createCDPSession();
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  await session.detach();
  const commands = execFileSync("ps", ["-axww", "-o", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).split("\n");
  return processInfo.find(({ id }) =>
    commands.some(
      (line) =>
        Number.parseInt(line, 10) === id &&
        line.includes("network.mojom.NetworkService"),
    ),
  )?.id;
}

afterEach(() => {
  site.onFetch = async () => {};
});

const READS = [
  [
    "capturePage",
    async (browser: Browser) =>
      (await capturePage(browser, "https://site.test/"))?.title,
  ],
  [
    "readPageText",
    async (browser: Browser) =>
      (await readPageText(browser, "https://site.test/"))?.split("\n")[0],
  ],
] as const;

describe.runIf(Boolean(CHROME))("a captured page's network", () => {
  it.each(
    READS.flatMap(([name, read]) => [
      { name, read, restart: false },
      { name, read, restart: true },
    ]),
  )(
    "$name draws the page and opens no connection of its own (network restarted: $restart)",
    async ({ read, restart }) => {
      let connections = 0;
      const server = createServer((_request, response) => response.end("ok"));
      server.on("connection", () => connections++);
      server.listen(0, "0.0.0.0");
      let packets = 0;
      const udp = createSocket("udp4").on("message", () => packets++);
      udp.bind(0, "0.0.0.0");
      await Promise.all([once(server, "listening"), once(udp, "listening")]);
      const tcpPort = (server.address() as AddressInfo).port;
      const ice = `${OWN_ADDRESS}:${udp.address().port}`;
      site.html = `<!DOCTYPE html><title>Roastery</title>
<body style="margin:0"><h1>Roastery</h1><div style="height:400px;background:#06f"></div>
<script>
  window.open("http://127.0.0.1:${tcpPort}/window");
  window.open("http://localhost:${tcpPort}/window");
  new WebSocket("ws://127.0.0.1:${tcpPort}/socket");
  const peer = new RTCPeerConnection({ iceServers: [
    { urls: "stun:${ice}" },
    { urls: "turn:${ice}?transport=udp", username: "u", credential: "c" },
    { urls: "turn:${OWN_ADDRESS}:${tcpPort}?transport=tcp", username: "u", credential: "c" },
  ] });
  peer.createDataChannel("data");
  peer.setLocalDescription();
</script>`;
      try {
        const title = await withBrowser(async (browser) => {
          if (!restart) return await read(browser);
          const first = await networkProcess(browser);
          expect(first).toBeDefined();
          site.onFetch = async () => {
            site.onFetch = async () => {};
            process.kill(first!, "SIGKILL");
            await vi.waitFor(
              async () => {
                const second = await networkProcess(browser);
                expect(second).toBeDefined();
                expect(second).not.toBe(first);
              },
              { timeout: 10_000 },
            );
          };
          return await read(browser);
        });
        expect(title).toBe("Roastery");
        expect({ connections, packets }).toEqual({
          connections: 0,
          packets: 0,
        });
      } finally {
        udp.close();
        server.closeAllConnections();
        server.close();
      }
    },
    90_000,
  );

  it("closes a window that opens while the screenshot runs", async () => {
    site.html = `<!DOCTYPE html><title>Roastery</title><body style="margin:0"><div style="height:400px;background:#06f"></div>`;
    let closedDuringShot = false;
    const title = await withBrowser(
      async (browser) => {
        const newPage = browser.newPage.bind(browser);
        browser.newPage = async () => {
          // `screenshot` calls this once it holds Puppeteer's screenshot lock.
          const page = (await newPage()) as Page & {
            _screenshot: (options: unknown) => Promise<string>;
          };
          const draw = page._screenshot.bind(page);
          page._screenshot = async (options) => {
            page._screenshot = draw;
            const closed = new Promise<void>((resolve) => {
              page.once("popup", (popup) =>
                popup?.once("close", () => resolve()),
              );
            });
            await page.evaluate(() => {
              window.open("about:blank");
            });
            const [shot] = await Promise.all([
              draw(options),
              closed.then(() => {
                closedDuringShot = true;
              }),
            ]);
            return shot;
          };
          return page;
        };
        return (await capturePage(browser, "https://site.test/"))?.title;
      },
      { signal: AbortSignal.timeout(30_000) },
    );
    expect(title).toBe("Roastery");
    expect(closedDuringShot).toBe(true);
  }, 90_000);

  it("lets a caller that asks for it reach the network", async () => {
    const server = createServer((_request, response) => response.end("ok"));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const load = async (browser: Browser) =>
      (await (await browser.newPage()).goto(url))?.status();
    try {
      expect(await withBrowser(load, { network: true })).toBe(200);
      await expect(withBrowser(load)).rejects.toThrow("ERR_PROXY");
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }, 90_000);
});
