import type { Composio } from "@composio/core";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { COMPOSIO_CONNECTION_GONE } from "@/clients/composio-connection-gone";
import { PROJECT_AD_PROVIDERS } from "@/config/ads-providers";
import { getEnv } from "@/config/env";
import {
  PROJECT_SOCIAL_PROVIDERS,
  type ProjectSocialProvider,
} from "@/config/social-providers";
import { linkedInPersonId } from "@/helpers/linkedin-person";
import {
  pickSocialAccount,
  type SocialAccountPick,
} from "@/helpers/social-account-choice";
import {
  isEvalSocialAccount,
  refuseEvalSocialAccount,
  refuseEvalSocialAccountInPath,
} from "@/lib/evals/eval-social-account";
import {
  createCoreLogger,
  recordCoreWarning,
  tryUseLiveLogger,
} from "@/lib/evlog";
import { composioLogger } from "@/lib/evlog-library-logs";
import { knownKeyPaths } from "@/lib/known-key-paths";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";

let instance: Composio | null | undefined;

/** Shared Composio SDK client; `null` when no API key is configured. */
export async function getComposio(): Promise<Composio | null> {
  if (instance !== undefined) return instance;
  const env = getEnv();
  if (!env.COMPOSIO_API_KEY) {
    instance = null;
    return instance;
  }
  const { Composio } = await import("@composio/core");
  instance ??= new Composio({
    apiKey: env.COMPOSIO_API_KEY,
    baseURL: env.COMPOSIO_API_BASE_URL ?? null,
    allowTracking: false,
    // The SDK otherwise asks npm for its latest version on every client:
    // an outbound call no request needs (and eval lanes must not make).
    disableVersionCheck: true,
    logger: composioLogger,
  });
  return instance;
}

export class ComposioConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ComposioConfigError";
    const env = getEnv();
    logComposio({
      failure: "missing_configuration",
      apiKeyConfigured: Boolean(env.COMPOSIO_API_KEY),
      authConfigsConfigured: Object.fromEntries(
        Object.entries({
          ...PROJECT_SOCIAL_PROVIDERS,
          ...PROJECT_AD_PROVIDERS,
        }).map(([provider, config]) => [
          provider,
          Boolean(env[config.authConfigEnv]),
        ]),
      ),
    });
  }
}

/** The provider's identity lookup succeeded but cannot be used as-is. */
export class ComposioIdentityError extends Error {
  constructor(
    message: string,
    /** Stable kind for clients to match on, when the reason has one. */
    readonly kind?: (typeof CORE_API_ERROR_KINDS)[keyof typeof CORE_API_ERROR_KINDS],
  ) {
    super(message);
    this.name = "ComposioIdentityError";
  }
}

export class ComposioApiError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly body: unknown,
    message?: string,
    readonly providerStatus: number | null = null,
    /** Composio's own error text, sanitized, for `lastError`. */
    readonly providerMessage: string | null = null,
  ) {
    super(message ?? `Composio API error (${httpStatus})`);
    this.name = "ComposioApiError";
  }
}

// Long enough for a Google Ads failure, whose per-error message comes after
// several hundred characters of envelope. User-facing texts cut it shorter.
const PROVIDER_MESSAGE_LIMIT = 2000;

/** Redacts credentials and identifiers before a provider message is stored. */
export function sanitizeProviderMessage(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\bhttps?:\/\/[^\s]+/gi, "[redacted-url]")
    .replace(
      /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63})*\.[a-zA-Z]{2,63}\b/g,
      "[redacted-email]",
    )
    .replace(/\bsess_[a-z0-9_-]+\b/gi, "[redacted]")
    .replace(/\beyJ[\w-]*\.[\w-]*\.[\w-]*\b/g, "[redacted-jwt]")
    .replace(/\bya29\.[a-z0-9._-]+\b/gi, "[redacted-token]")
    .replace(/\bBearer\s+[^\s"',;}\]]+/gi, "Bearer [redacted]")
    .replace(
      /(\bauthorization\b["']?\s*[:=]\s*Basic\s+)[^\s"',;}\]]+/gi,
      "$1[redacted]",
    )
    .replace(
      /((?:\b|_)(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|authorization|password|token|secret)\b["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}\]]+)/gi,
      (_match, prefix: string, value: string) => {
        const quote =
          value.startsWith('"') || value.startsWith("'") ? value[0] : "";
        return `${prefix}${quote}[redacted]${quote}`;
      },
    )
    .replace(/\b[a-z0-9_-]{32,}\b/gi, (candidate) =>
      /[a-z]/i.test(candidate) && /\d/.test(candidate)
        ? "[redacted-id]"
        : candidate,
    )
    .trim()
    .slice(0, PROVIDER_MESSAGE_LIMIT);
}

/**
 * `composio` on the request's event while it is live. The publisher cron and
 * the X tier lookup run after their request's event emitted, where `set()`
 * drops the keys, so those get their own event.
 */
function logComposio(composio: Record<string, unknown>): void {
  const log = tryUseLiveLogger();
  if (log) log.set({ composio });
  else createCoreLogger({ operation: "composio", composio }).emit();
}

export type ComposioConnectionStatus =
  | "INITIALIZING"
  | "INITIATED"
  | "ACTIVE"
  | "FAILED"
  | "EXPIRED"
  | "INACTIVE"
  | "REVOKED";

export interface ConnectedSocialIdentity {
  id: string;
  handle: string | null;
  displayName: string | null;
  /** Provider CDN URL; expires for some providers, so callers copy it. */
  avatarUrl: string | null;
  subscriptionType: string | null;
}

export interface ProjectSocialConnectedAccount {
  id: string;
  status: ComposioConnectionStatus;
  toolkitSlug: string;
  authConfigId: string;
  connectorUserId: string | null;
}

export interface InitiateConnectionResult {
  connectionId: string;
  redirectUrl: string;
}

interface ComposioConnectedAccountResponse {
  auth_config?: { id?: string };
  id?: string;
  state?: { status?: string };
  status?: string;
  toolkit?: { slug?: string };
  user_id?: string;
}

const CONNECT_LINK_HOST = "connect.composio.dev";

function getProjectComposioConfig(): { apiKey: string; baseUrl: string } {
  const env = getEnv();
  if (!env.COMPOSIO_API_KEY) {
    throw new ComposioConfigError("COMPOSIO_API_KEY is not configured");
  }
  return {
    apiKey: env.COMPOSIO_API_KEY,
    baseUrl: env.COMPOSIO_API_BASE_URL ?? "https://backend.composio.dev",
  };
}

/** The connected accounts a request body names: a proxy call's or a session's. */
function composioAccountIds(body: unknown): string[] {
  const payload = record(body);
  if (!payload) return [];
  const pinned = record(payload.connected_accounts);
  return [
    payload.connected_account_id,
    ...Object.values(pinned ?? {}).flat(),
  ].filter((id): id is string => typeof id === "string");
}

export async function projectComposioFetch(
  path: string,
  init: { jsonBody?: unknown; timeoutMs?: number } & RequestInit = {},
): Promise<Response> {
  refuseEvalSocialAccountInPath("Composio", path);
  refuseEvalSocialAccount("Composio", ...composioAccountIds(init.jsonBody));
  const { apiKey, baseUrl } = getProjectComposioConfig();
  const {
    jsonBody,
    headers: initHeaders,
    signal,
    timeoutMs = 15_000,
    ...requestInit
  } = init;
  signal?.throwIfAborted();
  const headers = new Headers(initHeaders);
  headers.set("x-api-key", apiKey);
  if (jsonBody !== undefined) headers.set("Content-Type", "application/json");
  try {
    return await fetch(new URL(path, baseUrl), {
      ...requestInit,
      body: jsonBody === undefined ? undefined : JSON.stringify(jsonBody),
      cache: "no-store",
      headers,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (
      error instanceof DOMException &&
      (error.name === "AbortError" || error.name === "TimeoutError")
    ) {
      throw new ComposioApiError(503, undefined, "Composio API timed out");
    }
    throw new ComposioApiError(503, undefined, "Composio API request failed");
  }
}

interface XImageUploadFailure {
  reason: string;
  message: string;
  status: number | null;
  problem?: { type?: string; title?: string };
}

/** Read error fields only; validation input and request bodies can contain secrets. */
function composioErrorDetails(body: unknown): {
  text: string;
  status: number | null;
  problem?: XImageUploadFailure["problem"];
} {
  const messages: string[] = [];
  let visited = 0;
  let status: number | null = null;
  let problem: XImageUploadFailure["problem"];
  function collect(value: unknown, depth: number): void {
    if (
      depth > 5 ||
      messages.length >= 20 ||
      value === null ||
      value === undefined ||
      visited++ >= 200
    ) {
      return;
    }
    if (typeof value === "string") {
      try {
        const parsed: unknown = JSON.parse(value);
        if (typeof parsed === "object" && parsed !== null) {
          collect(parsed, depth + 1);
          return;
        }
      } catch {
        // Provider messages are usually plain text rather than JSON envelopes.
      }
      messages.push(value.slice(0, 2000));
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value.slice(0, 20)) collect(entry, depth + 1);
      return;
    }
    const detail = record(value);
    if (!detail) return;
    for (const key of ["status", "status_code", "statusCode"]) {
      const candidate = detail[key];
      if (
        typeof candidate === "number" &&
        Number.isInteger(candidate) &&
        candidate >= 400 &&
        candidate <= 599
      ) {
        status = candidate;
      }
    }
    // Both keys and values are allowlisted: even a problem title can echo secrets.
    if (
      detail.type === "invalid-request" ||
      (typeof detail.type === "string" &&
        /^https:\/\/api\.(?:x|twitter)\.com\/2\/problems\/invalid-request$/.test(
          detail.type,
        ))
    ) {
      problem = { ...problem, type: "invalid-request" };
    }
    if (detail.title === "Invalid Request") {
      problem = { ...problem, title: "Invalid Request" };
    }
    if (Array.isArray(detail.loc)) {
      for (const field of detail.loc.slice(0, 20)) {
        if (
          typeof field === "string" &&
          /^(?:mimetype|mime_type|media_type|content_type|file|image|media)$/.test(
            field,
          )
        ) {
          messages.push(field);
        }
      }
    }
    for (const key of [
      "message",
      "msg",
      "detail",
      "error",
      "errors",
      "title",
      "code",
      "data",
      "response",
    ]) {
      collect(detail[key], depth + 1);
    }
  }
  if (record(body)) collect(body, 0);
  return { text: messages.join(" "), status, ...(problem ? { problem } : {}) };
}

/**
 * Fixed explanations preserve useful provider diagnoses without echoing their text.
 * Null when the connected account is gone: that is no image problem, and the
 * caller keeps Composio's answer so the post waits for a reconnect.
 */
export function composioXImageUploadFailure(
  body: unknown,
  status?: number | null,
): XImageUploadFailure | null {
  const details = composioErrorDetails(body);
  const text = details.text;
  if (COMPOSIO_CONNECTION_GONE.test(text)) return null;
  const providerStatus =
    details.status ??
    (typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599
      ? status
      : null);
  let reason =
    "The upload service could not accept the image. Try again or use a different image.";
  if (
    providerStatus === 401 ||
    /unauthori[sz]ed|forbidden|permission|(?:missing|insufficient).?scope|access denied|(?:invalid|expired).{0,20}token|token.{0,20}expired|\b40[13]\b/i.test(
      text,
    )
  ) {
    reason =
      "The X connection is unauthorized or missing permission to upload images. Reconnect it and try again.";
  } else if (
    providerStatus === 429 ||
    /rate.?limit|too many requests|\b429\b/i.test(text)
  ) {
    reason = "X's upload rate limit was reached. Try again later.";
  } else if (
    providerStatus === 408 ||
    providerStatus === 504 ||
    /time.?out|timed out/i.test(text)
  ) {
    reason = "The image upload timed out. Try again later.";
  } else if (/temporarily|service unavailable|\b50[0234]\b/i.test(text)) {
    reason =
      "The image upload service is temporarily unavailable. Try again later.";
  } else if (
    /(?:mime|media|image|file)[ _-]?(?:type|format)|\bmimetype\b|\bcontent[ _-]?type\b/i.test(
      text,
    ) &&
    /unsupported|invalid|not (?:supported|allowed)|must|expected|should be|required|missing|only supports|allowed/i.test(
      text,
    )
  ) {
    reason = "The image type was rejected. Try a JPEG or PNG image.";
  } else if (
    /size|bytes?|payload|content.?length|\b\d+(?:\.\d+)?\s*mi?b\b/i.test(
      text,
    ) &&
    /too (?:large|big)|exceed|maximum.{0,20}size|size limit|larger than/i.test(
      text,
    )
  ) {
    reason = "The image file is too large. Use an image under 5 MB.";
  } else if (
    details.problem ||
    /invalid[ _-]?request|(?:parameters?|arguments?).{0,60}invalid|invalid.{0,60}(?:parameters?|arguments?)/i.test(
      text,
    )
  ) {
    reason =
      "The image upload request has invalid parameters. Try again or use a different image.";
  } else if (
    /image|file|media/i.test(text) &&
    /invalid|corrupt|damaged|cannot (?:identify|decode)|unrecognized/i.test(
      text,
    )
  ) {
    reason = "The image file is invalid or damaged. Try a different image.";
  } else if (
    /file|image|media/i.test(text) &&
    /missing|required|not found|empty/i.test(text)
  ) {
    reason = "The image file is missing. Attach it again.";
  }
  const diagnosis = [providerStatus, details.problem?.type]
    .filter((value) => value !== null && value !== undefined)
    .join(", ");
  return {
    reason,
    message: `X could not upload the image${diagnosis ? ` (${diagnosis})` : ""}: ${reason}`,
    status: providerStatus ?? null,
    ...(details.problem ? { problem: details.problem } : {}),
  };
}

/** Provider text can echo credentials. Only fixed diagnostic labels reach logs. */
export function recordComposioResponseFailure(
  response: Response,
  operation: string,
  body: unknown,
  failure: "http_error" | "invalid_response" | "tool_error",
): void {
  const payload = record(body);
  const error = record(payload?.error);
  const details = Array.isArray(payload?.detail)
    ? payload.detail.slice(0, 20)
    : [];
  const messages = [
    payload?.message,
    typeof payload?.error === "string" ? payload.error : undefined,
    error?.message,
    error?.code,
    payload?.detail,
    ...details.map((detail) => record(detail)?.msg),
  ].filter((value): value is string => typeof value === "string");
  const text = messages.map((value) => value.slice(0, 2000)).join(" ");
  const fields = {
    auth_config_id: /auth[ _-]?config/i,
    callback_url: /callback|redirect[ _-]?url/i,
    user_id: /user[ _-]?id/i,
    account_type: /account[ _-]?type|shared[ _-]?(?:account|connection)/i,
    acl_config_for_shared: /acl|allowed[ _-]?user/i,
    session_uri: /session[ _-]?uri/i,
  };
  const reasons = {
    not_found: /not[ _-]?found|does not exist/i,
    invalid: /invalid|validation/i,
    required: /required|missing/i,
    unsupported: /unsupported|not supported|not allowed/i,
    expired: /expired/i,
    disabled: /disabled/i,
    unauthorized: /unauthori[sz]ed|forbidden|permission|access denied/i,
  };
  const validationFields = details.flatMap((detail) => {
    const loc = record(detail)?.loc;
    return Array.isArray(loc)
      ? loc.filter(
          (part): part is string =>
            typeof part === "string" && Object.hasOwn(fields, part),
        )
      : [];
  });
  const imageFailure =
    operation === "upload X image"
      ? composioXImageUploadFailure(
          body,
          response.ok ? undefined : response.status,
        )
      : null;
  logComposio({
    operation,
    failure,
    upstreamStatus: response.status,
    fields: Object.entries(fields)
      .filter(
        ([field, pattern]) =>
          pattern.test(text) || validationFields.includes(field),
      )
      .map(([field]) => field),
    reasons: Object.entries(reasons)
      .filter(([, pattern]) => pattern.test(text))
      .map(([reason]) => reason),
    ...(imageFailure
      ? {
          reason: imageFailure.reason,
          providerStatus: imageFailure.status,
          ...(imageFailure.problem ? { problem: imageFailure.problem } : {}),
        }
      : {}),
  });
}

export async function projectComposioResponse<T>(
  response: Response,
  context: string,
): Promise<T> {
  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  if (!response.ok) {
    const imageFailure =
      context === "upload X image"
        ? composioXImageUploadFailure(body, response.status)
        : null;
    recordComposioResponseFailure(response, context, body, "http_error");
    const text = composioErrorDetails(body).text;
    throw new ComposioApiError(
      response.status,
      undefined,
      imageFailure?.message ?? `${context} failed (${response.status})`,
      imageFailure?.status ?? null,
      // The image path explains the failure in its own fixed words.
      imageFailure || !text ? null : sanitizeProviderMessage(text),
    );
  }
  return body as T;
}

function projectConnectionStatus(value: unknown): ComposioConnectionStatus {
  const status = typeof value === "string" ? value.toUpperCase() : "INITIATED";
  switch (status) {
    case "INITIALIZING":
    case "INITIATED":
    case "ACTIVE":
    case "FAILED":
    case "EXPIRED":
    case "INACTIVE":
    case "REVOKED":
      return status;
    default:
      return "INACTIVE";
  }
}

export function record(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      return record(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function projectResponseError(
  response: Response,
  context: string,
): never {
  recordComposioResponseFailure(
    response,
    context,
    undefined,
    "invalid_response",
  );
  throw new ComposioApiError(
    response.status,
    undefined,
    `${context} returned an invalid response`,
  );
}

function validateConnectLinkRedirectUrl(redirectUrl: string): string {
  const { baseUrl } = getProjectComposioConfig();
  let url: URL;
  try {
    url = new URL(redirectUrl);
  } catch {
    throw new ComposioApiError(
      503,
      undefined,
      "initiate Project social connection returned an unsafe redirect URL",
    );
  }

  const allowedHosts = new Set([new URL(baseUrl).hostname, CONNECT_LINK_HOST]);
  if (url.protocol !== "https:" || !allowedHosts.has(url.hostname)) {
    throw new ComposioApiError(
      503,
      undefined,
      "initiate Project social connection returned an unsafe redirect URL",
    );
  }
  return url.toString();
}

export async function initiateComposioConnection(input: {
  authConfigId: string;
  callbackUrl: string;
  connectorUserId: string;
  executorUserId: string;
}): Promise<InitiateConnectionResult> {
  const response = await projectComposioFetch(
    "/api/v3.1/connected_accounts/link",
    {
      method: "POST",
      jsonBody: {
        auth_config_id: input.authConfigId,
        user_id: input.connectorUserId,
        callback_url: input.callbackUrl,
        experimental: {
          account_type: "SHARED",
          acl_config_for_shared: { allowed_user_ids: [input.executorUserId] },
        },
      },
    },
  );
  const body = await projectComposioResponse<{
    connected_account_id?: string;
    connectedAccountId?: string;
    id?: string;
    redirect_url?: string;
    redirectUrl?: string;
  }>(response, "initiate Project social connection");
  const connectionId =
    body.connected_account_id ?? body.connectedAccountId ?? body.id;
  const redirectUrl = body.redirect_url ?? body.redirectUrl;
  if (!connectionId || !redirectUrl)
    projectResponseError(response, "initiate Project social connection");
  return {
    connectionId,
    redirectUrl: validateConnectLinkRedirectUrl(redirectUrl),
  };
}

export async function completeComposioAuth(input: {
  sessionUri: string;
  userId: string;
}): Promise<{ connectedAccountId: string; toolkitSlug: string }> {
  const response = await projectComposioFetch(
    "/api/v3.1/connected_accounts/complete_auth",
    {
      method: "POST",
      jsonBody: { session_uri: input.sessionUri, user_id: input.userId },
    },
  );
  const body = await projectComposioResponse<{
    connected_account?: { id?: string; toolkit?: { slug?: string } };
    connected_account_id?: string;
    connectedAccountId?: string;
    id?: string;
    toolkit?: { slug?: string };
    toolkit_slug?: string;
  }>(response, "complete Composio callback authentication");
  const connectedAccountId =
    body.connected_account_id ??
    body.connectedAccountId ??
    body.connected_account?.id ??
    body.id;
  const toolkitSlug =
    body.toolkit_slug ??
    body.toolkit?.slug ??
    body.connected_account?.toolkit?.slug;
  if (!connectedAccountId || !toolkitSlug)
    projectResponseError(response, "complete Composio callback authentication");
  return { connectedAccountId, toolkitSlug };
}

export async function getComposioConnectedAccount(
  connectedAccountId: string,
): Promise<ProjectSocialConnectedAccount> {
  const response = await projectComposioFetch(
    `/api/v3.1/connected_accounts/${encodeURIComponent(connectedAccountId)}`,
  );
  const body = await projectComposioResponse<ComposioConnectedAccountResponse>(
    response,
    "get Project social connection",
  );
  const toolkitSlug = body.toolkit?.slug?.toLowerCase();
  if (!body.id || !toolkitSlug || !body.auth_config?.id)
    projectResponseError(response, "get Project social connection");
  return {
    id: body.id,
    // An empty top-level status defers to the nested one.
    status: projectConnectionStatus(body.status || body.state?.status),
    toolkitSlug,
    authConfigId: body.auth_config.id,
    connectorUserId: body.user_id ?? null,
  };
}

/**
 * Deletes a Composio tool-router session. Cleanup must never change the outcome
 * of the work the session did, so a failed delete is logged, not raised.
 */
export async function deleteComposioToolSession(
  sessionId: string,
  context: string,
  signal?: AbortSignal,
): Promise<void> {
  try {
    const response = await projectComposioFetch(
      `/api/v3.1/tool_router/session/${encodeURIComponent(sessionId)}`,
      { method: "DELETE", signal },
    );
    await projectComposioResponse(response, context);
  } catch (error) {
    // A session's answer can quote what its tools read or posted.
    recordCoreWarning(
      { operation: "composio_delete_tool_session" },
      {
        message: "Composio could not delete a tool session",
        why: "The Composio tool session delete request failed",
        fix: "Nothing: Composio expires the session on its own. If it repeats, check Composio's status.",
      },
      {
        provider: "composio",
        composioOperation: context,
        failure: messageSafeErrorFields(error),
      },
    );
  }
}

/** The Pages one Facebook login is offered to pick from. */
const FACEBOOK_PAGE_LIMIT = 25;

/** Identity-only tools from https://docs.composio.dev/toolkits/{toolkit}. */
const SOCIAL_IDENTITY_TOOLS: Record<
  ProjectSocialProvider,
  { slug: string; arguments: Record<string, unknown> }
> = {
  x: {
    slug: "TWITTER_USER_LOOKUP_ME",
    arguments: {
      user_fields: ["name", "profile_image_url", "subscription_type"],
    },
  },
  tiktok: {
    slug: "TIKTOK_GET_USER_STATS",
    arguments: { fields: ["open_id", "display_name", "avatar_url"] },
  },
  instagram: {
    slug: "INSTAGRAM_GET_USER_INFO",
    arguments: {
      ig_user_id: "me",
      fields: "id,username,name,profile_picture_url",
    },
  },
  linkedin: { slug: "LINKEDIN_GET_MY_INFO", arguments: {} },
  facebook: {
    slug: "FACEBOOK_LIST_MANAGED_PAGES",
    arguments: { fields: "id,name,picture", limit: FACEBOOK_PAGE_LIMIT },
  },
  youtube: {
    slug: "YOUTUBE_LIST_CHANNELS",
    arguments: { mine: true, part: "id,snippet", maxResults: 2 },
  },
};

/**
 * LINKEDIN_GET_MY_INFO can return the /v2/me profile, whose photo is only a
 * media URN. Sign In with LinkedIn userinfo carries a `picture` URL instead.
 */
const LINKEDIN_AVATAR_FALLBACK_TOOL = {
  slug: "LINKEDIN_WHO_AM_I",
  arguments: {},
} as const;

function identityString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

const SOCIAL_IDENTITY_ERROR_MESSAGE_LIMIT = 300;
const SOCIAL_IDENTITY_ERROR_REASON_LIMIT = 120;

interface SocialIdentityFailure {
  successful: boolean | null;
  providerStatus: number | null;
  providerReason: string | null;
  providerMessage: string | null;
  resultKeys: string[];
}

function httpErrorStatus(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 400 &&
    value <= 599
    ? value
    : null;
}

function sanitizeBounded(value: string, limit: number): string | null {
  const sanitized = sanitizeProviderMessage(value).slice(0, limit).trim();
  return sanitized || null;
}

/** Check every Composio/provider envelope before unwrapping its data. */
function socialIdentityPayload(
  value: unknown,
  provider: ProjectSocialProvider,
): Record<string, unknown> | null {
  let payload = record(value);
  for (let depth = 0; payload && depth < 5; depth++) {
    const error = payload.error;
    const isTikTokSuccess =
      provider === "tiktok" && record(error)?.code === "ok";
    const responseDataError = record(payload.response_data)?.error;
    const isTikTokResponseSuccess =
      provider === "tiktok" && record(responseDataError)?.code === "ok";
    if (
      payload.successful === false ||
      payload.success === false ||
      (error && !isTikTokSuccess) ||
      (responseDataError && !isTikTokResponseSuccess)
    ) {
      return null;
    }
    const data = record(payload.data);
    if (!data) return payload;
    payload = data;
  }
  return null;
}

/** Walks the same Composio envelope layers to extract sanitized failure fields. */
function extractSocialIdentityFailure(
  result: unknown,
  provider: ProjectSocialProvider,
): SocialIdentityFailure {
  const top = record(result);
  const resultKeys = top ? Object.keys(top).slice(0, 12) : [];
  let successful: boolean | null = null;
  let providerStatus: number | null = null;
  let providerReason: string | null = null;
  let providerMessage: string | null = null;

  function inspectError(value: unknown, depth: number): void {
    if (depth >= 5 || value === null || value === undefined) return;
    if (typeof value === "string") {
      const parsed = record(value);
      if (parsed) {
        inspectError(parsed, depth + 1);
        return;
      }
      const message = sanitizeBounded(
        value,
        SOCIAL_IDENTITY_ERROR_MESSAGE_LIMIT,
      );
      if (message) providerMessage = message;
      return;
    }
    const err = record(value);
    if (!err) return;
    if (provider === "tiktok" && err.code === "ok") return;

    for (const key of ["code", "status", "status_code", "statusCode"]) {
      const status = httpErrorStatus(err[key]);
      if (status !== null) providerStatus = status;
    }

    const firstNestedError = Array.isArray(err.errors)
      ? record(err.errors[0])
      : null;
    const rawReason =
      identityString(firstNestedError?.reason) ??
      identityString(err.reason) ??
      identityString(err.slug) ??
      (typeof err.code === "string" &&
      !(provider === "tiktok" && err.code === "ok")
        ? identityString(err.code)
        : null) ??
      (typeof err.status === "string" ? identityString(err.status) : null);
    if (rawReason) {
      const reason = sanitizeBounded(
        rawReason,
        SOCIAL_IDENTITY_ERROR_REASON_LIMIT,
      );
      if (reason) providerReason = reason;
    }

    const firstDetailMsg = Array.isArray(err.detail)
      ? identityString(record(err.detail[0])?.msg)
      : null;
    const rawMessage =
      identityString(err.message) ??
      identityString(firstNestedError?.message) ??
      identityString(err.detail) ??
      firstDetailMsg ??
      identityString(err.msg) ??
      identityString(err.title);
    if (rawMessage) {
      const message = sanitizeBounded(
        rawMessage,
        SOCIAL_IDENTITY_ERROR_MESSAGE_LIMIT,
      );
      if (message) providerMessage = message;
    }

    for (const key of ["error", "response", "response_data", "data"]) {
      if (err[key] !== undefined && err[key] !== null) {
        inspectError(err[key], depth + 1);
      }
    }
  }

  let layer = top;
  for (let depth = 0; layer && depth < 5; depth++) {
    if (typeof layer.successful === "boolean") {
      if (successful === null || layer.successful === false) {
        successful = layer.successful;
      }
    } else if (typeof layer.success === "boolean") {
      if (successful === null || layer.success === false) {
        successful = layer.success;
      }
    }

    for (const key of ["status", "status_code", "statusCode"]) {
      const status = httpErrorStatus(layer[key]);
      if (status !== null) providerStatus = status;
    }

    const layerError = layer.error;
    const isTikTokSuccess =
      provider === "tiktok" && record(layerError)?.code === "ok";
    if (layerError && !isTikTokSuccess) {
      inspectError(layerError, 0);
    } else if (layer.successful === false || layer.success === false) {
      if (Array.isArray(layer.errors) && layer.errors.length > 0) {
        inspectError({ errors: layer.errors }, 0);
      }
      const rawMessage =
        identityString(layer.message) ?? identityString(layer.detail);
      if (rawMessage) {
        const message = sanitizeBounded(
          rawMessage,
          SOCIAL_IDENTITY_ERROR_MESSAGE_LIMIT,
        );
        if (message) providerMessage = message;
      }
    }

    layer = record(layer.data) ?? record(layer.response_data);
  }

  return {
    successful,
    providerStatus,
    providerReason,
    providerMessage,
    resultKeys,
  };
}

function joinedName(first: unknown, last: unknown): string | null {
  return [first, last].map(identityString).filter(Boolean).join(" ") || null;
}

/** Name from userinfo (`name`, `given_name`) or the /v2/me profile. */
export function linkedInDisplayName(
  profile: Record<string, unknown>,
): string | null {
  return (
    identityString(profile.name) ??
    joinedName(profile.given_name, profile.family_name) ??
    joinedName(profile.localizedFirstName, profile.localizedLastName)
  );
}

function httpsUrl(value: unknown): string | null {
  const url = identityString(value);
  return url?.startsWith("https://") ? url : null;
}

/**
 * Photo URL from userinfo (`picture`) or a /v2/me profile decorated with
 * `profilePicture(displayImage~)`, whose last element is the largest size.
 */
export function linkedInAvatarUrl(
  profile: Record<string, unknown>,
): string | null {
  const direct =
    httpsUrl(profile.picture) ??
    httpsUrl(profile.profile_picture) ??
    httpsUrl(profile.profile_picture_url) ??
    httpsUrl(profile.profilePictureUrl);
  if (direct) return direct;
  const picture = record(profile.profilePicture);
  const decorated = record(picture?.["displayImage~"]);
  const elements = Array.isArray(decorated?.elements) ? decorated.elements : [];
  for (const element of [...elements].reverse()) {
    const identifiers = record(element)?.identifiers;
    if (!Array.isArray(identifiers)) continue;
    for (const identifier of identifiers) {
      const url = httpsUrl(record(identifier)?.identifier);
      if (url) return url;
    }
  }
  return httpsUrl(picture?.displayImage);
}

function socialIdentity(
  provider: ProjectSocialProvider,
  payload: Record<string, unknown>,
): ConnectedSocialIdentity | null {
  let identity = payload;
  let id: string | null;
  let handle: string | null;
  let displayName: string | null = null;
  let avatarUrl: string | null = null;
  let subscriptionType: string | null = null;
  switch (provider) {
    case "tiktok":
      // TikTok v2 user/info returns data.user and error.code = "ok".
      identity = record(payload.user) ?? {};
      id = identityString(identity.open_id);
      handle = identityString(identity.display_name);
      displayName = handle;
      avatarUrl = identityString(identity.avatar_url);
      break;
    case "linkedin": {
      // Composio returns response_dict.author_id as the full person URN; store
      // the bare id so publishing can add the prefix once.
      const profile = record(payload.response_dict) ?? payload;
      const personId =
        identityString(profile.author_id) ??
        identityString(profile.sub) ??
        identityString(profile.id);
      id = personId ? identityString(linkedInPersonId(personId)) : null;
      handle =
        identityString(profile.vanityName) ?? identityString(profile.name);
      displayName = linkedInDisplayName(profile);
      avatarUrl = linkedInAvatarUrl(profile);
      break;
    }
    case "youtube": {
      const ytPayload = record(payload.response_data) ?? payload;
      // Never select an arbitrary channel when OAuth exposes several channels.
      if (
        !Array.isArray(ytPayload.items) ||
        ytPayload.items.length !== 1 ||
        ytPayload.nextPageToken
      ) {
        return null;
      }
      identity = record(ytPayload.items[0]) ?? {};
      id = identityString(identity.id);
      const snippet = record(identity.snippet);
      handle =
        identityString(snippet?.customUrl) ?? identityString(snippet?.title);
      displayName = identityString(snippet?.title);
      const thumbnails = record(snippet?.thumbnails);
      avatarUrl =
        identityString(record(thumbnails?.medium)?.url) ??
        identityString(record(thumbnails?.default)?.url);
      break;
    }
    case "facebook":
      // Posts go to a Page, which `facebookPages` reads.
      return null;
    case "instagram":
      id = identityString(identity.id);
      handle = identityString(identity.username);
      displayName = identityString(identity.name);
      avatarUrl = identityString(identity.profile_picture_url);
      break;
    case "x":
      id = identityString(identity.id);
      subscriptionType = identityString(identity.subscription_type);
      handle =
        identityString(identity.username) ?? identityString(identity.handle);
      displayName = identityString(identity.name);
      // X serves a 48px `_normal` variant by default.
      avatarUrl =
        identityString(identity.profile_image_url)?.replace(
          /_normal(\.\w+)$/,
          "_400x400$1",
        ) ?? null;
      break;
  }
  return id ? { id, handle, displayName, avatarUrl, subscriptionType } : null;
}

/** The Pages a Facebook login manages, each as the identity it would connect. */
export function facebookPages(
  payload: Record<string, unknown>,
): ConnectedSocialIdentity[] {
  const pages = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.items)
      ? payload.items
      : [];
  return pages.flatMap((entry) => {
    const page = record(entry) ?? {};
    const id = identityString(page.id);
    const name = identityString(page.name);
    return id
      ? [
          {
            id,
            handle: name,
            displayName: name,
            avatarUrl: identityString(record(record(page.picture)?.data)?.url),
            subscriptionType: null,
          },
        ]
      : [];
  });
}

/**
 * The Page to connect: the picked one or the only one. Several without a pick
 * ask the owner when `offerChoice` is set, and are refused otherwise.
 */
function facebookPage(
  payload: Record<string, unknown>,
  connectedAccountId: string,
  pick: SocialAccountPick,
): ConnectedSocialIdentity | null {
  const pages = facebookPages(payload).map((page) => ({
    ...page,
    externalAccountId: page.id,
  }));
  const page = pickSocialAccount(connectedAccountId, pages, pick, (entry) => ({
    name: entry.displayName ?? entry.id,
    handle: null,
    kind: "page",
  }));
  if (!page) return null;
  const { externalAccountId: _externalAccountId, ...identity } = page;
  return identity;
}

/** Keys a LinkedIn profile or userinfo may name in a log: the ones Core reads. */
const LINKEDIN_PROFILE_LOG_KEYS: ReadonlySet<string> = new Set([
  "data",
  "response_dict",
  "id",
  "sub",
  "vanityName",
  "name",
  "given_name",
  "family_name",
  "localizedFirstName",
  "localizedLastName",
  "picture",
  "profile_picture",
  "profile_picture_url",
  "profilePictureUrl",
  "profilePicture",
  "displayImage",
  "displayImage~",
  "elements",
  "identifiers",
  "identifier",
]);

/**
 * Best effort: fill a LinkedIn photo (and name) from userinfo when the profile
 * had none. Never fails the lookup it decorates.
 */
async function withLinkedInUserInfo(
  identity: ConnectedSocialIdentity,
  sessionId: string,
  profilePayload: Record<string, unknown> | null,
): Promise<ConnectedSocialIdentity> {
  try {
    const response = await projectComposioFetch(
      `/api/v3.1/tool_router/session/${encodeURIComponent(sessionId)}/execute`,
      {
        method: "POST",
        jsonBody: {
          tool_slug: LINKEDIN_AVATAR_FALLBACK_TOOL.slug,
          arguments: LINKEDIN_AVATAR_FALLBACK_TOOL.arguments,
        },
      },
    );
    const result = await projectComposioResponse<unknown>(
      response,
      "look up Project LinkedIn userinfo",
    );
    const payload = socialIdentityPayload(result, "linkedin");
    const profile = record(payload?.response_dict) ?? payload;
    const avatarUrl = profile ? linkedInAvatarUrl(profile) : null;
    if (!avatarUrl) {
      // Many members have no photo, so info; the key paths show where one
      // would be. The account sync runs this after its request has ended.
      const linkedInPhoto = {
        found: false,
        profile: knownKeyPaths(profilePayload, LINKEDIN_PROFILE_LOG_KEYS, 4),
        userInfo: knownKeyPaths(payload, LINKEDIN_PROFILE_LOG_KEYS, 4),
      };
      const log = tryUseLiveLogger();
      if (log) log.set({ linkedInPhoto });
      else
        createCoreLogger({
          operation: "composio_linkedin_userinfo",
          linkedInPhoto,
        }).emit();
    }
    return {
      ...identity,
      avatarUrl,
      displayName:
        identity.displayName ?? (profile ? linkedInDisplayName(profile) : null),
    };
  } catch (error) {
    // Userinfo answers with the member's name and photo.
    recordCoreWarning(
      { operation: "composio_linkedin_userinfo" },
      {
        message: "Composio could not look up a LinkedIn member's userinfo",
        why: "The LinkedIn userinfo tool call through Composio failed",
        fix: "Nothing: the identity keeps its profile data without a photo, and the next account sync tries again.",
      },
      { provider: "composio", failure: messageSafeErrorFields(error) },
    );
    return identity;
  }
}

export async function getConnectedSocialIdentity(input: {
  provider: ProjectSocialProvider;
  connectedAccountId: string;
  executorUserId: string;
  /** Which of several Pages, or whether to ask. Facebook only. */
  pick?: SocialAccountPick;
}): Promise<ConnectedSocialIdentity> {
  const { toolkitSlug, name } = PROJECT_SOCIAL_PROVIDERS[input.provider];
  const tool = SOCIAL_IDENTITY_TOOLS[input.provider];
  const context = `look up Project ${name} identity`;
  const createResponse = await projectComposioFetch(
    "/api/v3.1/tool_router/session",
    {
      method: "POST",
      jsonBody: {
        user_id: input.executorUserId,
        toolkits: { enable: [toolkitSlug] },
        connected_accounts: { [toolkitSlug]: [input.connectedAccountId] },
        manage_connections: { enable: false, enable_connection_removal: false },
        tools: {
          [toolkitSlug]: {
            enable:
              input.provider === "linkedin"
                ? [tool.slug, LINKEDIN_AVATAR_FALLBACK_TOOL.slug]
                : [tool.slug],
          },
        },
        workbench: { enable: false, enable_proxy_execution: false },
        search: { enable: false },
        execute: { enable_multi_execute: false },
      },
    },
  );
  const session = record(
    await projectComposioResponse<unknown>(
      createResponse,
      `create Project ${name} identity session`,
    ),
  );
  const sessionId = identityString(session?.session_id);
  if (!sessionId)
    projectResponseError(
      createResponse,
      `create Project ${name} identity session`,
    );
  try {
    const response = await projectComposioFetch(
      `/api/v3.1/tool_router/session/${encodeURIComponent(sessionId)}/execute`,
      {
        method: "POST",
        jsonBody: { tool_slug: tool.slug, arguments: tool.arguments },
      },
    );
    const result = await projectComposioResponse<unknown>(response, context);
    const payload = socialIdentityPayload(result, input.provider);
    const identity = !payload
      ? null
      : input.provider === "facebook"
        ? facebookPage(payload, input.connectedAccountId, input.pick ?? {})
        : socialIdentity(input.provider, payload);
    if (!identity) {
      if (!payload) {
        const failure = extractSocialIdentityFailure(result, input.provider);
        recordComposioResponseFailure(response, context, result, "tool_error");
        tryUseLiveLogger()?.set({
          socialIdentity: {
            provider: input.provider,
            hasPayload: false,
            ...(input.provider === "youtube"
              ? {
                  hasItems: false,
                  itemCount: null,
                  hasNextPageToken: false,
                  payloadKeys: [],
                }
              : {}),
            ...failure,
          },
        });
        const isYouTubeChannelMissingError =
          input.provider === "youtube" &&
          /youtubeSignupRequired|channelNotFound/i.test(
            [failure.providerReason, failure.providerMessage]
              .filter(Boolean)
              .join(" "),
          );
        if (isYouTubeChannelMissingError) {
          throw new ComposioIdentityError(
            "This Google sign-in has no YouTube channel of its own. Sign in again and pick the channel's Brand Account on Google's screen.",
            CORE_API_ERROR_KINDS.SOCIAL_YOUTUBE_CHANNEL_REQUIRED,
          );
        }
        if (
          input.provider === "youtube" &&
          failure.providerReason === "quotaExceeded"
        ) {
          throw new ComposioIdentityError(
            "YouTube is busy right now. Your sign-in was fine. Try again later.",
            CORE_API_ERROR_KINDS.SOCIAL_YOUTUBE_QUOTA_EXCEEDED,
          );
        }
        const failureStatus =
          failure.providerStatus !== null &&
          (failure.providerStatus >= 500 ||
            failure.providerStatus === 401 ||
            failure.providerStatus === 403 ||
            failure.providerStatus === 429)
            ? failure.providerStatus
            : response.status;
        throw new ComposioApiError(
          failureStatus,
          undefined,
          `${name} identity lookup failed`,
          failure.providerStatus,
          failure.providerMessage,
        );
      }
      if (input.provider === "facebook") {
        throw new ComposioIdentityError(
          facebookPages(payload).length === 0
            ? "This Facebook login manages no Page. Use a login that manages the Page to post to."
            : "This Facebook login manages several Pages. Pick the Page to post to.",
          CORE_API_ERROR_KINDS.SOCIAL_FACEBOOK_PAGE_REQUIRED,
        );
      }
      if (input.provider === "youtube") {
        const ytPayload = record(payload.response_data) ?? payload;
        const items = Array.isArray(ytPayload.items) ? ytPayload.items : null;
        const pageTotal = record(ytPayload.pageInfo)?.totalResults;
        const hasNextPage = Boolean(ytPayload.nextPageToken);
        const isEmptyChannelList =
          (items !== null && items.length === 0) ||
          (items === null &&
            (ytPayload.kind === "youtube#channelListResponse" ||
              pageTotal === 0));
        const hasMultipleChannels =
          (items !== null && items.length > 1) ||
          (items !== null && items.length === 1 && hasNextPage);
        tryUseLiveLogger()?.set({
          socialIdentity: {
            provider: "youtube",
            hasPayload: true,
            hasItems: items !== null,
            itemCount: items?.length ?? null,
            hasNextPageToken: hasNextPage,
            payloadKeys: Object.keys(ytPayload).slice(0, 12),
          },
        });
        if (isEmptyChannelList) {
          throw new ComposioIdentityError(
            "This Google sign-in has no YouTube channel of its own. Sign in again and pick the channel's Brand Account on Google's screen.",
            CORE_API_ERROR_KINDS.SOCIAL_YOUTUBE_CHANNEL_REQUIRED,
          );
        }
        if (hasMultipleChannels) {
          throw new ComposioIdentityError(
            "This Google sign-in exposes multiple YouTube channels. Sign in again and pick the single Brand Account on Google's screen.",
            CORE_API_ERROR_KINDS.SOCIAL_YOUTUBE_CHANNEL_REQUIRED,
          );
        }
      }
      throw new ComposioApiError(
        response.status,
        undefined,
        `${name} identity lookup failed`,
      );
    }
    if (input.provider === "linkedin" && !identity.avatarUrl) {
      return withLinkedInUserInfo(identity, sessionId, payload);
    }
    return identity;
  } finally {
    await deleteComposioToolSession(
      sessionId,
      `delete Project ${name} identity session`,
    );
  }
}

export async function revokeComposioConnectedAccount(input: {
  connectedAccountId: string;
}): Promise<void> {
  if (isEvalSocialAccount(input.connectedAccountId)) return;
  const response = await projectComposioFetch(
    `/api/v3.1/connected_accounts/${encodeURIComponent(input.connectedAccountId)}/revoke`,
    { method: "POST" },
  );
  if (response.status === 404) return;
  if (response.status === 409) {
    const account = await getComposioConnectedAccount(input.connectedAccountId);
    if (account.status === "REVOKED") return;
  }
  await projectComposioResponse(response, "revoke Project social connection");
}

/** Permanently invalidates an unfinished OAuth link, including future redemption. */
export async function deleteProjectSocialConnectionIntent(input: {
  connectedAccountId: string;
}): Promise<void> {
  if (isEvalSocialAccount(input.connectedAccountId)) return;
  const response = await projectComposioFetch(
    `/api/v3.1/connected_accounts/${encodeURIComponent(input.connectedAccountId)}?revoke_on_delete=true`,
    { method: "DELETE" },
  );
  if (response.status === 404) return;
  await projectComposioResponse(
    response,
    "delete unfinished Project social connection",
  );
}
