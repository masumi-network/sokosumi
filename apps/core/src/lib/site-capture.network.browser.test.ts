import { createSocket } from "node:dgram";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { describe, expect, it, vi } from "vitest";

const { site, CHROME_PATHS } = vi.hoisted(() => ({
  site: { html: "" },
  CHROME_PATHS: [
    process.env.CHROMIUM_EXECUTABLE_PATH,
    "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ],
}));

vi.mock("@sokosumi/net", () => {
  const answer = async () =>
    new Response(site.html, { headers: { "content-type": "text/html" } });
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

describe.runIf(Boolean(CHROME))("a captured page's network", () => {
  it.each([
    [
      "capturePage",
      async (browser: Parameters<typeof capturePage>[0]) =>
        (await capturePage(browser, "https://site.test/"))?.title,
    ],
    [
      "readPageText",
      async (browser: Parameters<typeof capturePage>[0]) =>
        (await readPageText(browser, "https://site.test/"))?.split("\n")[0],
    ],
  ])(
    "%s draws the page and opens no connection of its own",
    async (_name, read) => {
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
        expect(await withBrowser(read)).toBe("Roastery");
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
});
