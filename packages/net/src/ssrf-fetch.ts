import http, { type ClientRequest, type IncomingMessage } from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { useAgent } from "request-filtering-agent";

/**
 * Maximum number of HTTP redirects {@link ssrfSafeFetch} will follow before
 * giving up. Redirects are only followed for safe (GET/HEAD) methods, and each
 * hop is re-validated and re-filtered.
 */
export const MAX_SSRF_FETCH_REDIRECTS = 5;

/**
 * Raised when a URL is rejected by the SSRF guard (malformed or non-http(s)).
 * Address-level rejections (private/loopback/link-local hosts) are raised by
 * the request-filtering agent at connect time.
 */
export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfError";
  }
}

/**
 * A reply came back that `Response` cannot represent, so the server received
 * the request and may have acted on it.
 */
export class SsrfMalformedReplyError extends SsrfError {}

const unsentErrors = new WeakSet<object>();

/**
 * Whether {@link ssrfSafeFetch} failed before any hop's connection was up (a
 * DNS failure, a refused or blocked address), so no byte of the request left.
 */
export function isSsrfRequestUnsent(error: unknown): boolean {
  return typeof error === "object" && error !== null && unsentErrors.has(error);
}

/** Minimal subset of `fetch`'s init honored by {@link ssrfSafeFetch}. */
export interface SsrfSafeFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array<ArrayBuffer>;
  signal?: AbortSignal;
  /**
   * Redirect handling for GET/HEAD requests (default `"follow"`). Pass
   * `"manual"` for credentialed requests so 3xx responses return as-is instead
   * of forwarding credentials or replaying single-use tokens.
   */
  redirect?: "follow" | "manual";
  /** Called before buffering each response chunk, including redirect/error bodies.
   * Throw to abort the response, for example when a shared byte budget expires. */
  onResponseBytes?: (bytes: number) => void;
  /** The final guarded URL, for callers that resolve relative links. */
  onFinalUrl?: (url: string) => void;
  /**
   * Reject with {@link SsrfError} if `Content-Length` exceeds this or if the
   * streamed body grows past it (closes chunked oversize DoS). Required so a
   * caller cannot buffer a remote body without bound by omission.
   */
  maxResponseBytes: number;
}

/**
 * Validates that `rawUrl` is a well-formed http(s) URL and returns the parsed
 * {@link URL}. This is a cheap, DNS-free pre-check; the authoritative SSRF
 * protection is the per-connection address filtering applied in
 * {@link ssrfSafeFetch}.
 *
 * @throws {SsrfError} when the URL is malformed or not http(s).
 */
export function assertPublicHttpUrl(rawUrl: string | URL): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfError(`Invalid URL: ${String(rawUrl)}`);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfError(`Unsupported URL scheme: ${url.protocol}`);
  }

  return url;
}

function headersFrom(message: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(message.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }
  return headers;
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

/**
 * Throws {@link SsrfMalformedReplyError} for a reply `Response` cannot
 * represent. The parser accepts any three digits, so callers must catch: a
 * throw in a stream listener ends the process.
 */
function responseFrom(
  message: IncomingMessage,
  body: Buffer<ArrayBuffer> | ReadableStream<Uint8Array> | null,
): Response {
  const status = message.statusCode ?? 502;
  if (status < 200 || status > 599) {
    throw new SsrfMalformedReplyError(`Unsupported response status: ${status}`);
  }
  try {
    return new Response(NULL_BODY_STATUSES.has(status) ? null : body, {
      status,
      statusText: message.statusMessage ?? "",
      headers: headersFrom(message),
    });
  } catch (error) {
    throw new SsrfMalformedReplyError(
      `Unsupported response: ${error instanceof Error ? error.message : error}`,
    );
  }
}

/**
 * Sent when the caller passes no `User-Agent`. `node:http` sends none (unlike
 * global `fetch`, which sends `node`), and some vendors reject requests that
 * have no User-Agent.
 */
const DEFAULT_USER_AGENT = "sokosumi-core";

function buildRequestHeaders(init: SsrfSafeFetchInit): Record<string, string> {
  const headers = { ...init.headers };
  if (!Object.keys(headers).some((key) => key.toLowerCase() === "user-agent")) {
    headers["User-Agent"] = DEFAULT_USER_AGENT;
  }
  if (
    init.body !== undefined &&
    !Object.keys(headers).some((key) => key.toLowerCase() === "content-length")
  ) {
    headers["Content-Length"] = String(Buffer.byteLength(init.body));
  }
  return headers;
}

function rejectProtocolSwitches(
  request: ClientRequest,
  reject: (error: Error) => void,
): void {
  request.on("upgrade", (_message, socket) => {
    socket.destroy();
    reject(new SsrfError("Response upgrades are not supported"));
  });
  request.on("connect", (_message, socket) => {
    socket.destroy();
    reject(new SsrfError("Response tunnels are not supported"));
  });
}

/**
 * Performs a single request whose connection is filtered by
 * `request-filtering-agent`: the agent resolves the host and aborts the
 * connection if it targets a private, loopback, or link-local address. Because
 * the check happens at connect time on the resolved address, the validated
 * address is the connected address — closing the DNS-rebinding window.
 */
function guardedRequest(url: URL, init: SsrfSafeFetchInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;
    const maxBytes = init.maxResponseBytes;
    const request = transport.request(
      url,
      {
        method: init.method ?? "GET",
        headers: buildRequestHeaders(init),
        agent: useAgent(url.href),
        signal: init.signal,
      },
      (message) => {
        const declaredLength = message.headers["content-length"];
        if (declaredLength !== undefined) {
          const length = Number(declaredLength);
          if (Number.isFinite(length) && length > maxBytes) {
            message.destroy();
            reject(
              new SsrfError(
                `Response Content-Length ${length} exceeds maxResponseBytes (${maxBytes})`,
              ),
            );
            return;
          }
        }

        const chunks: Buffer[] = [];
        let received = 0;
        let rejectedForSize = false;

        message.on("data", (chunk: Buffer) => {
          if (rejectedForSize) {
            return;
          }
          try {
            init.onResponseBytes?.(chunk.byteLength);
          } catch (error) {
            rejectedForSize = true;
            message.destroy();
            reject(error);
            return;
          }
          received += chunk.byteLength;
          if (received > maxBytes) {
            rejectedForSize = true;
            message.destroy();
            reject(
              new SsrfError(
                `Response body exceeds maxResponseBytes (${maxBytes})`,
              ),
            );
            return;
          }
          chunks.push(chunk);
        });
        message.on("end", () => {
          if (rejectedForSize) {
            return;
          }
          try {
            resolve(responseFrom(message, Buffer.concat(chunks)));
          } catch (error) {
            reject(error);
          }
        });
        message.on("error", (error) => {
          if (!rejectedForSize) {
            reject(error);
          }
        });
      },
    );

    rejectProtocolSwitches(request, reject);
    // The request is written once the socket is up: after TLS for https.
    let connected = false;
    request.on("socket", (socket) => {
      if (!socket.connecting) connected = true;
      else
        socket.once(
          url.protocol === "https:" ? "secureConnect" : "connect",
          () => {
            connected = true;
          },
        );
    });
    request.on("error", (error) => {
      if (!connected) unsentErrors.add(error);
      reject(error);
    });
    if (init.body !== undefined) {
      request.write(init.body);
    }
    request.end();
  });
}

/**
 * A `fetch`-like helper hardened against SSRF. The URL scheme is validated for
 * every hop, and the underlying connection is filtered against
 * private/loopback/link-local addresses by `request-filtering-agent` — at
 * connect time, so it also defeats DNS-rebinding and redirect-to-internal.
 *
 * Returns a standard {@link Response} (so callers use `.ok`/`.status`/
 * `.json()`/`.headers` as with `fetch`). Only GET/HEAD redirects are followed
 * (up to {@link MAX_SSRF_FETCH_REDIRECTS}); for other methods the 3xx response
 * is returned as-is.
 *
 * @throws {SsrfError} when a hop fails URL validation or the redirect limit is
 *   hit. Address-blocked connections reject with the agent's own error.
 */
export async function ssrfSafeFetch(
  rawUrl: string | URL,
  init: SsrfSafeFetchInit,
): Promise<Response> {
  const maxResponseBytes = init?.maxResponseBytes;
  if (!Number.isFinite(maxResponseBytes) || maxResponseBytes <= 0) {
    throw new SsrfError("maxResponseBytes must be a positive finite number");
  }

  const method = (init.method ?? "GET").toUpperCase();
  const followRedirects =
    init.redirect !== "manual" && (method === "GET" || method === "HEAD");

  let currentUrl: string | URL = rawUrl;

  for (let hop = 0; hop <= MAX_SSRF_FETCH_REDIRECTS; hop += 1) {
    const url = assertPublicHttpUrl(currentUrl);

    const response = await guardedRequest(url, init).catch((error: unknown) => {
      // An earlier hop went out, so the whole fetch did.
      if (hop > 0 && typeof error === "object" && error !== null)
        unsentErrors.delete(error);
      throw error;
    });

    const location = response.headers.get("location");
    const isRedirect =
      followRedirects &&
      response.status >= 300 &&
      response.status < 400 &&
      location !== null;

    if (!isRedirect) {
      init.onFinalUrl?.(url.href);
      return response;
    }

    // Resolve relative redirects against the current URL.
    currentUrl = new URL(location, url).toString();
  }

  throw new SsrfError(
    `Exceeded maximum of ${MAX_SSRF_FETCH_REDIRECTS} redirects`,
  );
}

/**
 * Return a live response through the same connection-time address filter.
 * Redirects are returned without following them. Request identity encoding
 * so native HTTP response bytes can pass through without decompression.
 * Cancellation and abort close the upstream response.
 */
export async function ssrfSafeStreamFetch(
  rawUrl: string | URL,
  init: SsrfSafeFetchInit,
): Promise<Response> {
  const maxBytes = init?.maxResponseBytes;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new SsrfError("maxResponseBytes must be a positive finite number");
  }
  const url = assertPublicHttpUrl(rawUrl);
  const headers = buildRequestHeaders(init);
  if (
    !Object.keys(headers).some((key) => key.toLowerCase() === "accept-encoding")
  ) {
    headers["Accept-Encoding"] = "identity";
  }

  return new Promise((resolve, reject) => {
    let responseMessage: IncomingMessage | undefined;
    const transport = url.protocol === "https:" ? https : http;
    const request = transport.request(
      url,
      {
        method: init.method ?? "GET",
        headers,
        agent: useAgent(url.href),
        signal: init.signal,
      },
      (message) => {
        responseMessage = message;
        const encoding = message.headers["content-encoding"]
          ?.trim()
          .toLowerCase();
        if (encoding && encoding !== "identity") {
          message.destroy();
          reject(new SsrfError("Response must use identity Content-Encoding"));
          return;
        }
        const declaredLength = Number(message.headers["content-length"]);
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          message.destroy();
          reject(
            new SsrfError(
              `Response Content-Length ${declaredLength} exceeds maxResponseBytes (${maxBytes})`,
            ),
          );
          return;
        }

        try {
          let received = 0;
          // Node and DOM declare different types for the same Web stream.
          const source = Readable.toWeb(message, {
            strategy: {
              highWaterMark: message.readableHighWaterMark,
              size: (chunk: Uint8Array) => chunk.byteLength,
            },
          }) as ReadableStream<Uint8Array>;
          const body = source.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
              transform(chunk, controller) {
                init.onResponseBytes?.(chunk.byteLength);
                received += chunk.byteLength;
                if (received > maxBytes) {
                  throw new SsrfError(
                    `Response body exceeds maxResponseBytes (${maxBytes})`,
                  );
                }
                controller.enqueue(chunk);
              },
            }),
          );
          const hasBody =
            init.method?.toUpperCase() !== "HEAD" &&
            !NULL_BODY_STATUSES.has(message.statusCode ?? 502);
          if (!hasBody) void body.cancel().catch(() => {});
          resolve(responseFrom(message, hasBody ? body : null));
        } catch (error) {
          message.destroy();
          reject(error);
        }
      },
    );

    rejectProtocolSwitches(request, reject);
    request.on("error", (error) => {
      responseMessage?.destroy(error);
      reject(error);
    });
    if (init.body !== undefined) request.write(init.body);
    request.end();
  });
}
