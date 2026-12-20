import { SOKO_BOT_INTEGRATION_PROVIDERS } from "@sokosumi/soko-bot";

import { ComposioToolError } from "@/clients/social-post-providers/tools";

/**
 * What a log event may keep of an error that can quote a mail, a message or a
 * prompt. Every value is matched against a finite, Core-owned set; nothing is
 * copied from the error, and no read on it can throw: an error's properties
 * may be getters or a proxy, and these checks run inside catch blocks.
 */
export interface SafeErrorFields {
  errorName: string;
  code?: string;
  status?: number;
  operation?: string;
}

/**
 * Error classes whose name says what failed without saying anything a user
 * wrote. Any other name is reported as `Error`.
 */
const KNOWN_ERROR_NAMES: ReadonlySet<string> = new Set([
  "Error",
  "AbortError",
  "AggregateError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TimeoutError",
  "TypeError",
  "ZodError",
  "BlobAccessError",
  "BlobClientTokenExpiredError",
  "BlobContentTypeNotAllowedError",
  "BlobError",
  "BlobFileTooLargeError",
  "BlobNotFoundError",
  "BlobPathnameMismatchError",
  "BlobPreconditionFailedError",
  "BlobRequestAbortedError",
  "BlobStoreNotFoundError",
  "BlobStoreSuspendedError",
  "BlobUnknownError",
  "PrismaClientKnownRequestError",
  "PrismaClientUnknownRequestError",
  "ProjectCloseScheduleError",
  "PrismaClientValidationError",
  // The AI SDK's runtime names, not its class names, for the calls Core makes.
  "AI_APICallError",
  "AI_JSONParseError",
  "AI_NoObjectGeneratedError",
  "AI_NoOutputGeneratedError",
  "AI_RetryError",
  "AI_TypeValidationError",
  "APIError",
  "AiGatewayBudgetError",
  "BrowserBusy",
  "ComposioApiError",
  "ComposioToolError",
  "CreativeHarnessBudgetError",
  "CreativeHarnessRunError",
  "CreativeRenderValidationError",
  "CreativeRendererUnavailable",
  "DecodeBusy",
  "GatewayError",
  "GatewayAccessPolicyDeniedError",
  "GatewayAuthenticationError",
  "GatewayFailedDependencyError",
  "GatewayForbiddenError",
  "GatewayInternalServerError",
  "GatewayInvalidRequestError",
  "GatewayModelNotFoundError",
  "GatewayNotFoundError",
  "GatewayRateLimitError",
  "GatewayResponseError",
  "GatewayTimeoutError",
  "ModelStreamStalledError",
  "ReleaseClaimLostError",
  "SokoBotModelPolicyError",
  "SokoBotRuntimeUnavailableError",
  "SokoBotTaintedActionError",
  "SubmissionClosed",
  "VideoReviewError",
]);

function codeRange(prefix: string, from: number, to: number): string[] {
  return Array.from(
    { length: to - from + 1 },
    (_, i) => `${prefix}${from + i}`,
  );
}

/**
 * Machine codes a log may keep: Prisma's documented engine and query codes
 * (P1000–P1003, P1008–P1017, P2000–P2037), and Node's and undici's network
 * codes. A code outside this set is dropped: a format cannot tell a code from
 * an upper-case subject or key.
 */
const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set([
  ...codeRange("P", 1000, 1003),
  ...codeRange("P", 1008, 1017),
  ...codeRange("P", 2000, 2037),
  "ABORT_ERR",
  "EACCES",
  "EAI_AGAIN",
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOENT",
  "ENOMEM",
  "ENOSPC",
  "ENOTFOUND",
  "EPERM",
  "EPIPE",
  "ETIMEDOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
  "ai_budget_exceeded",
  "forbidden",
  "quota_exceeded",
  "sandbox_snapshotting",
  "snapshot_not_found",
  "snapshot_region_mismatch",
]);

/** Every Composio tool slug Core calls: the only operations a log may name. */
const KNOWN_OPERATIONS: ReadonlySet<string> = new Set(
  SOKO_BOT_INTEGRATION_PROVIDERS.flatMap((provider) =>
    Object.values(provider.tools).filter(
      (slug): slug is string => typeof slug === "string",
    ),
  ),
);

/** `target[key]`, or `undefined` when reading it throws. */
function read(target: unknown, key: string): unknown {
  if (target === null || typeof target !== "object") return undefined;
  try {
    return (target as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

/** The real class, not a name anyone can set: `instanceof` can throw on a proxy. */
function isComposioToolError(value: unknown): boolean {
  try {
    return value instanceof ComposioToolError;
  } catch {
    return false;
  }
}

function isError(value: unknown): boolean {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

/** The error's class name when it is a known one, else `Error`. */
export function safeErrorName(error: unknown): string {
  const name = isError(error) ? read(error, "name") : undefined;
  return typeof name === "string" && KNOWN_ERROR_NAMES.has(name)
    ? name
    : "Error";
}

/** The error's code when it is a known machine code. */
export function safeErrorCode(error: unknown): string | undefined {
  for (const code of [
    read(error, "code"),
    read(read(read(error, "json"), "error"), "code"),
  ]) {
    if (typeof code === "string" && KNOWN_ERROR_CODES.has(code)) {
      return code;
    }
  }
  return undefined;
}

/**
 * An HTTP status from `details.status`, `status` or `statusCode`, or a social
 * provider's `providerStatus` on `ComposioToolError`, which keeps it there.
 */
export function safeHttpStatus(error: unknown): number | undefined {
  for (const status of [
    read(read(error, "details"), "status"),
    read(read(error, "response"), "status"),
    read(error, "status"),
    read(error, "statusCode"),
    read(error, "httpStatus"),
    isComposioToolError(error) ? read(error, "providerStatus") : undefined,
  ]) {
    if (
      typeof status === "number" &&
      Number.isInteger(status) &&
      status >= 100 &&
      status <= 599
    ) {
      return status;
    }
  }
  return undefined;
}

/** `details.operation` when it is a Composio tool slug Core calls. */
export function safeOperation(error: unknown): string | undefined {
  const operation = read(read(error, "details"), "operation");
  return typeof operation === "string" && KNOWN_OPERATIONS.has(operation)
    ? operation
    : undefined;
}

/** Links of a `cause` chain read for codes, statuses and operations. */
const MAX_CAUSE_DEPTH = 5;

/**
 * `error` and the errors under it through `cause` (or `RetryError.lastError`),
 * outermost first: at most {@link MAX_CAUSE_DEPTH} more links, each read
 * guarded, a cycle ending it.
 */
function causeChain(error: unknown): unknown[] {
  const chain = [error];
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth++) {
    const cause = read(current, "cause") ?? read(current, "lastError");
    if (cause === undefined || cause === null || chain.includes(cause)) break;
    chain.push(cause);
    current = cause;
  }
  return chain;
}

/** The first value `pick` finds along the chain, outermost first. */
function firstInChain<T>(
  chain: unknown[],
  pick: (error: unknown) => T | undefined,
): T | undefined {
  for (const error of chain) {
    const value = pick(error);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** Distinct safe error names in `error`'s `cause` chain, outermost first. */
export function safeCauseErrorNames(error: unknown): string[] {
  try {
    const names: string[] = [];
    for (const entry of causeChain(error).slice(1)) {
      const name = safeErrorName(entry);
      if (name !== "Error" && !names.includes(name)) names.push(name);
    }
    return names;
  } catch {
    return [];
  }
}

/** Applies `pick` across `error` and its bounded `cause` chain, outermost first. */
export function classifyFromErrorChain<T>(
  error: unknown,
  pick: (entry: unknown) => T | undefined,
): T | undefined {
  try {
    return firstInChain(causeChain(error), pick);
  } catch {
    return undefined;
  }
}

/**
 * The error's name, and the first known code, HTTP status and Composio
 * operation along its `cause` chain, so a wrapper (`ProjectCloseScheduleError`
 * around a Prisma failure) keeps what failed beneath it. Each value passes the
 * same checks as on the error itself; a cause is never copied.
 */
export function messageSafeErrorFields(error: unknown): SafeErrorFields {
  try {
    const chain = causeChain(error);
    const code = firstInChain(chain, safeErrorCode);
    const status = firstInChain(chain, safeHttpStatus);
    const operation = firstInChain(chain, safeOperation);
    return {
      errorName: safeErrorName(error),
      ...(code ? { code } : {}),
      ...(status ? { status } : {}),
      ...(operation ? { operation } : {}),
    };
  } catch {
    return { errorName: "Error" };
  }
}
