import {
  type AuthEnvironment,
  type AuthManager,
} from "../auth/auth-manager.js";
import {
  COWORKER_API_KEY_PREFIX,
  PREPROD_API_URL,
  type RequestNetwork,
} from "../auth/config.js";
import { networkErrorKind } from "../cli/errors.js";
import { redactErrorMessage, redactSensitive } from "../error-redaction.js";

export interface CoreHttpClientOptions {
  apiUrl: string;
  authManager: AuthManager;
  environment?: AuthEnvironment;
  clientId?: string;
  authBaseUrl?: string;
  clientSecret?: string;
  agentName?: string;
  organizationSlug?: string;
  network?: RequestNetwork;
  fetchImpl?: typeof fetch;
}

export interface CoreHttpClient {
  get<T>(pathname: string, signal?: AbortSignal): Promise<T>;
  post<T>(pathname: string, body: unknown, signal?: AbortSignal): Promise<T>;
  put<T>(pathname: string, body: unknown, signal?: AbortSignal): Promise<T>;
  patch<T>(pathname: string, body: unknown, signal?: AbortSignal): Promise<T>;
  delete<T>(pathname: string, body?: unknown, signal?: AbortSignal): Promise<T>;
}

interface HttpClientOptions {
  resolveUrl: (pathname: string) => string;
  getToken: (signal?: AbortSignal) => string | null | Promise<string | null>;
  fetchImpl: typeof fetch;
  agentName?: string;
  organizationSlug?: string;
  network?: RequestNetwork;
  rejectRedirects?: boolean;
  contextUserId?: string;
}

export function validateOrganizationSlug(value: string): string {
  if (typeof value !== "string" || /[\p{Cc}\p{Cf}]/u.test(value)) {
    throw new Error(
      "Organization slug must contain only letters, numbers, underscores, or hyphens",
    );
  }
  const slug = value.trim();
  if (!/^[a-zA-Z0-9_-]+$/u.test(slug)) {
    throw new Error(
      "Organization slug must contain only letters, numbers, underscores, or hyphens",
    );
  }
  return slug;
}

function formatBody(body: unknown): string {
  if (body === undefined) return "no response body";
  if (typeof body === "string") return body;
  try {
    return JSON.stringify(body) ?? String(body);
  } catch {
    return String(body);
  }
}

/** Core's own sentence for a Network refusal, then the variable that named the Network. */
function networkRefusalMessage(
  body: unknown,
  network: RequestNetwork | undefined,
): string | undefined {
  if (networkErrorKind(body) === undefined) return undefined;
  const message = (body as { message?: unknown }).message;
  if (typeof message !== "string") return undefined;
  return `${message}\n${network ? `SOKOSUMI_NETWORK=${network}` : "SOKOSUMI_NETWORK is not set."}`;
}

export function createApiError(
  status: number,
  body: unknown,
  knownSecrets: readonly string[] = [],
  network?: RequestNetwork,
): Error {
  const safeBody = redactSensitive(body, knownSecrets);
  const error = new Error(
    networkRefusalMessage(safeBody, network) ??
      `Core API request failed with status ${status}: ${formatBody(safeBody)}`,
  );
  error.name = "CoreApiError";
  Object.defineProperties(error, {
    status: { value: status, enumerable: true },
    body: { value: safeBody, enumerable: true },
  });
  return error;
}

function joinUrl(apiUrl: string, pathname: string): string {
  const base = apiUrl.trim().replace(/\/+$/g, "");
  const path = pathname.trim().replace(/^\/+/, "");
  return `${base}/${path}`;
}

async function readResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text.trim()) return undefined;
  // A CSV export (`GET /contacts/export.csv`) is the one non-JSON body.
  if (
    response.headers.get("content-type")?.toLowerCase().startsWith("text/csv")
  )
    return text;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(
      `Core API returned invalid JSON (status ${response.status})`,
    );
  }
}

async function acquireToken(
  getToken: HttpClientOptions["getToken"],
  signal?: AbortSignal,
): Promise<string | null> {
  if (!signal) return getToken();
  signal.throwIfAborted();
  return new Promise<string | null>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(getToken(signal))
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

function createHttpClient({
  resolveUrl,
  getToken,
  fetchImpl,
  organizationSlug,
  agentName,
  network,
  rejectRedirects = false,
  contextUserId,
}: HttpClientOptions): CoreHttpClient {
  async function request<T>(
    method: string,
    pathname: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const url = resolveUrl(pathname);
    // A token refresh is a request of its own, so the caller's deadline bounds it too.
    const token = await acquireToken(getToken, signal);
    let response: Response;
    let parsedBody: unknown;
    try {
      const headers = new Headers({ Accept: "application/json" });
      if (organizationSlug)
        headers.set("X-Organization-Slug", organizationSlug);
      if (contextUserId) headers.set("X-Context-User-Id", contextUserId);
      if (network) headers.set("X-Sokosumi-Network", network);
      if (method !== "GET" && agentName !== undefined) {
        const encoded =
          /[^ -~]/u.test(agentName) || agentName.startsWith("UTF-8''");
        headers.set(
          "X-Sokosumi-Agent-Name",
          encoded ? "UTF-8''" + encodeURIComponent(agentName) : agentName,
        );
      }
      if (token) headers.set("Authorization", `Bearer ${token}`);
      if (body !== undefined) headers.set("Content-Type", "application/json");
      response = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
        // fetch keeps custom headers across origins, so a request that names
        // a Network or carries a Coworker key is never redirected. "manual"
        // rather than "error": undici hides the redirect in `error.cause`.
        ...(rejectRedirects || network ? { redirect: "manual" as const } : {}),
      });
      if (
        network &&
        response.status >= 300 &&
        response.status < 400 &&
        response.headers.has("location")
      ) {
        throw new Error(
          `Core answered with a redirect (status ${response.status}). A request that names a Network (SOKOSUMI_NETWORK=${network}) is not sent anywhere else.`,
        );
      }
      if (
        rejectRedirects &&
        (response.redirected ||
          (response.status >= 300 && response.status < 400))
      ) {
        throw new Error("Coworker runtime requests must not redirect");
      }
      parsedBody = await readResponseBody(response);
    } catch (error) {
      if (!rejectRedirects) throw error;
      throw new Error(redactErrorMessage(error, token ? [token] : []));
    }
    if (!response.ok) {
      throw createApiError(
        response.status,
        parsedBody,
        token ? [token] : [],
        network,
      );
    }
    return parsedBody as T;
  }

  return {
    get: <T>(pathname: string, signal?: AbortSignal) =>
      request<T>("GET", pathname, undefined, signal),
    post: <T>(pathname: string, body: unknown, signal?: AbortSignal) =>
      request<T>("POST", pathname, body, signal),
    put: <T>(pathname: string, body: unknown, signal?: AbortSignal) =>
      request<T>("PUT", pathname, body, signal),
    patch: <T>(pathname: string, body: unknown, signal?: AbortSignal) =>
      request<T>("PATCH", pathname, body, signal),
    delete: <T>(pathname: string, body?: unknown, signal?: AbortSignal) =>
      request<T>("DELETE", pathname, body, signal),
  };
}

export function createCoreHttpClient({
  apiUrl,
  authManager,
  environment,
  clientId,
  authBaseUrl,
  clientSecret,
  organizationSlug,
  agentName,
  network,
  fetchImpl = fetch,
}: CoreHttpClientOptions): CoreHttpClient {
  return createHttpClient({
    agentName: agentName?.trim() || undefined,
    resolveUrl: (pathname) => joinUrl(apiUrl, pathname),
    organizationSlug:
      organizationSlug === undefined
        ? undefined
        : validateOrganizationSlug(organizationSlug),
    network,
    getToken: (signal) =>
      authManager.getAuthTokenAsync({
        authBaseUrl,
        clientId,
        clientSecret,
        environment,
        signal,
      }),
    fetchImpl,
  });
}

function coworkerRequestUrl(pathname: string, apiUrl: string): string {
  const errorMessage = "Coworker runtime requests require a /v1/ Core path";
  if (!pathname.startsWith("/v1/") || /[\s\\#]/u.test(pathname)) {
    throw new Error(errorMessage);
  }
  for (const segment of pathname.split("?", 1)[0].split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new Error(errorMessage);
    }
    if (decoded === "." || decoded === ".." || /[\\/%]/u.test(decoded)) {
      throw new Error(errorMessage);
    }
  }
  return `${apiUrl}${pathname}`;
}

/**
 * A client that sends a Coworker key. Task runtime commands keep the legacy
 * Preprod host; a chat runtime passes its trusted origin and Network.
 */
export function createCoworkerHttpClient({
  apiKey,
  fetchImpl = fetch,
  contextUserId,
  apiUrl = PREPROD_API_URL,
  network,
}: {
  apiKey: string;
  fetchImpl?: typeof fetch;
  contextUserId?: string;
  apiUrl?: string;
  network?: RequestNetwork;
}): CoreHttpClient {
  if (
    typeof apiKey !== "string" ||
    !apiKey.startsWith(COWORKER_API_KEY_PREFIX) ||
    apiKey.length === COWORKER_API_KEY_PREFIX.length ||
    /\s/u.test(apiKey)
  ) {
    throw new Error(
      "Coworker runtime requires a nonempty coworker_* API key without whitespace",
    );
  }
  if (
    contextUserId !== undefined &&
    (!contextUserId.trim() || /[\p{Cc}\p{Cf}]/u.test(contextUserId))
  )
    throw new Error("Invalid Coworker personal context user ID");
  const origin = apiUrl.trim().replace(/\/+$/g, "");
  return createHttpClient({
    resolveUrl: (pathname) => coworkerRequestUrl(pathname, origin),
    getToken: () => apiKey,
    fetchImpl,
    rejectRedirects: true,
    contextUserId,
    network,
  });
}
