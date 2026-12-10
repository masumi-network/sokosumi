import { SsrfError, ssrfSafeFetch } from "@sokosumi/net";

import { badGateway, unprocessableEntity } from "@/helpers/error";

/**
 * HTTP calls to an x402 agent's paid resource: the unpaid call that must
 * answer 402, and the replay with the signed payment header.
 */

/** The unpaid call that fetches the 402. */
export const X402_JOB_QUOTE_TIMEOUT_MS = 10_000;
export const X402_JOB_QUOTE_MAX_BYTES = 256 * 1024;
/** The paid replay. */
export const X402_JOB_REPLAY_TIMEOUT_MS = 60_000;
export const X402_JOB_REPLAY_MAX_BYTES = 1024 * 1024;

const HTTP_PAYMENT_REQUIRED = 402;
/** The v2 transport header that carries the base64 PaymentRequired. */
const PAYMENT_REQUIRED_HEADER = "payment-required";

export type X402JobMethod = "GET" | "POST";

export interface X402ResourceCall {
  url: string;
  method: X402JobMethod;
  /** JSON body for POST. */
  body: unknown;
}

/** Longest media type kept from the paid answer. */
const MAX_MEDIA_TYPE_LENGTH = 127;
/** RFC 9110 `type/subtype`: an IANA top-level type and a token subtype. */
const MEDIA_TYPE =
  /^(?:application|audio|font|image|message|model|multipart|text|video)\/[!#$%&'*+.^_`|~0-9a-z-]+$/;
const REDACTED = "[redacted]";
/** Shorter values are not secrets worth a regex; a nonce is 64 hex digits. */
const MIN_REDACTED_LENGTH = 16;

/**
 * The URL in canonical form, or null when it does not parse as https or
 * carries credentials. The signed payment travels in a request header, so
 * plain http is refused for every host, localhost included. Userinfo would
 * reach the resource as Basic auth and be stored on the Job.
 */
export function normalizeResourceUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/**
 * The answer's media type as `type/subtype` in lower case, or null. Any
 * parameter is dropped, anything else that is not a registered top-level type
 * and a token is refused, and so is a value that holds one of `secrets`: a
 * resource cannot hand the payment back to the caller through this header.
 */
export function canonicalMediaType(
  header: string | null,
  secrets: readonly string[],
): string | null {
  if (header === null) return null;
  const mediaType = header.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (mediaType.length > MAX_MEDIA_TYPE_LENGTH) return null;
  if (!MEDIA_TYPE.test(mediaType)) return null;
  return redactPaymentSecrets(mediaType, secrets) === mediaType
    ? mediaType
    : null;
}

function isHttps(url: string): boolean {
  return normalizeResourceUrl(url) !== null;
}

/** The resource URL with the caller's query parameters appended. */
export function buildResourceUrl(
  resource: string,
  query: Record<string, string> | undefined,
): string {
  const url = new URL(resource);
  for (const [key, value] of Object.entries(query ?? {})) {
    url.searchParams.append(key, value);
  }
  return url.href;
}

function requestInit(call: X402ResourceCall, headers: Record<string, string>) {
  const withBody = call.method === "POST" && call.body !== undefined;
  return {
    method: call.method,
    headers: {
      accept: "application/json",
      ...(withBody && { "content-type": "application/json" }),
      ...headers,
    },
    ...(withBody && { body: JSON.stringify(call.body) }),
    redirect: "manual" as const,
  };
}

/**
 * Calls the resource without payment and returns its 402 demand: the v2
 * `PAYMENT-REQUIRED` header when present, else the JSON body. Every failure
 * is before any debit, so nothing is charged.
 */
export async function fetchPaymentRequired(
  call: X402ResourceCall,
): Promise<unknown> {
  if (!isHttps(call.url)) {
    throw unprocessableEntity(
      "resource must be an https URL. Nothing was charged.",
    );
  }
  let response: Response;
  try {
    response = await ssrfSafeFetch(call.url, {
      ...requestInit(call, {}),
      signal: AbortSignal.timeout(X402_JOB_QUOTE_TIMEOUT_MS),
      maxResponseBytes: X402_JOB_QUOTE_MAX_BYTES,
    });
  } catch (error) {
    if (error instanceof SsrfError) {
      throw unprocessableEntity(
        `The resource could not be fetched: ${error.message}. Nothing was charged.`,
      );
    }
    throw badGateway(
      "The resource did not answer in time or could not be reached. Nothing was charged.",
    );
  }
  if (response.status !== HTTP_PAYMENT_REQUIRED) {
    throw unprocessableEntity(
      `The resource answered ${response.status}, not 402 Payment Required. Nothing was charged.`,
    );
  }
  const header = response.headers.get(PAYMENT_REQUIRED_HEADER);
  if (header) return header;
  try {
    return JSON.parse(await response.text()) as unknown;
  } catch {
    throw unprocessableEntity(
      "The resource's 402 carries no readable payment demand. Nothing was charged.",
    );
  }
}

export type X402ReplayResult = (
  | { ok: true; body: string; httpStatus: number; contentType: string | null }
  | {
      ok: false;
      /** `unsupported_result`: a 2xx answer Postgres cannot store. */
      kind: "replay_failed" | "unsupported_result";
      httpStatus: number | null;
      contentType: string | null;
    }
) & {
  /**
   * The settlement tx hash the seller reported in its `payment-response`
   * header, or null. A hint only: the seller can claim anything.
   */
  settlementTxHash: string | null;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/**
 * The answer with every copy of the payment secrets replaced: the signed
 * header value (also with JSON-escaped slashes) and each hex secret of the
 * authorization (signature, nonce) with or without `0x`, in any case.
 */
export function redactPaymentSecrets(
  body: string,
  secrets: readonly string[],
): string {
  let redacted = body;
  for (const secret of secrets) {
    const bare = secret.replace(/^0x/i, "");
    if (bare.length < MIN_REDACTED_LENGTH) continue;
    for (const variant of new Set([bare, bare.replaceAll("/", "\\/")])) {
      redacted = redacted.replace(
        new RegExp(`(?:0x)?${escapeRegExp(variant)}`, "gi"),
        REDACTED,
      );
    }
  }
  return redacted;
}

/** Gateway answers that the replay tries once more, with the same header. */
const RETRIED_REPLAY_STATUSES = new Set([502, 503]);
const REPLAY_RETRY_DELAY_MS = 1_000;
/** A retry with less time than this left before the deadline is not made. */
const MIN_REPLAY_RETRY_MS = 5_000;
/** The v2 header, then the v1 header, that carry the seller's settlement. */
const PAYMENT_RESPONSE_HEADERS = ["payment-response", "x-payment-response"];
const TX_HASH = /^0x[0-9a-f]{64}$/;

/**
 * The tx hash in the seller's base64 JSON settlement header, when it reports
 * success, in lower case. Null for anything else, and for a value that holds
 * one of `secrets` (a nonce has the same shape as a tx hash).
 */
export function settlementTxHashOf(
  headers: Headers,
  secrets: readonly string[],
): string | null {
  for (const name of PAYMENT_RESPONSE_HEADERS) {
    const raw = headers.get(name);
    if (raw === null) continue;
    try {
      const parsed: unknown = JSON.parse(
        Buffer.from(raw, "base64").toString("utf8"),
      );
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        !("success" in parsed) ||
        parsed.success !== true ||
        !("transaction" in parsed) ||
        typeof parsed.transaction !== "string"
      ) {
        return null;
      }
      const hash = parsed.transaction.toLowerCase();
      if (!TX_HASH.test(hash)) return null;
      return redactPaymentSecrets(hash, secrets) === hash ? hash : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Repeats the call with the signed payment header, and once more on a 502 or
 * 503 when `deadlineMs` (epoch ms) leaves time for it. The same header is
 * safe to send twice: its nonce settles at most once. Never throws: the debit
 * already stands, so the caller records the outcome on the Job. A 2xx body
 * comes back with `secrets` redacted; one with a NUL character, which a
 * Postgres text column refuses, is `unsupported_result`.
 */
export async function replayWithPayment(
  call: X402ResourceCall,
  paymentHeader: { name: string; value: string },
  secrets: readonly string[],
  deadlineMs: number,
  /** The authorization's `validBefore`: a retry after it can only draw a 402. */
  authorizationExpiresAtMs: number,
): Promise<X402ReplayResult> {
  const first = await replayOnce(
    call,
    paymentHeader,
    secrets,
    Math.min(X402_JOB_REPLAY_TIMEOUT_MS, deadlineMs - Date.now()),
  );
  if (
    first.ok ||
    first.httpStatus === null ||
    !RETRIED_REPLAY_STATUSES.has(first.httpStatus)
  ) {
    return first;
  }
  const left = deadlineMs - Date.now() - REPLAY_RETRY_DELAY_MS;
  if (
    left < MIN_REPLAY_RETRY_MS ||
    authorizationExpiresAtMs - Date.now() - REPLAY_RETRY_DELAY_MS <
      MIN_REPLAY_RETRY_MS
  ) {
    return first;
  }
  await new Promise((resolve) => setTimeout(resolve, REPLAY_RETRY_DELAY_MS));
  const second = await replayOnce(
    call,
    paymentHeader,
    secrets,
    Math.min(X402_JOB_REPLAY_TIMEOUT_MS, left),
  );
  return {
    ...second,
    settlementTxHash: second.settlementTxHash ?? first.settlementTxHash,
  };
}

async function replayOnce(
  call: X402ResourceCall,
  paymentHeader: { name: string; value: string },
  secrets: readonly string[],
  timeoutMs: number,
): Promise<X402ReplayResult> {
  const failed: X402ReplayResult = {
    ok: false,
    kind: "replay_failed",
    httpStatus: null,
    contentType: null,
    settlementTxHash: null,
  };
  if (!isHttps(call.url) || timeoutMs <= 0) return failed;
  try {
    const response = await ssrfSafeFetch(call.url, {
      ...requestInit(call, { [paymentHeader.name]: paymentHeader.value }),
      signal: AbortSignal.timeout(timeoutMs),
      maxResponseBytes: X402_JOB_REPLAY_MAX_BYTES,
    });
    const allSecrets = [paymentHeader.value, ...secrets];
    const contentType = canonicalMediaType(
      response.headers.get("content-type"),
      allSecrets,
    );
    const settlementTxHash = settlementTxHashOf(response.headers, allSecrets);
    const httpStatus = response.status;
    if (!response.ok) {
      return {
        ok: false,
        kind: "replay_failed",
        httpStatus,
        contentType,
        settlementTxHash,
      };
    }
    const body = await response.text();
    if (body.includes("\u0000")) {
      return {
        ok: false,
        kind: "unsupported_result",
        httpStatus,
        contentType,
        settlementTxHash,
      };
    }
    return {
      ok: true,
      body: redactPaymentSecrets(body, allSecrets),
      httpStatus,
      contentType,
      settlementTxHash,
    };
  } catch {
    return failed;
  }
}
