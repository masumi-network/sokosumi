import { readFileSync } from "node:fs";

import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvConfig } from "@/config/env";
import { coreLogEvents, expectCoreLogWhys } from "@/test/core-log";

import vercelConfig from "../vercel.json";
import api from "./api";
import { fetchSync } from "./sync";

const {
  createMarkdownFromOpenApiMock,
  getBetterAuthPublicBaseUrlMock,
  getEnvMock,
  getOpenAPI31DocumentMock,
  initSentryMock,
  serveMock,
} = vi.hoisted(() => ({
  createMarkdownFromOpenApiMock: vi.fn(),
  getBetterAuthPublicBaseUrlMock: vi.fn(() => "http://localhost:8787"),
  getEnvMock: vi.fn<() => Partial<EnvConfig>>(() => ({
    NODE_ENV: "development",
    PORT: 8787,
  })),
  getOpenAPI31DocumentMock: vi.fn(),
  initSentryMock: vi.fn(),
  serveMock: vi.fn(),
}));

vi.mock("@hono/node-server", () => ({
  serve: serveMock,
}));

vi.mock("@scalar/hono-api-reference", () => ({
  Scalar: () => {
    return () => new Response("docs");
  },
}));

vi.mock("@/config/env", () => ({
  getBetterAuthPublicBaseUrl: getBetterAuthPublicBaseUrlMock,
  getEnv: getEnvMock,
}));

vi.mock("@/lib/sentry", () => ({
  initSentry: initSentryMock,
}));

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: vi.fn(),
      verifyApiKey: vi.fn(),
    },
  },
}));

vi.mock("@/routes/auth/index", () => {
  const app = new Hono();
  app.get("/open-api/generate-schema", (c) => {
    return c.json({ auth: true });
  });
  app.post("/oauth2/register", (c) => c.json({ client_id: "cmo-client" }, 201));
  app.post("/oauth2/token", (c) => c.json({ access_token: "token" }));

  return { default: app };
});

vi.mock("@/routes/sync/index", () => {
  const app = new Hono();
  app.get("/jobs", (c) => c.text("sync jobs", 401));
  return { default: app };
});

vi.mock("@/routes/mcp/cmo", () => {
  const app = new Hono();
  app.get("/", (c) => c.json({ surface: "cmo-mcp" }));
  app.get("/callbacks/polar-done", (c) => c.text("polar-done"));

  return { default: app };
});

vi.mock("@/routes/well-known/index", () => {
  const app = new Hono();
  app.get("/.well-known/oauth-authorization-server/auth", (c) =>
    c.json({ issuer: "http://localhost:8787/auth" }),
  );

  return { default: app };
});

vi.mock("@/routes/v1/index", () => {
  const app = new Hono();
  app.get("/openapi.json", (c) => {
    return c.json({ openapi: "3.1.0" });
  });
  Object.assign(app, {
    getOpenAPI31Document: getOpenAPI31DocumentMock,
  });

  return { default: app };
});

type FetchHandler = (request: Request) => Promise<Response>;

async function loadFetchHandler(): Promise<FetchHandler> {
  vi.resetModules();

  // biome-ignore lint/plugin/core-test-route-imports: Launcher assertions exercise startup and an empty docs cache under each test's mocks.
  await import("./index");

  expect(serveMock).toHaveBeenCalledTimes(1);

  const options = serveMock.mock.calls[0]?.[0] as { fetch: FetchHandler };
  return options.fetch;
}

describe("core index", () => {
  const loadMarkdownRenderer = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    loadMarkdownRenderer.mockImplementation(() => ({
      createMarkdownFromOpenApi: createMarkdownFromOpenApiMock,
    }));
    vi.doMock("@scalar/openapi-to-markdown", loadMarkdownRenderer);

    getOpenAPI31DocumentMock.mockReturnValue({
      openapi: "3.1.0",
      info: {
        title: "Sokosumi API",
        version: "1.0.0",
      },
    });
    serveMock.mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.doUnmock("@scalar/openapi-to-markdown");
  });

  it("logs the payment runtime once during startup before requests", async () => {
    const logged = Symbol.for("sokosumi.core.masumi-payment-runtime-logged");
    const scope = globalThis as { [logged]?: true };
    const loggedBefore = scope[logged];
    delete scope[logged];

    try {
      const fetchHandler = await loadFetchHandler();
      const runtimeEvents = () =>
        coreLogEvents().filter(
          (event) => event.operation === "masumi_payment_runtime",
        );
      expect(runtimeEvents()).toHaveLength(1);

      for (let request = 0; request < 2; request++) {
        const response = await fetchHandler(
          new Request("http://localhost/robots.txt"),
        );
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("User-Agent: *\nDisallow: /\n");
      }
      expect(runtimeEvents()).toHaveLength(1);
    } finally {
      if (loggedBefore) scope[logged] = loggedBefore;
      else delete scope[logged];
    }
  });

  it("serves robots.txt that disallows all crawlers", async () => {
    const fetchHandler = await loadFetchHandler();

    const response = await fetchHandler(
      new Request("http://localhost/robots.txt"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/text\/plain/);
    expect(await response.text()).toBe("User-Agent: *\nDisallow: /\n");
  });

  it("still serves robots.txt during maintenance", async () => {
    getEnvMock.mockReturnValue({
      NODE_ENV: "development",
      PORT: 8787,
      MAINTENANCE_MODE: true,
    });

    const fetchHandler = await loadFetchHandler();

    const robotsResponse = await fetchHandler(
      new Request("http://localhost/robots.txt"),
    );
    expect(robotsResponse.status).toBe(200);
    expect(await robotsResponse.text()).toBe("User-Agent: *\nDisallow: /\n");

    const otherResponse = await fetchHandler(new Request("http://localhost/"));
    expect(otherResponse.status).toBe(503);
  });

  it("tags an unmatched route as route_not_found", async () => {
    const fetchHandler = await loadFetchHandler();

    const response = await fetchHandler(
      new Request("http://localhost/v1/users/u1/preferred-organization"),
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ kind: "route_not_found" });
  });

  it("serves sync only through the cron function or the local launcher", async () => {
    const request = () => new Request("http://localhost/sync/jobs");
    expect((await api.fetch(request())).status).toBe(404);

    expect((await fetchSync(request())).status).toBe(401);

    const local = await loadFetchHandler();
    expect((await local(request())).status).toBe(401);
  });

  it("routes every scheduled path to the dedicated 300-second Vercel function", () => {
    const [route] = vercelConfig.routes;
    expect(route.dest).toBe("/api/sync");
    const pattern = new RegExp(route.src);
    for (const { path } of vercelConfig.crons) {
      expect(path.match(pattern)?.[1]).toBe(path.slice(1));
    }
    expect("/v1/agents".match(pattern)).toBeNull();
    expect(vercelConfig.functions["index.js"].maxDuration).toBe(300);
    expect(vercelConfig.functions["api/sync.mjs"].maxDuration).toBe(800);
    expect(vercelConfig.regions).toEqual(["fra1"]);
  });

  // `public/` is served by Vercel's CDN before Core runs, so the host split
  // lives in vercel.json. Claude's directory shows this icon next to CMO.xyz.
  it("serves CMO.xyz's favicon, not Sokosumi's, on mcp.cmo.xyz", () => {
    const route = vercelConfig.routes.find((r) =>
      "/favicon.ico".match(new RegExp(r.src)),
    );
    expect(route).toMatchObject({
      has: [{ type: "host", value: "mcp.cmo.xyz" }],
      dest: "/cmo/favicon.ico",
    });
    const publicFile = (path: string) =>
      readFileSync(new URL(`../public${path}`, import.meta.url));
    const cmoIcon = publicFile("/cmo/favicon.ico");
    expect(cmoIcon).toEqual(
      readFileSync(
        new URL("../../cmo-website/public/assets/favicon.ico", import.meta.url),
      ),
    );
    expect(cmoIcon).not.toEqual(publicFile("/favicon.ico"));
  });

  it("turns an outdated Apple build away from /v1 but not from /auth", async () => {
    getEnvMock.mockReturnValue({
      NODE_ENV: "development",
      PORT: 8787,
      MACOS_MINIMUM_BUILD: 8000,
    });
    const headers = { "X-Sokosumi-Client": "macos/7999" };

    const fetchHandler = await loadFetchHandler();

    const v1Response = await fetchHandler(
      new Request("http://localhost/v1/openapi.json", { headers }),
    );
    expect(v1Response.status).toBe(426);

    // A removed operation still answers 426, not route_not_found, so an
    // outdated build sees one kind for both.
    const removedResponse = await fetchHandler(
      new Request("http://localhost/v1/users/u1/preferred-organization", {
        headers,
      }),
    );
    expect(removedResponse.status).toBe(426);

    const authResponse = await fetchHandler(
      new Request("http://localhost/auth/open-api/generate-schema", {
        headers,
      }),
    );
    expect(authResponse.status).toBe(200);
  });

  it("does not generate llms markdown during startup and still serves docs routes", async () => {
    createMarkdownFromOpenApiMock.mockResolvedValue("# llms");

    const fetchHandler = await loadFetchHandler();

    expect(getEnvMock).toHaveBeenCalledBefore(initSentryMock);
    expect(initSentryMock).toHaveBeenCalledBefore(serveMock);
    expect(initSentryMock).toHaveBeenCalledTimes(1);
    expect(createMarkdownFromOpenApiMock).not.toHaveBeenCalled();

    const docsResponse = await fetchHandler(new Request("http://localhost/"));
    expect(docsResponse.status).toBe(200);
    expect(await docsResponse.text()).toBe("docs");

    const openApiResponse = await fetchHandler(
      new Request("http://localhost/v1/openapi.json"),
    );
    expect(openApiResponse.status).toBe(200);
    expect(await openApiResponse.json()).toEqual({ openapi: "3.1.0" });
    expect(loadMarkdownRenderer).not.toHaveBeenCalled();
  });

  it("generates llms markdown on first request and reuses it afterwards", async () => {
    createMarkdownFromOpenApiMock.mockResolvedValue("# llms");

    const fetchHandler = await loadFetchHandler();

    const firstResponse = await fetchHandler(
      new Request("http://localhost/llms.txt"),
    );
    expect(firstResponse.status).toBe(200);
    expect(await firstResponse.text()).toBe("# llms");
    expect(createMarkdownFromOpenApiMock).toHaveBeenCalledTimes(1);

    const secondResponse = await fetchHandler(
      new Request("http://localhost/llms.txt"),
    );
    expect(secondResponse.status).toBe(200);
    expect(await secondResponse.text()).toBe("# llms");
    expect(createMarkdownFromOpenApiMock).toHaveBeenCalledTimes(1);
  });

  it("reuses cached llms markdown even when it is an empty string", async () => {
    createMarkdownFromOpenApiMock.mockResolvedValue("");

    const fetchHandler = await loadFetchHandler();

    const firstResponse = await fetchHandler(
      new Request("http://localhost/llms.txt"),
    );
    expect(firstResponse.status).toBe(200);
    expect(await firstResponse.text()).toBe("");
    expect(createMarkdownFromOpenApiMock).toHaveBeenCalledTimes(1);

    const secondResponse = await fetchHandler(
      new Request("http://localhost/llms.txt"),
    );
    expect(secondResponse.status).toBe(200);
    expect(await secondResponse.text()).toBe("");
    expect(createMarkdownFromOpenApiMock).toHaveBeenCalledTimes(1);
  });

  it("returns 500 when llms generation fails and retries on the next request", async () => {
    // The failed request's event carries the error, without its text.
    const errors = expectCoreLogWhys(
      "error",
      "A request failed with an unexpected error",
      ["The route threw an error it did not handle"],
    );
    createMarkdownFromOpenApiMock
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce("# llms");

    const fetchHandler = await loadFetchHandler();

    const failedResponse = await fetchHandler(
      new Request("http://localhost/llms.txt"),
    );
    expect(failedResponse.status).toBe(500);
    expect(createMarkdownFromOpenApiMock).toHaveBeenCalledTimes(1);
    expect(errors[0]?.event).toMatchObject({ failure: { errorName: "Error" } });

    const recoveredResponse = await fetchHandler(
      new Request("http://localhost/llms.txt"),
    );
    expect(recoveredResponse.status).toBe(200);
    expect(await recoveredResponse.text()).toBe("# llms");
    expect(createMarkdownFromOpenApiMock).toHaveBeenCalledTimes(2);
  });

  it("isolates mcp.cmo.xyz host routing to CMO MCP, callbacks, and allowed well-known metadata", async () => {
    const fetchHandler = await loadFetchHandler();
    const headers = { Host: "mcp.cmo.xyz" };

    const rootResponse = await fetchHandler(
      new Request("https://mcp.cmo.xyz/", { headers }),
    );
    expect(rootResponse.status).toBe(200);
    expect(await rootResponse.json()).toEqual({ surface: "cmo-mcp" });

    const callbackResponse = await fetchHandler(
      new Request("https://mcp.cmo.xyz/callbacks/polar-done", { headers }),
    );
    expect(callbackResponse.status).toBe(200);
    expect(await callbackResponse.text()).toBe("polar-done");

    const metadataResponse = await fetchHandler(
      new Request(
        "https://mcp.cmo.xyz/.well-known/oauth-authorization-server/auth",
        { headers },
      ),
    );
    expect(metadataResponse.status).toBe(200);
    expect(await metadataResponse.json()).toEqual({
      issuer: "http://localhost:8787/auth",
    });

    const registerResponse = await fetchHandler(
      new Request("https://mcp.cmo.xyz/auth/oauth2/register", {
        method: "POST",
        headers,
      }),
    );
    expect(registerResponse.status).toBe(201);

    const tokenResponse = await fetchHandler(
      new Request("https://mcp.cmo.xyz/auth/oauth2/token", {
        method: "POST",
        headers,
      }),
    );
    expect(tokenResponse.status).toBe(200);

    const blockedAuthSchema = await fetchHandler(
      new Request("https://mcp.cmo.xyz/auth/open-api/generate-schema", {
        headers,
      }),
    );
    expect(blockedAuthSchema.status).toBe(404);

    const blockedV1Response = await fetchHandler(
      new Request("https://mcp.cmo.xyz/v1/openapi.json", { headers }),
    );
    expect(blockedV1Response.status).toBe(404);
    expect(await blockedV1Response.json()).toMatchObject({
      kind: "route_not_found",
    });
  });
});
