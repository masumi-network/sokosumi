type ErrorCode =
  | "VALIDATION"
  | "AUTH_REQUIRED"
  | "PERMISSION_DENIED"
  | "NOT_FOUND"
  | "NETWORK"
  | "API_ERROR"
  | "TIMEOUT"
  | "UNKNOWN";

export const EXIT_CODES: Record<ErrorCode | "OK", number> = {
  OK: 0,
  UNKNOWN: 1,
  VALIDATION: 2,
  AUTH_REQUIRED: 3,
  PERMISSION_DENIED: 4,
  NOT_FOUND: 5,
  NETWORK: 6,
  API_ERROR: 7,
  TIMEOUT: 8,
};

export class CliError extends Error {
  readonly code: ErrorCode;
  /** Where a timed-out wait resumes; `--json` errors carry it. */
  readonly cursor?: string;
  constructor(code: ErrorCode, message: string, cursor?: string) {
    super(message);
    this.name = "CliError";
    this.code = code;
    if (cursor !== undefined) this.cursor = cursor;
  }
}

function statusToCode(status: number): ErrorCode {
  if (status === 401) return "AUTH_REQUIRED";
  if (status === 403) return "PERMISSION_DENIED";
  if (status === 404) return "NOT_FOUND";
  if (status === 400 || status === 422) return "VALIDATION";
  return "API_ERROR";
}

function isNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause = (error as { cause?: { code?: unknown } }).cause;
  const causeCode = typeof cause?.code === "string" ? cause.code : "";
  const haystack = `${error.message} ${causeCode}`;
  return /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/i.test(
    haystack,
  );
}

interface ClassifiedError {
  code: ErrorCode;
  exitCode: number;
  status?: number;
}

export function classifyError(error: unknown): ClassifiedError {
  if (error instanceof CliError) {
    return { code: error.code, exitCode: EXIT_CODES[error.code] };
  }
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number") {
    const code = statusToCode(status);
    return { code, exitCode: EXIT_CODES[code], status };
  }
  if (isNetworkError(error)) {
    return { code: "NETWORK", exitCode: EXIT_CODES.NETWORK };
  }
  return { code: "UNKNOWN", exitCode: EXIT_CODES.UNKNOWN };
}

// Literals: the CLI has no dependency on `@sokosumi/utils` (Core's `CORE_API_ERROR_KINDS`).
const NETWORK_ERROR_KINDS: readonly string[] = [
  "preprod_off",
  "preprod_access_required",
  "api_key_network_mismatch",
  "network_unknown",
  "mainnet_only_feature",
];

/** The `kind` of a Core error body when it is one of the five Network refusals. */
export function networkErrorKind(body: unknown): string | undefined {
  const kind = (body as { kind?: unknown } | null | undefined)?.kind;
  return typeof kind === "string" && NETWORK_ERROR_KINDS.includes(kind)
    ? kind
    : undefined;
}

interface JsonErrorPayload {
  error: string;
  code: ErrorCode;
  status?: number;
  kind?: string;
  cursor?: string;
}

export function buildJsonError(
  message: string,
  error: unknown,
): JsonErrorPayload {
  const { code, status } = classifyError(error);
  if (error instanceof CliError && error.cursor !== undefined)
    return { error: message, code, cursor: error.cursor };
  if (status === undefined) return { error: message, code };
  const kind = networkErrorKind((error as { body?: unknown }).body);
  return kind === undefined
    ? { error: message, code, status }
    : { error: message, code, status, kind };
}
