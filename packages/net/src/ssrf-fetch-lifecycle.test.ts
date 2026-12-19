import http from "node:http";
import type { Socket } from "node:net";
import { Duplex } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { useAgent } = vi.hoisted(() => ({ useAgent: vi.fn() }));
vi.mock("request-filtering-agent", () => ({ useAgent }));

import {
  isSsrfRequestUnsent,
  SsrfMalformedReplyError,
  ssrfSafeFetch,
  ssrfSafeStreamFetch,
} from "./ssrf-fetch.js";

/** Feed HTTP bytes to the native parser without opening a network socket. */
function syntheticConnection(response: string) {
  let requestBytes = "";
  let responded = false;
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      requestBytes += chunk.toString();
      callback();
      if (!responded && requestBytes.includes("\r\n\r\n")) {
        responded = true;
        queueMicrotask(() => socket.push(Buffer.from(response)));
      }
    },
  });
  const agent = new http.Agent({ keepAlive: false });
  agent.createConnection = () => socket as Socket;
  useAgent.mockReturnValue(agent);
  return { socket, agent };
}

describe("SSRF invariant: HTTP protocol changes cannot escape the guarded fetch lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["buffered", ssrfSafeFetch],
    ["streaming", ssrfSafeStreamFetch],
  ] as const)(
    "rejects native HTTP 101 upgrade in the %s API and closes the detached socket",
    async (_mode, fetchResponse) => {
      const { socket, agent } = syntheticConnection(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      );
      const controller = new AbortController();
      let abortTimer: ReturnType<typeof setTimeout> | undefined;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = fetchResponse("http://coworker.example/responses", {
          signal: controller.signal,
          maxResponseBytes: 1024,
        }).then(
          () => "resolved",
          (error: Error) => error.message,
        );
        abortTimer = setTimeout(() => controller.abort(), 25);
        const outcome = await Promise.race([
          result,
          new Promise<string>((resolve) => {
            deadline = setTimeout(() => resolve("hung after abort"), 75);
          }),
        ]);
        expect(outcome).toBe("Response upgrades are not supported");
        expect(socket.destroyed).toBe(true);
      } finally {
        clearTimeout(abortTimer);
        clearTimeout(deadline);
        socket.destroy();
        agent.destroy();
      }
    },
  );

  it.each([
    ["buffered", ssrfSafeFetch],
    ["streaming", ssrfSafeStreamFetch],
  ] as const)(
    "rejects native CONNECT tunneling in the %s API and closes the detached socket",
    async (_mode, fetchResponse) => {
      const { socket, agent } = syntheticConnection(
        "HTTP/1.1 200 Connection Established\r\n\r\n",
      );
      const controller = new AbortController();
      let abortTimer: ReturnType<typeof setTimeout> | undefined;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = fetchResponse("http://coworker.example/responses", {
          method: "CONNECT",
          signal: controller.signal,
          maxResponseBytes: 1024,
        }).then(
          () => "resolved",
          (error: Error) => error.message,
        );
        abortTimer = setTimeout(() => controller.abort(), 25);
        const outcome = await Promise.race([
          result,
          new Promise<string>((resolve) => {
            deadline = setTimeout(() => resolve("hung after abort"), 75);
          }),
        ]);
        expect(outcome).toBe("Response tunnels are not supported");
        expect(socket.destroyed).toBe(true);
      } finally {
        clearTimeout(abortTimer);
        clearTimeout(deadline);
        socket.destroy();
        agent.destroy();
      }
    },
  );
});

// SOKOSUMI-CORE-7J: the parser hands over any three-digit status, `Response`
// takes 200-599 only, and a throw in a stream listener kills the process.
describe("SSRF fetch: a reply Response cannot represent is an error, not a crash", () => {
  it.each(["099", "101", "600", "999"])(
    "rejects upstream status %s in both APIs",
    async (status) => {
      for (const fetchResponse of [ssrfSafeFetch, ssrfSafeStreamFetch]) {
        const { socket, agent } = syntheticConnection(
          `HTTP/1.1 ${status} Odd\r\nContent-Length: 0\r\n\r\n`,
        );
        try {
          const reply = fetchResponse("http://tool.example/", {
            maxResponseBytes: 1024,
          });
          await expect(reply).rejects.toBeInstanceOf(SsrfMalformedReplyError);
          await expect(reply).rejects.toThrow(
            `Unsupported response status: ${Number(status)}`,
          );
        } finally {
          socket.destroy();
          agent.destroy();
        }
      }
    },
  );

  it("rejects a status text that Response refuses", async () => {
    for (const fetchResponse of [ssrfSafeFetch, ssrfSafeStreamFetch]) {
      const { socket, agent } = syntheticConnection(
        "HTTP/1.1 200 O\u0001K\r\nContent-Length: 0\r\n\r\n",
      );
      try {
        await expect(
          fetchResponse("http://tool.example/", { maxResponseBytes: 1024 }),
        ).rejects.toThrow(/statusText/);
      } finally {
        socket.destroy();
        agent.destroy();
      }
    }
  });
});

describe("whether a failed request ever left Core", () => {
  async function listening(
    onRequest: http.RequestListener = (_request, response) => response.end(),
  ) {
    const server = http.createServer(onRequest);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    return { server, url: `http://127.0.0.1:${port}/mcp` };
  }

  function failure(url: string, method = "POST") {
    const agent = new http.Agent({ keepAlive: false });
    useAgent.mockReturnValue(agent);
    return ssrfSafeFetch(url, {
      method,
      body: method === "POST" ? "{}" : undefined,
      maxResponseBytes: 1024,
    }).then(
      () => {
        throw new Error("expected the request to fail");
      },
      (error: unknown) => {
        agent.destroy();
        return error;
      },
    );
  }

  it("counts a refused connection as never sent", async () => {
    const { server, url } = await listening();
    await new Promise((resolve) => server.close(resolve));

    const error = await failure(url);

    expect(error).toMatchObject({ code: "ECONNREFUSED" });
    expect(isSsrfRequestUnsent(error)).toBe(true);
  });

  it("counts a connection dropped after the request went out as sent", async () => {
    const { server, url } = await listening((request) =>
      request.socket.destroy(),
    );
    try {
      const error = await failure(url);

      expect(isSsrfRequestUnsent(error)).toBe(false);
    } finally {
      server.close();
    }
  });

  it("counts a redirect to a refused connection as sent: the first hop went out", async () => {
    const closed = await listening();
    await new Promise((resolve) => closed.server.close(resolve));
    const { server, url } = await listening((_request, response) => {
      response.writeHead(302, { location: closed.url }).end();
    });
    try {
      const error = await failure(url, "GET");

      expect(error).toMatchObject({ code: "ECONNREFUSED" });
      expect(isSsrfRequestUnsent(error)).toBe(false);
    } finally {
      server.close();
    }
  });
});
