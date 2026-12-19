// Preload for Core and Web during disposable Playwright e2e runs (`node --import ...`).
// Points `@vercel/blob` at the evals' on-disk stand-in (`local-blob.ts`) and
// answers `fetch()`, `http.request()` and `https.request()` for its host from
// disk (so both direct fetches and `ssrfSafeFetch` work without a real Blob
// store or token). Local only; never on Vercel.
import http from "node:http";
import https from "node:https";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

if (process.env.VERCEL) {
  throw new Error("The local Blob store is local only");
}

const dir = process.env.EVAL_LOCAL_BLOB_DIR;
if (dir) {
  const evalsDir = new URL("../src/lib/evals/", import.meta.url);
  const localBlobUrl = pathToFileURL(
    new URL("local-blob.ts", evalsDir).pathname,
  ).href;

  register(new URL("local-blob-hooks.mjs", evalsDir), {
    data: {
      stubs: {
        "@vercel/blob": localBlobUrl,
      },
    },
  });

  const {
    BlobAccessError,
    BlobError,
    LOCAL_BLOB_HOST,
    readLocalBlob,
    writeLocalBlob,
  } = await import("../src/lib/evals/local-blob.ts");

  async function localBlobRequest(input, init) {
    const request = new Request(input, init);
    if (request.method === "PUT") {
      try {
        const stored = await writeLocalBlob(
          request.url,
          new Uint8Array(await request.arrayBuffer()),
          request.headers.get("x-content-type") ??
            request.headers.get("content-type"),
        );
        return Response.json(stored);
      } catch (error) {
        if (!(error instanceof BlobError)) throw error;
        return Response.json(
          { error: { message: error.message } },
          { status: error instanceof BlobAccessError ? 403 : 400 },
        );
      }
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return Response.json(
        { error: { message: `Method ${request.method} is not allowed` } },
        { status: 405, headers: { allow: "GET, HEAD, PUT" } },
      );
    }
    const found = await readLocalBlob(request.url);
    if (!found) return new Response("Not found", { status: 404 });
    return new Response(
      request.method === "HEAD" ? null : new Uint8Array(found.bytes),
      {
        headers: {
          "content-type": found.contentType,
          "content-length": String(found.bytes.length),
        },
      },
    );
  }

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const rawUrl =
      typeof input === "string" || input instanceof URL
        ? String(input)
        : input.url;
    const url = new URL(rawUrl);
    if (url.hostname !== LOCAL_BLOB_HOST) {
      return realFetch(input, init);
    }
    return localBlobRequest(input, init);
  };

  // Loopback server for clients that use node's http/https (e.g. ssrfSafeFetch
  // when loading DESIGN.md on /design-md/edit). Only LOCAL_BLOB_HOST is routed here.
  let localBlobPort = null;
  const server = http.createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const response = await localBlobRequest(
      `https://${LOCAL_BLOB_HOST}${incoming.url ?? "/"}`,
      {
        method: incoming.method,
        headers: incoming.headers,
        ...(body && incoming.method !== "GET" && incoming.method !== "HEAD"
          ? { body }
          : {}),
      },
    ).catch(() => new Response("Local Blob error", { status: 500 }));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address && typeof address === "object") localBlobPort = address.port;
      resolve();
    });
  });
  server.unref();

  const realHttpRequest = http.request.bind(http);
  for (const mod of [http, https]) {
    const origRequest = mod.request;
    const wrapped = (...args) => {
      const [first, second, third] = args;
      const fromUrl = typeof first === "string" || first instanceof URL;
      const parsed = fromUrl ? new URL(String(first)) : null;
      const options = fromUrl ? second : first;
      const extra = typeof options === "object" && options ? options : {};
      const host = parsed
        ? parsed.hostname
        : String(extra.hostname ?? extra.host ?? "").split(":")[0];
      if (host !== LOCAL_BLOB_HOST || localBlobPort === null) {
        return origRequest(...args);
      }
      const callback = [first, second, third].find(
        (arg) => typeof arg === "function",
      );
      const local = {
        ...extra,
        protocol: "http:",
        hostname: "127.0.0.1",
        host: "127.0.0.1",
        port: localBlobPort,
        path: parsed
          ? `${parsed.pathname}${parsed.search}`
          : (extra.path ?? "/"),
        agent: undefined,
      };
      return callback
        ? realHttpRequest(local, callback)
        : realHttpRequest(local);
    };
    mod.request = wrapped;
    mod.get = (...args) => {
      const req = wrapped(...args);
      req.end();
      return req;
    };
  }
}
