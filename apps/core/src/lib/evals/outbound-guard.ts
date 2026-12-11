import { appendFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import {
  BlobAccessError,
  BlobError,
  LOCAL_BLOB_HOST,
  readLocalBlob,
  writeLocalBlob,
} from "./local-blob";

/**
 * Local eval runs talk to the plan, real Jev and the local machine, and to
 * nothing else: every other outbound request is a benchmark lane reaching a
 * real service (a send, a paid read, a provider's account). `record` logs
 * each such request; `enforce` also refuses it before it leaves the process.
 * Never on Vercel.
 */
export type OutboundGuardMode = "record" | "enforce";

/** The model hosts a local eval run may reach: the ChatGPT plan and the
 * Gateway (whose own guard lets only real Jev through on plan runs). */
const MODEL_HOSTS: ReadonlySet<string> = new Set([
  "api.openai.com",
  "auth.openai.com",
  "ai-gateway.vercel.sh",
]);
/** This machine, always allowed. */
const LOCAL_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
]);
/** Off for a run that must make no model call at all (B2's world check). */
let modelHostsAllowed = true;

export class EvalOutboundCallError extends Error {
  constructor(host: string) {
    super(
      `A benchmark lane tried to reach ${host}; nothing was sent. Mock it in the eval world.`,
    );
    this.name = "EvalOutboundCallError";
  }
}

let installed: OutboundGuardMode | null = null;
const attempts: { host: string; via: string }[] = [];

/** Every request the guard refused (enforce) or would have (record). */
export function outboundAttempts(): readonly { host: string; via: string }[] {
  return attempts;
}

/**
 * No real storage either: eval lanes keep files in the on-disk Blob
 * stand-in (EVAL_LOCAL_BLOB_DIR, `local-blob.ts`), so every Vercel Blob host
 * is refused like any other third party (coordinator, 2026-11-27).
 */
export function outboundAllowed(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "");
  if (LOCAL_HOSTS.has(bare)) return true;
  if (MODEL_HOSTS.has(bare)) return modelHostsAllowed;
  return false;
}

function note(logFile: string | undefined, host: string, via: string): void {
  attempts.push({ host, via });
  if (!logFile) return;
  appendFileSync(
    logFile,
    `${JSON.stringify({ at: new Date().toISOString(), host, via })}\n`,
  );
}

/**
 * A request to the on-disk Blob stand-in, answered from disk: a signed PUT
 * (Core's upload grant) stores the bytes with their content type, a read
 * returns them, a missing object is 404.
 */
async function localBlobRequest(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): Promise<Response> {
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
      // Refused as Blob refuses it: no grant is 403, a broken limit 400.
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

/**
 * A loopback server answering stand-in Blob URLs for clients that use node's
 * http/https instead of fetch (a media download before a post). Started with
 * the guard; requests to the stand-in host are sent to it, never out.
 */
let localBlobPort: number | null = null;
function startLocalBlobServer(): void {
  const server = http.createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const response = await localBlobRequest(
      `https://${LOCAL_BLOB_HOST}${incoming.url ?? "/"}`,
      {
        method: incoming.method,
        headers: incoming.headers as Record<string, string>,
        ...(body && incoming.method !== "GET" && incoming.method !== "HEAD"
          ? { body }
          : {}),
      },
    ).catch(() => new Response("Local Blob error", { status: 500 }));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address === "object") localBlobPort = address.port;
  });
  server.unref();
}

/** The same request, pointed at the loopback stand-in server. */
function toLocalBlobServer(args: unknown[]): unknown[] {
  if (localBlobPort === null) throw new EvalOutboundCallError(LOCAL_BLOB_HOST);
  const [first, second, third] = args;
  const fromUrl = typeof first === "string" || first instanceof URL;
  const url = fromUrl ? new URL(first) : null;
  const options = (fromUrl ? second : first) as
    | (http.RequestOptions & { path?: string })
    | ((...rest: unknown[]) => void)
    | undefined;
  const extra = typeof options === "object" ? options : {};
  const callback = [first, second, third].find(
    (arg) => typeof arg === "function",
  );
  const local: http.RequestOptions = {
    ...extra,
    protocol: "http:",
    hostname: "127.0.0.1",
    host: "127.0.0.1",
    port: localBlobPort,
    path: url ? `${url.pathname}${url.search}` : (extra.path ?? "/"),
    agent: undefined,
  };
  return callback ? [local, callback] : [local];
}

/** Installs the guard once for this process; returns the mode in force. */
export function installEvalOutboundGuard(
  mode: OutboundGuardMode,
  logFile?: string,
  options: {
    /** false: the plan and Gateway hosts count as attempts too (no-model runs). */
    modelHosts?: boolean;
  } = {},
): OutboundGuardMode {
  if (process.env.VERCEL)
    throw new Error("The eval outbound guard is local only");
  if (installed) return installed;
  installed = mode;
  modelHostsAllowed = options.modelHosts ?? true;

  const send = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(
      typeof input === "string" || input instanceof URL ? input : input.url,
    );
    // A file URL of the on-disk Blob stand-in (a fetch of an upload's
    // fileUrl) is answered from disk, never from the network.
    if (url.hostname === LOCAL_BLOB_HOST) return localBlobRequest(input, init);
    if (!outboundAllowed(url.hostname)) {
      note(logFile, url.hostname, "fetch");
      if (mode === "enforce")
        return Promise.reject(new EvalOutboundCallError(url.hostname));
    }
    return send(input, init);
  };

  startLocalBlobServer();
  type Send = (...args: unknown[]) => http.ClientRequest;
  // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
  const httpRequest = http.request as unknown as Send;
  for (const [name, module] of [
    ["http", http],
    ["https", https],
  ] as const) {
    // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
    const request = module.request as unknown as Send;
    const wrapped: Send = (...args) => {
      const first = args[0] as
        | string
        | URL
        | { hostname?: string | null; host?: string | null }
        | undefined;
      const host =
        typeof first === "string" || first instanceof URL
          ? new URL(first).hostname
          : (first?.hostname ?? first?.host ?? "localhost");
      const bare = String(host).split(":")[0] ?? "";
      if (bare === LOCAL_BLOB_HOST)
        return httpRequest(...toLocalBlobServer(args));
      if (!outboundAllowed(bare)) {
        note(logFile, bare, name);
        if (mode === "enforce") throw new EvalOutboundCallError(bare);
      }
      return request(...args);
    };
    // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
    module.request = wrapped as unknown as typeof module.request;
    // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
    module.get = ((...args: unknown[]) => {
      const req = wrapped(...args);
      req.end();
      return req;
    }) as unknown as typeof module.get;
  }
  return mode;
}
